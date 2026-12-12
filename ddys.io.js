/*
 * 低端影视（https://ddys.io）—— XPTV type=3 自定义扩展
 * ------------------------------------------------
 * 数据源：官方 Open API  v1（无需登录、无需 Cookie、无加密层）
 *   列表    GET /api/v1/movies?page=&per_page=&type=&genre=&region=&sort=
 *   热门    GET /api/v1/hot
 *   详情    GET /api/v1/movies/{slug}
 *   资源    GET /api/v1/movies/{slug}/sources
 *           online[].url = "第01集$https://..../index.m3u8#第02集$..."，即分集 HLS
 *   搜索    GET /api/v1/search?q=&page=&per_page=
 * 封面：原图是 img.ddys.io 的 WebP，播放器未必装 WebP 解码，
 *       统一走 wsrv.nl 转 JPEG（失败时保留原始地址，不影响列表）
 * 兼容：只用 JSON.parse / JSON.stringify / $fetch，不依赖 Buffer/atob/TextDecoder
 */

var BASE = 'https://ddys.io'
var API = BASE + '/api/v1'
var UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
var PER_PAGE = 24
var IMG_PROXY = 'https://wsrv.nl/?output=jpg&w=360&url='

/* ============================ 基础工具 ============================ */

function asJson(v) {
    if (v === null || v === undefined) return {}
    if (typeof v === 'object') return v
    try {
        var o = JSON.parse(String(v))
        return o && typeof o === 'object' ? o : {}
    } catch (e) {
        return {}
    }
}

function bodyOf(res) {
    if (res === null || res === undefined) return ''
    if (typeof res === 'string') return res
    if (res.data !== undefined) return typeof res.data === 'string' ? res.data : JSON.stringify(res.data)
    if (res.body !== undefined) return typeof res.body === 'string' ? res.body : JSON.stringify(res.body)
    if (res.text !== undefined) return typeof res.text === 'string' ? res.text : JSON.stringify(res.text)
    return String(res)
}

async function readBody(res) {
    if (res && typeof res === 'object' && typeof res.text === 'function' && typeof res.ok === 'boolean') {
        try {
            return await res.text()
        } catch (e) {}
    }
    return bodyOf(res)
}

function statusOf(res) {
    if (res && typeof res.status === 'number') return res.status
    if (res && typeof res.statusCode === 'number') return res.statusCode
    return 200
}

function head(v) {
    return String(v === null || v === undefined ? '' : v).replace(/\s+/g, ' ').substring(0, 90)
}

function num(v, d) {
    var n = Number(v)
    return isNaN(n) ? d : n
}

function qs(obj) {
    var out = []
    for (var k in obj) {
        if (!Object.prototype.hasOwnProperty.call(obj, k)) continue
        var v = obj[k]
        if (v === null || v === undefined || v === '') continue
        out.push(encodeURIComponent(k) + '=' + encodeURIComponent(String(v)))
    }
    return out.join('&')
}

function apiHeaders() {
    return {
        'User-Agent': UA,
        Accept: 'application/json, text/plain, */*',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        Referer: BASE + '/',
    }
}

/* $fetch 多种调用形态兼容 + 全局 fetch 兜底 */
async function hget(url) {
    var h = apiHeaders()
    var styles = [
        function () {
            return $fetch.get(url, { headers: h })
        },
        function () {
            return $fetch(url, { method: 'GET', headers: h })
        },
        function () {
            return $fetch(url, { headers: h })
        },
        function () {
            return fetch(url, { headers: h })
        },
    ]
    var lastErr = null
    for (var i = 0; i < styles.length; i++) {
        try {
            var r = await styles[i]()
            var txt = await readBody(r)
            if (typeof r === 'object' && r !== null && r.data !== undefined && typeof r.data === 'object') return r.data
            if (txt === '' && statusOf(r) >= 400) {
                lastErr = new Error('HTTP ' + statusOf(r))
                continue
            }
            var j = null
            try {
                j = JSON.parse(txt)
            } catch (e1) {
                j = null
            }
            if (j && typeof j === 'object') return j
            lastErr = new Error('非 JSON 响应：' + head(txt))
        } catch (e) {
            lastErr = e
        }
    }
    throw lastErr || new Error('请求失败')
}

async function apiGet(path, params) {
    var q = params ? qs(params) : ''
    var url = API + path + (q ? '?' + q : '')
    var j = await hget(url)
    if (!j || j.success !== true) {
        var msg = (j && (j.message || j.error)) || '接口返回异常'
        throw new Error(String(msg).substring(0, 80))
    }
    return j
}

function originOf(url) {
    var m = String(url || '').match(/^https?:\/\/([^\/]+)/i)
    return m ? 'https://' + m[1] : BASE
}

/* 只探测一条 m3u8 是否真的能拉下来（不依赖 $fetch 是否暴露 status） */
async function hprobe(url) {
    var h = { 'User-Agent': UA, Accept: '*/*', Referer: originOf(url) + '/' }
    var tries = [
        function () {
            return $fetch && typeof $fetch.get === 'function' ? $fetch.get(url, { headers: h }) : null
        },
        function () {
            return typeof $fetch === 'function' ? $fetch(url, { method: 'GET', headers: h }) : null
        },
        function () {
            return fetch(url, { method: 'GET', headers: h })
        },
    ]
    for (var i = 0; i < tries.length; i++) {
        try {
            var r = tries[i]()
            if (!r) continue
            r = await r
            var txt = await readBody(r)
            if (txt.indexOf('#EXTM3U') >= 0 || txt.indexOf('#EXT-X') >= 0) return 1
            if (statusOf(r) >= 400) return -1
            if (txt && txt.length > 0) return -1
        } catch (e) {}
    }
    return 0
}

/* ============================ 卡片映射 ============================ */

function picOf(url) {
    var u = String(url || '')
    if (!u) return ''
    if (!/^https?:/.test(u)) return u
    if (/\.webp($|\?)/i.test(u)) return IMG_PROXY + encodeURIComponent(u)
    return u
}

function remarkOf(it) {
    var bits = []
    if (it.year) bits.push(String(it.year))
    if (it.type) bits.push(String(it.type))
    if (it.region) bits.push(String(it.region))
    var r = num(it.rating, 0)
    if (r > 0) bits.push('★' + r)
    if (it.is_completed === false) bits.push('连载')
    return bits.join(' · ')
}

function makeCard(it) {
    var slug = String(it.slug || '')
    return {
        vod_id: slug,
        vod_name: String(it.title || '未知'),
        vod_pic: picOf(it.poster),
        vod_remarks: remarkOf(it),
        vod_year: it.year ? String(it.year) : '',
        ext: { id: slug },
    }
}

function listOf(arr) {
    var out = []
    if (!arr || !arr.length) return out
    for (var i = 0; i < arr.length; i++) {
        if (arr[i] && arr[i].slug) out.push(makeCard(arr[i]))
    }
    return out
}

/* ============================ 列表 ============================ */

async function getCards(ext) {
    ext = asJson(ext)
    var pg = num(ext.page, 1)
    if (pg < 1) pg = 1
    var mode = String(ext.mode || 'list')
    try {
        if (mode === 'hot') {
            var hj = await apiGet('/hot')
            var hc = listOf(hj.data)
            return JSON.stringify({ list: hc, page: 1, pagecount: 1, msg: hc.length ? '' : '热榜暂无数据' })
        }
        var q = { page: pg, per_page: PER_PAGE }
        var src = ext.query && typeof ext.query === 'object' ? ext.query : {}
        for (var k in src) {
            if (Object.prototype.hasOwnProperty.call(src, k)) q[k] = src[k]
        }
        var j = await apiGet('/movies', q)
        var cards = listOf(j.data)
        var meta = j.meta || {}
        var pages = num(meta.total_pages, 1)
        if (pages < 1) pages = 1
        if (!cards.length) {
            return JSON.stringify({ list: [], page: pg, pagecount: Math.max(pages, pg), msg: pg > pages ? '已经是最后一页' : '本页没有内容' })
        }
        return JSON.stringify({ list: cards, page: pg, pagecount: Math.max(pages, pg) })
    } catch (e) {
        return JSON.stringify({ list: [], page: pg, pagecount: pg, msg: '列表加载失败：' + head(e && e.message ? e.message : e) })
    }
}

/* ============================ 详情 ============================ */

function stripTags(s) {
    return String(s || '')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/p>/gi, '\n')
        .replace(/<[^>]+>/g, '')
        .replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/\n{3,}/g, '\n\n')
        .trim()
}

async function getDetail(ext) {
    ext = asJson(ext)
    var slug = String(ext.id || ext.slug || '')
    if (!slug) return JSON.stringify({ vod_content: '', msg: '缺少影片标识' })
    try {
        var j = await apiGet('/movies/' + encodeURIComponent(slug))
        var d = j.data || {}
        var info = []
        if (d.director && d.director.length) info.push('导演：' + d.director.join(' / '))
        if (d.actors && d.actors.length) info.push('主演：' + d.actors.join(' / '))
        if (d.aka) info.push('又名：' + d.aka)
        return JSON.stringify({
            vod_id: slug,
            vod_name: d.title || '',
            vod_pic: picOf(d.poster),
            vod_year: d.year ? String(d.year) : '',
            vod_area: d.region || '',
            vod_remarks: remarkOf(d),
            vod_content: stripTags(d.intro),
            vod_actor: (d.actors || []).join(','),
            vod_director: (d.director || []).join(','),
            msg: info.join('\n'),
        })
    } catch (e) {
        return JSON.stringify({ vod_content: '', msg: '详情加载失败：' + head(e && e.message ? e.message : e) })
    }
}

/* ============================ 分集 / 线路 ============================ */

function encUrl(u) {
    var s = String(u || '')
    var out = ''
    for (var i = 0; i < s.length; i++) {
        var c = s.charCodeAt(i)
        if (c < 128) {
            out += s.charAt(i)
            continue
        }
        if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
            var d = s.charCodeAt(i + 1)
            if (d >= 0xdc00 && d <= 0xdfff) {
                out += encodeURIComponent(s.substring(i, i + 2))
                i++
                continue
            }
        }
        out += encodeURIComponent(s.charAt(i))
    }
    return out
}

function parseEpisodes(raw) {
    var s = String(raw || '')
    var out = []
    if (!s) return out
    var parts = s.split('#')
    for (var i = 0; i < parts.length; i++) {
        var seg = parts[i]
        if (!seg) continue
        var at = seg.indexOf('$')
        var name = at > 0 ? seg.substring(0, at) : ''
        var url = at >= 0 ? seg.substring(at + 1) : seg
        url = String(url || '').trim()
        if (!/^https?:/i.test(url)) continue
        out.push({ name: name || (out.length === 1 ? '正片' : '第' + (out.length + 1) + '集'), url: encUrl(url) })
    }
    return out
}

/* 统一取线路表：站点把每条播放源压成 "集名$地址#集名$地址" */
async function fetchRoutes(slug) {
    var j = await apiGet('/movies/' + encodeURIComponent(slug) + '/sources')
    var data = j.data || {}
    var online = data.online || []
    var routes = []
    for (var i = 0; i < online.length; i++) {
        var src = online[i] || {}
        var eps = parseEpisodes(src.url)
        if (!eps.length) continue
        var title = String(src.name || '线路' + (i + 1))
        if (src.quality) title += ' · ' + src.quality
        routes.push({ title: title, eps: eps })
    }
    return { routes: routes, download: data.download || [] }
}

function raceTimeout(p, ms) {
    return new Promise(function (resolve) {
        var done = false
        var timer = setTimeout(function () {
            if (done) return
            done = true
            resolve(0)
        }, ms)
        ;(p || Promise.resolve(0)).then(
            function (v) {
                if (done) return
                done = true
                if (typeof clearTimeout === 'function') clearTimeout(timer)
                resolve(v)
            },
            function () {
                if (done) return
                done = true
                if (typeof clearTimeout === 'function') clearTimeout(timer)
                resolve(-1)
            }
        )
    })
}

async function getTracks(ext) {
    ext = asJson(ext)
    var slug = String(ext.id || ext.slug || '')
    if (!slug) return JSON.stringify({ list: [], msg: '缺少影片标识' })
    try {
        var pack = await fetchRoutes(slug)
        var routes = pack.routes
        if (!routes.length) {
            return JSON.stringify({
                list: [],
                msg: pack.download.length ? '暂无在线线路（站点只提供网盘资源）' : '暂无可用播放线路',
            })
        }
        /* 探活：把能连上的排前面，连不上的标注出来，避免默认线路是死链 */
        if (routes.length > 0) {
            var checks = []
            for (var i = 0; i < routes.length; i++) {
                checks.push(raceTimeout(hprobe(routes[i].eps[0].url), 4000))
            }
            var alive = await Promise.all(checks)
            var scored = []
            for (var k = 0; k < routes.length; k++) {
                scored.push({ r: routes[k], a: alive[k], i: k })
            }
            scored.sort(function (x, y) {
                var d = (y.a === 1 ? 2 : y.a === 0 ? 1 : 0) - (x.a === 1 ? 2 : x.a === 0 ? 1 : 0)
                return d !== 0 ? d : x.i - y.i
            })
            routes = []
            for (var m = 0; m < scored.length; m++) {
                var item = scored[m].r
                if (scored[m].a === -1) {
                    item.title = item.title + '（连不上）'
                }
                routes.push(item)
            }
        }
        var groups = []
        for (var g = 0; g < routes.length; g++) {
            var tracks = []
            for (var e = 0; e < routes[g].eps.length; e++) {
                tracks.push({
                    name: routes[g].eps[e].name,
                    ext: {
                        id: slug,
                        url: routes[g].eps[e].url,
                        ei: e,
                        name: (ext.name || slug) + ' ' + routes[g].eps[e].name,
                    },
                })
            }
            groups.push({ title: routes[g].title, tracks: tracks })
        }
        return JSON.stringify({ list: groups })
    } catch (e) {
        return JSON.stringify({ list: [], msg: '线路加载失败：' + head(e && e.message ? e.message : e) })
    }
}

/* ============================ 播放 ============================ */

async function getPlayinfo(ext) {
    ext = asJson(ext)
    var url = String(ext.url || '')
    var slug = String(ext.id || '')
    var ei = num(ext.ei, -1)
    if (!url && !slug) return JSON.stringify({ urls: [], msg: '缺少播放地址' })

    var urls = []
    var seen = {}
    function push(u) {
        u = String(u || '')
        if (!u || seen[u]) return
        seen[u] = 1
        if (urls.length < 4) urls.push(u)
    }
    push(url)

    /* 同集多线路备胎：主线路挂了播放器可以自动换下一条 */
    if (slug && ei >= 0) {
        try {
            var pack = await fetchRoutes(slug)
            for (var i = 0; i < pack.routes.length; i++) {
                var eps = pack.routes[i].eps
                if (eps[ei]) push(eps[ei].url)
            }
        } catch (e) {}
    }

    if (!urls.length) return JSON.stringify({ urls: [], msg: '没有可用的播放地址' })
    var headers = {
        'User-Agent': UA,
        Accept: '*/*',
        Referer: originOf(urls[0]) + '/',
    }
    return JSON.stringify({ urls: urls, headers: headers, msg: ext.name ? String(ext.name) : '' })
}

/* ============================ 搜索 ============================ */

async function search(ext) {
    ext = asJson(ext)
    var kw = String(ext.text || ext.wd || ext.keyword || ext.key || '').trim()
    if (!kw) return JSON.stringify({ list: [], page: 1, pagecount: 1 })
    var pg = num(ext.page, 1)
    if (pg < 1) pg = 1
    try {
        var j = await apiGet('/search', { q: kw, page: pg, per_page: PER_PAGE })
        var cards = listOf(j.data)
        var meta = j.meta || {}
        var pages = num(meta.total_pages, 1)
        if (pages < 1) pages = 1
        return JSON.stringify({
            list: cards,
            page: pg,
            pagecount: Math.max(pages, pg),
            msg: cards.length ? '' : '没有搜到「' + kw + '」',
        })
    } catch (e) {
        return JSON.stringify({ list: [], page: pg, pagecount: pg, msg: '搜索失败：' + head(e && e.message ? e.message : e) })
    }
}

/* ============================ 配置 ============================ */

function getConfig() {
    return JSON.stringify({
        ver: 1,
        title: '低端影视',
        site: BASE,
        tabs: [
            { name: '最新更新', ext: { mode: 'list', query: {} } },
            { name: '热门榜单', ext: { mode: 'hot' } },
            { name: '剧集', ext: { mode: 'list', query: { type: 'series' } } },
            { name: '电影', ext: { mode: 'list', query: { type: 'movie' } } },
            { name: '动漫', ext: { mode: 'list', query: { type: 'anime' } } },
            { name: '综艺', ext: { mode: 'list', query: { type: 'variety' } } },
            { name: '美剧', ext: { mode: 'list', query: { type: 'series', region: 'usa' } } },
            { name: '韩剧', ext: { mode: 'list', query: { type: 'series', region: 'korea' } } },
            { name: '华语剧', ext: { mode: 'list', query: { type: 'series', region: 'china' } } },
        ],
    })
}
