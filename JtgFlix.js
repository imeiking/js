/*
 * JtgFlix（https://jtgflix.xyz）—— XPTV type=3 自定义扩展
 * -----------------------------------
 * 元数据：TMDB 开放接口（站点前端也直连 TMDB，key 取自站点配置）
 *         主用 api.tmdb.org，失败自动切 api.themoviedb.org
 * 线路1 ：站点「Server 1 (Cinezo)」后端 punkflix
 *         GET https://punkflix.net/movie/{id}.json
 *         GET https://punkflix.net/tv/{id}/{season}/{episode}.json
 *         必须带 Referer/Origin = https://player.cinezo.live，否则 403
 * 线路2 ：VidNest，接口返回 AES-GCM 密文，扩展内解密
 *         GET https://vidnest.pro/api/stream/v1/movie/{id}
 * -----------------------------------
 * 播放优化：
 *   1. 线路1 主清单必须排第一：punkflix 的音轨是独立音频组
 *      （#EXT-X-MEDIA，AAC 立体声），只给分清单会变成"有画面没声音"
 *   2. 分清单（1080p）作为第二候选，主清单 502 时兜底
 *   3. 主清单取不到会重试一次；仍失败则抛出可读错误，交另一条线路
 *   4. 线路2 优先 720p 档（其 CDN 偏慢，低码率起播更快）
 * -----------------------------------
 * 兼容性：只用 JSON.parse / JSON.stringify 与 $fetch，
 *         不依赖 jsonify / argsify / $print / Buffer / TextDecoder
 */

var TMDB_HOSTS = ['https://api.tmdb.org', 'https://api.themoviedb.org']
var TMDB_KEY = 'c0b79a81a6aa67a832364e4a44df5319'
var IMG = 'https://image.tmdb.org/t/p/w342'
var PUNK = 'https://punkflix.net'
var PLAYER = 'https://player.cinezo.live'
var VN = 'https://vidnest.pro'
var VN_KEY = '3a67e8866ae1d2bb9e81fe7f73315a56eb3bdf5e3e755c7554c8be6910aa6b13'
var VN_AES = '79f8dd4e6917a0b9de2574f99db9d06ccbc18d2b7dc1bf1f3ca91c056987b4cf'
var UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

var tmdbHost = '' // 记住可用的 TMDB 域名

/* ============================ 基础工具 ============================ */

function merge(a, b) {
    var o = {}
    var k
    for (k in a) if (a.hasOwnProperty(k)) o[k] = a[k]
    for (k in b) if (b.hasOwnProperty(k)) o[k] = b[k]
    return o
}

function num(v, d) {
    var n = Number(v)
    if (isNaN(n)) return d
    return n
}

function pad2(n) {
    n = num(n, 0)
    return n < 10 ? '0' + n : String(n)
}

function bodyOf(res) {
    if (res === null || res === undefined) return ''
    if (typeof res === 'string') return res
    if (res.data !== undefined) {
        return typeof res.data === 'string' ? res.data : JSON.stringify(res.data)
    }
    return String(res)
}

function statusOf(res) {
    if (res && res.status !== undefined) return res.status
    return 0
}

function asJson(txt) {
    if (txt === null || txt === undefined) return null
    if (typeof txt === 'object') return txt
    try {
        return JSON.parse(txt)
    } catch (e) {
        return null
    }
}

function headOf(res) {
    var s = String(bodyOf(res))
    s = s.replace(/<script[\s\S]*?<\/script>/gi, ' ')
    s = s.replace(/<[^>]*>/g, ' ')
    s = s.replace(/\s+/g, ' ')
    return s.substring(0, 60)
}

/* ============================ 接口层 ============================ */

function tmdbHeaders() {
    return {
        'User-Agent': UA,
        Accept: 'application/json',
        'Accept-Language': 'en-US,en;q=0.9',
    }
}

// TMDB：先在可用域名上取，全部失败才报错
async function tmdb(path) {
    var hosts = tmdbHost ? [tmdbHost] : TMDB_HOSTS
    var lastErr = ''
    for (var i = 0; i < hosts.length; i++) {
        var url = hosts[i] + '/3' + path + (path.indexOf('?') >= 0 ? '&' : '?') + 'api_key=' + TMDB_KEY
        try {
            var res = await $fetch.get(url, { headers: tmdbHeaders() })
            var j = asJson(bodyOf(res))
            if (j && statusOf(res) > 0 && statusOf(res) < 400) {
                tmdbHost = hosts[i]
                return j
            }
            lastErr = 'HTTP ' + statusOf(res) + ' ｜ ' + headOf(res)
        } catch (e) {
            lastErr = String(e)
        }
    }
    throw new Error('TMDB ' + lastErr)
}

function punkHeaders(refererPath) {
    return {
        'User-Agent': UA,
        Accept: '*/*',
        'Accept-Language': 'en-US,en;q=0.9',
        Referer: PLAYER + (refererPath || '/'),
        Origin: PLAYER,
        'Sec-Fetch-Site': 'cross-site',
        'Sec-Fetch-Mode': 'cors',
        'Sec-Fetch-Dest': 'empty',
    }
}

// punkflix：电影 /movie/{id}.json，剧集 /tv/{id}/{s}/{e}.json
async function punk(id, type, season, episode) {
    var isTv = type === 'tv'
    var path = isTv
        ? '/tv/' + id + '/' + (num(season, 1) || 1) + '/' + (num(episode, 1) || 1) + '.json'
        : '/movie/' + id + '.json'
    var ref = isTv
        ? '/embed/tv/' + id + '/' + (num(season, 1) || 1) + '/' + (num(episode, 1) || 1)
        : '/embed/movie/' + id
    var res = await $fetch.get(PUNK + path, { headers: punkHeaders(ref) })
    var st = statusOf(res)
    var j = asJson(bodyOf(res))
    if (!j) throw new Error('punkflix HTTP ' + st + ' ｜ ' + headOf(res))
    return { status: st, json: j }
}

// vidnest：接口返回的 link 是 AES-GCM 密文，前 12 字节 IV、末 16 字节 tag
async function vnStream(id, type, season, episode) {
    var isTv = type === 'tv'
    var path = isTv
        ? '/api/stream/v1/tv/' + id + '/' + (num(season, 1) || 1) + '/' + (num(episode, 1) || 1)
        : '/api/stream/v1/movie/' + id
    var ref = isTv ? '/tv/' + id + '/1/1' : '/movie/' + id
    var res = await $fetch.get(VN + path, {
        headers: {
            'User-Agent': UA,
            Accept: '*/*',
            'Accept-Language': 'en-US,en;q=0.9',
            Referer: VN + ref,
            Origin: VN,
            'x-player-key': VN_KEY,
            'Sec-Fetch-Site': 'same-origin',
            'Sec-Fetch-Mode': 'cors',
            'Sec-Fetch-Dest': 'empty',
        },
    })
    var j = asJson(bodyOf(res))
    if (!j) throw new Error('vidnest HTTP ' + statusOf(res) + ' ｜ ' + headOf(res))
    if (!j.result) throw new Error('vidnest: ' + (j.message || '该集无源'))
    var src = (j.sources || [])[0] || {}
    if (!src.link && !src.url) throw new Error('vidnest: 无可用地址')
    var url = src.url || vnDecrypt(src.link)
    if (!url) throw new Error('vidnest: 地址解密失败')
    return { title: j.title || '', url: url, year: j.year || '' }
}

/* ============================ 配置 ============================ */

function getConfig() {
    return JSON.stringify({
        ver: 1,
        title: 'JtgFlix',
        site: 'https://jtgflix.xyz',
        tabs: [
            { name: '电影·热门', ext: { path: '/movie/popular', type: 'movie' } },
            { name: '电影·高分', ext: { path: '/movie/top_rated', type: 'movie' } },
            { name: '电影·新片', ext: { path: '/movie/now_playing', type: 'movie' } },
            { name: '电影·待映', ext: { path: '/movie/upcoming', type: 'movie' } },
            { name: '剧集·热门', ext: { path: '/tv/popular', type: 'tv' } },
            { name: '剧集·高分', ext: { path: '/tv/top_rated', type: 'tv' } },
            { name: '剧集·在播', ext: { path: '/tv/on_the_air', type: 'tv' } },
        ],
    })
}

/* ============================ 卡片 ============================ */

function makeCard(item, type) {
    var id = item.id
    var title = item.title || item.name || ('#' + id)
    var year = ''
    var dt = item.release_date || item.first_air_date || ''
    if (dt) year = String(dt).substring(0, 4)
    var rating = item.vote_average
    var t = item.media_type === 'tv' ? 'tv' : item.media_type === 'movie' ? 'movie' : type === 'tv' ? 'tv' : 'movie'
    var pic = item.poster_path ? IMG + item.poster_path : ''
    var parts = []
    if (rating) parts.push('\u2605 ' + Number(rating).toFixed(1))
    if (year) parts.push(year)
    parts.push(t === 'tv' ? '剧集' : '电影')
    return {
        vod_id: String(id),
        vod_name: title,
        vod_pic: pic,
        vod_remarks: parts.join(' \u00b7 '),
        vod_year: year,
        ext: { id: id, type: t, name: title, year: year },
    }
}

function diagCard(name, detail) {
    return {
        vod_id: 'diag',
        vod_name: name,
        vod_pic: '',
        vod_remarks: String(detail || '').substring(0, 150),
        ext: { id: 0, type: 'movie' },
    }
}

/* ============================ 站点 HTML 兜底 ============================ */

// TMDB 在某些网络下不可达，这里直接读站点服务端渲染好的列表页
function siteHeaders() {
    return {
        'User-Agent': UA,
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'en-US,en;q=0.9',
    }
}

function parseHtmlCards(html, type) {
    var out = []
    var seen = {}
    var re = /href="\/(movie|tv)\/(\d+)"[\s\S]{0,600}?<img[^>]*src="([^"]+)"[^>]*alt="([^"]*)"/g
    var m
    while ((m = re.exec(html)) !== null) {
        var t = m[1] === 'tv' ? 'tv' : 'movie'
        var id = m[2]
        if (type && t !== type) continue
        if (seen[id + t]) continue
        seen[id + t] = 1
        var nm = m[4] || ''
        nm = nm.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&#39;/g, "'")
        out.push({
            vod_id: id,
            vod_name: nm,
            vod_pic: m[3],
            vod_remarks: t === 'tv' ? '剧集' : '电影',
            ext: { id: Number(id), type: t, name: nm },
        })
    }
    return out
}

async function htmlCards(type) {
    var url = 'https://jtgflix.xyz/' + (type === 'tv' ? 'tv' : 'movie')
    var res = await $fetch.get(url, { headers: siteHeaders() })
    var html = String(bodyOf(res))
    var cards = parseHtmlCards(html, type)
    if (!cards.length) throw new Error('站点列表页 HTTP ' + statusOf(res) + ' 无卡片')
    return cards
}

/* ============================ 列表 ============================ */

async function getCards(ext) {
    ext = asJson(ext) || {}

    var page = num(ext.page, 1) || 1
    var type = ext.type === 'tv' ? 'tv' : 'movie'
    var path = ext.path || (type === 'tv' ? '/tv/popular' : '/movie/popular')
    var cards = []

    try {
        var d = await tmdb(path + '?page=' + page)
        var results = (d && d.results) || []
        for (var i = 0; i < results.length; i++) {
            var it = results[i]
            if (!it || !it.id) continue
            cards.push(makeCard(it, type))
        }
        if (!cards.length) cards.push(diagCard('[空列表]', 'HTTP 正常但无数据'))
    } catch (e) {
        var m = String(e)
        // TMDB 翻过末页会返回 400/422，这里当成「没有更多」而不是报错
        if (m.indexOf('400') >= 0 || m.indexOf('422') >= 0) {
            cards.push(diagCard('[已到末页]', '第 ' + page + ' 页没有更多内容'))
        } else {
            // TMDB 不通时改读站点自己的服务端渲染列表页
            try {
                if (page > 1) {
                    cards.push(diagCard('[已到末页]', '站点兜底列表只有一页'))
                } else {
                    cards = await htmlCards(type)
                }
            } catch (e2) {
                cards.push(diagCard('[加载失败]', m + ' ｜ ' + String(e2)))
            }
        }
    }

    return JSON.stringify({ list: cards })
}

/* ============================ 剧集列表 ============================ */

async function getTracks(ext) {
    ext = asJson(ext) || {}
    var id = ext.id
    var type = ext.type === 'tv' ? 'tv' : 'movie'
    var title = ext.name || ext.title || ''
    var year = ext.year || ''

    var LINES = [
        { key: 'pf', title: '线路1 · Cinezo（推荐）' },
        { key: 'vn', title: '线路2 · VidNest（较慢）' },
    ]

    if (type !== 'tv') {
        var groups0 = []
        for (var L = 0; L < LINES.length; L++) {
            groups0.push({
                title: LINES[L].title,
                tracks: [
                    {
                        name: '在线播放',
                        ext: { id: id, type: 'movie', title: title, year: year, line: LINES[L].key },
                    },
                ],
            })
        }
        return JSON.stringify({ list: groups0 })
    }

    // 剧集：先按 TMDB 季集生成一份列表，再给两条线路各复制一份
    var eps = []
    try {
        var d = await tmdb('/tv/' + id)
        var seasons = (d && d.seasons) || []
        for (var i = 0; i < seasons.length; i++) {
            var s = seasons[i]
            if (!s) continue
            var sn = num(s.season_number, -1)
            if (sn < 1) continue
            var nm = String(s.name || '')
            if (nm.indexOf('Special') >= 0 || nm.indexOf('Especial') >= 0) continue
            var cnt = num(s.episode_count, 0)
            if (!cnt) continue
            for (var e = 1; e <= cnt; e++) {
                eps.push({ s: sn, e: e })
            }
        }
    } catch (err) {
        eps = [{ s: 1, e: 1 }]
    }
    if (!eps.length) eps = [{ s: 1, e: 1 }]

    var groups = []
    for (var L2 = 0; L2 < LINES.length; L2++) {
        var tracks = []
        for (var k = 0; k < eps.length; k++) {
            tracks.push({
                name: 'S' + pad2(eps[k].s) + 'E' + pad2(eps[k].e),
                ext: {
                    id: id,
                    type: 'tv',
                    season: eps[k].s,
                    episode: eps[k].e,
                    title: title,
                    year: year,
                    line: LINES[L2].key,
                },
            })
        }
        groups.push({ title: LINES[L2].title, tracks: tracks })
    }

    return JSON.stringify({ list: groups })
}

/* ============================ 取流 ============================ */

// 短缓存：同一个主清单在 1 小时内只解析一次
var _vcache = {}

function absUrl(u, base) {
    u = String(u || '').trim()
    if (!u) return ''
    if (u.indexOf('http://') === 0 || u.indexOf('https://') === 0) return u
    var m = String(base).match(/^(https?:\/\/[^\/]+)(.*)$/)
    if (!m) return u
    var host = m[1]
    var dir = m[2].replace(/[^\/]*$/, '')
    if (u.charAt(0) === '/') return host + u
    if (u.indexOf('?') === 0) return host + m[2].replace(/\?.*$/, '') + u
    return host + dir + u
}

// 带重试的文本请求：CDN 前置经常 502，重试一次成功率明显提升
async function fetchText(url, headers, tries) {
    var last = ''
    var n = tries || 2
    for (var i = 0; i < n; i++) {
        try {
            var res = await $fetch.get(url, { headers: headers })
            var st = statusOf(res)
            var body = bodyOf(res)
            if (st >= 200 && st < 300 && body) return { status: st, text: body }
            last = 'HTTP ' + st
        } catch (e) {
            last = String(e).substring(0, 40)
        }
    }
    throw new Error(last)
}

// 解析主清单里的清晰度变体
function parseVariants(text, base) {
    var lines = String(text).split('\n')
    var out = []
    for (var i = 0; i < lines.length; i++) {
        var l = lines[i].trim()
        if (l.indexOf('#EXT-X-STREAM-INF') !== 0) continue
        var bw = 0
        var m = l.match(/AVERAGE-BANDWIDTH=(\d+)/) || l.match(/BANDWIDTH=(\d+)/)
        if (m) bw = num(m[1], 0)
        for (var k = i + 1; k < lines.length; k++) {
            var nx = lines[k].trim()
            if (!nx) continue
            if (nx.charAt(0) === '#') break
            out.push({ bw: bw, url: absUrl(nx, base) })
            break
        }
    }
    return out
}

// 优先挑 1080p 档（≤8Mbps），没有就挑最小的；避免播放器默认上 4K 拉大分片
function pickVariant(list, maxBw) {
    var cap = maxBw || 8000000
    var pick = null
    for (var i = 0; i < list.length; i++) {
        var v = list[i]
        if (v.bw && v.bw <= cap) {
            if (!pick || v.bw > pick.bw) pick = v
        }
    }
    if (!pick) {
        pick = list[0]
        for (var j = 1; j < list.length; j++) {
            if (list[j].bw && (!pick.bw || list[j].bw < pick.bw)) pick = list[j]
        }
    }
    return pick
}

// 小范围探测：只取 2KB 判断这条地址现在到底通不通
async function probe(url, headers) {
    try {
        var res = await $fetch.get(url, { headers: merge(headers, { Range: 'bytes=0-2047' }) })
        var st = statusOf(res)
        return st === 200 || st === 206
    } catch (e) {
        return false
    }
}

// 返回可播地址候选：优选变体在前，主清单在后；主清单能取到就认为 CDN 活着
async function quickUrls(master, headers, maxBw) {
    var c = _vcache[master]
    if (c && Date.now() - c.t < 3600000) return c
    var out = { urls: [master], live: false }
    try {
        var r = await fetchText(master, headers, 2)
        var vs = parseVariants(r.text, master)
        out.urls = vs.length ? [pickVariant(vs, maxBw).url, master] : [master]
        if (vs.length > 1) {
            // 第二选择放另一档清晰度，主清单垫底
            for (var i = 0; i < vs.length; i++) {
                if (vs[i].url !== out.urls[0] && vs[i].url !== master) {
                    out.urls.splice(1, 0, vs[i].url)
                    break
                }
            }
        }
        out.live = true
    } catch (e) {
        out.live = false
    }
    _vcache[master] = { t: Date.now(), urls: out.urls, live: out.live }
    return out
}

function audioNote(a) {
    var c = String((a && a[0] && a[0].codec) || '').toLowerCase()
    if (c.indexOf('ac3') >= 0 || c.indexOf('eac3') >= 0) return 'AC3 音轨'
    return ''
}

async function playPf(ext, id, isTv, s, e) {
    var r = await punk(id, isTv ? 'tv' : 'movie', s, e)
    var j = r.json || {}
    var st = j.stream || {}
    if (!st.hls) throw new Error('HTTP ' + r.status + ' ｜ 该片暂无源')
    var heads = {
        'User-Agent': UA,
        'Accept': '*/*',
        Referer: PLAYER + '/',
        Origin: PLAYER,
        'Sec-Fetch-Site': 'cross-site',
    }
    var q0 = await quickUrls(st.hls, heads)
    if (!q0.live) throw new Error('Cinezo CDN 无响应（502/超时）')
    // 关键：punkflix 的音轨是独立音频组（#EXT-X-MEDIA），
    // 直接给分清单会只剩画面没有声音，所以主清单必须排第一
    var urls = [st.hls]
    for (var i = 0; i < q0.urls.length; i++) {
        if (q0.urls[i] !== st.hls) urls.push(q0.urls[i])
    }

    // 直链文件作为最后兜底（仅 mp4/mov 容器，mkv 播放器多不支持）
    var ct = String(j.container || '').toLowerCase()
    if (st.remux && (ct === 'mp4' || ct === 'mov' || ct === 'm4v')) urls.push(st.remux)

    var q = j.quality || {}
    var tags = []
    if (j.title) tags.push(j.title)
    if (q.resolution) tags.push(q.resolution)
    if ((j.subtitles || []).length) tags.push((j.subtitles || []).length + ' 字幕')
    return { urls: urls, headers: heads, msg: tags.join(' ｜ ') }
}

async function playVn(ext, id, isTv, s, e) {
    var r = await vnStream(id, isTv ? 'tv' : 'movie', s, e)
    var heads = {
        'User-Agent': UA,
        'Accept': '*/*',
        Referer: VN + '/',
        Origin: VN,
        'Sec-Fetch-Site': 'same-origin',
    }
    var q1 = await quickUrls(r.url, heads, 3000000)
    if (!q1.live) throw new Error('VidNest CDN 无响应（502/超时）')
    var urls = q1.urls.slice(0)
    return { urls: urls, headers: heads, msg: [r.title || '', 'VidNest 线路'].join(' ｜ ') }
}

async function getPlayinfo(ext) {
    ext = asJson(ext) || {}
    var id = num(ext.id, 0)
    var isTv = ext.type === 'tv'
    var s = num(ext.season, 1) || 1
    var e = num(ext.episode, 1) || 1
    var line = ext.line === 'vn' ? 'vn' : 'pf'
    var first = ''

    try {
        if (line === 'vn') {
            try {
                return JSON.stringify(await playVn(ext, id, isTv, s, e))
            } catch (err) {
                first = 'VidNest: ' + String(err)
                return JSON.stringify(await playPf(ext, id, isTv, s, e))
            }
        }
        try {
            return JSON.stringify(await playPf(ext, id, isTv, s, e))
        } catch (err) {
            first = 'Cinezo: ' + String(err)
            var r = await playVn(ext, id, isTv, s, e)
            r.msg = r.msg + '（主线路不可用）'
            return JSON.stringify(r)
        }
    } catch (err2) {
        return JSON.stringify({ urls: [], msg: (first + ' ｜ ' + String(err2)).substring(0, 110) })
    }
}

/* ============================ 搜索 ============================ */

async function search(ext) {
    ext = asJson(ext) || {}
    var text = ext.text || ext.wd || ext.keyword || ''
    var cards = []
    if (!text) return JSON.stringify({ list: cards })

    try {
        var d = await tmdb('/search/multi?query=' + encodeURIComponent(text) + '&include_adult=false&page=1')
        var results = (d && d.results) || []
        for (var i = 0; i < results.length; i++) {
            var it = results[i]
            if (!it || !it.id) continue
            if (it.media_type !== 'movie' && it.media_type !== 'tv') continue
            cards.push(makeCard(it, it.media_type))
        }
        if (!cards.length) cards.push(diagCard('[无结果]', '未匹配到「' + text + '」'))
    } catch (e) {
        cards.push(diagCard('[搜索失败]', e))
    }

    return JSON.stringify({ list: cards })
}

/* ============================ AES-256-CTR（VidNest 解密） ============================ */
/* VidNest 的 link 是 AES-GCM 密文：前 12 字节 IV，末 16 字节 tag，中间是 CTR 密文。
   这里只需要 CTR 部分，不做 tag 校验，纯 JS 实现，不依赖 WebCrypto / Buffer / atob。 */

var AES_SBOX = [
    0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76,
    0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0,
    0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15,
    0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75,
    0x09, 0x83, 0x2c, 0x1a, 0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84,
    0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf,
    0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8,
    0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2,
    0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73,
    0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb,
    0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79,
    0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08,
    0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b, 0x8a,
    0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e,
    0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf,
    0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb, 0x16,
]

function xtime(b) {
    return ((b << 1) ^ (b & 0x80 ? 0x1b : 0)) & 0xff
}

function aesExpand(key) {
    var Nk = key.length / 4
    var Nr = Nk + 6
    var w = []
    var i
    var t
    for (i = 0; i < Nk; i++) w.push([key[4 * i], key[4 * i + 1], key[4 * i + 2], key[4 * i + 3]])
    var rcon = 1
    for (i = Nk; i < 4 * (Nr + 1); i++) {
        t = w[i - 1].slice()
        if (i % Nk === 0) {
            t = [t[1], t[2], t[3], t[0]]
            t[0] = AES_SBOX[t[0]]
            t[1] = AES_SBOX[t[1]]
            t[2] = AES_SBOX[t[2]]
            t[3] = AES_SBOX[t[3]]
            t[0] ^= rcon
            rcon = xtime(rcon)
        } else if (Nk > 6 && i % Nk === 4) {
            t[0] = AES_SBOX[t[0]]
            t[1] = AES_SBOX[t[1]]
            t[2] = AES_SBOX[t[2]]
            t[3] = AES_SBOX[t[3]]
        }
        w.push([
            w[i - Nk][0] ^ t[0],
            w[i - Nk][1] ^ t[1],
            w[i - Nk][2] ^ t[2],
            w[i - Nk][3] ^ t[3],
        ])
    }
    return { w: w, Nr: Nr }
}

function aesEncryptBlock(ks, inp) {
    var s = inp.slice()
    var Nr = ks.Nr
    var w = ks.w
    var r
    var i
    var t
    for (i = 0; i < 4; i++) {
        s[4 * i] ^= w[i][0]
        s[4 * i + 1] ^= w[i][1]
        s[4 * i + 2] ^= w[i][2]
        s[4 * i + 3] ^= w[i][3]
    }
    for (r = 1; r <= Nr; r++) {
        for (i = 0; i < 16; i++) s[i] = AES_SBOX[s[i]]
        t = s.slice()
        s[1] = t[5]
        s[5] = t[9]
        s[9] = t[13]
        s[13] = t[1]
        s[2] = t[10]
        s[6] = t[14]
        s[10] = t[2]
        s[14] = t[6]
        s[3] = t[15]
        s[7] = t[3]
        s[11] = t[7]
        s[15] = t[11]
        if (r !== Nr) {
            for (i = 0; i < 4; i++) {
                var a = s[4 * i]
                var b = s[4 * i + 1]
                var c = s[4 * i + 2]
                var dd = s[4 * i + 3]
                var all = a ^ b ^ c ^ dd
                s[4 * i] = a ^ all ^ xtime(a ^ b)
                s[4 * i + 1] = b ^ all ^ xtime(b ^ c)
                s[4 * i + 2] = c ^ all ^ xtime(c ^ dd)
                s[4 * i + 3] = dd ^ all ^ xtime(dd ^ a)
            }
        }
        for (i = 0; i < 4; i++) {
            s[4 * i] ^= w[4 * r + i][0]
            s[4 * i + 1] ^= w[4 * r + i][1]
            s[4 * i + 2] ^= w[4 * r + i][2]
            s[4 * i + 3] ^= w[4 * r + i][3]
        }
    }
    return s
}

function aesCtrDecrypt(key, iv, data) {
    var ks = aesExpand(key)
    var out = []
    // GCM 的 96 位 IV：计数器块 = IV || 00000002 起递增
    var ctr = [iv[0], iv[1], iv[2], iv[3], iv[4], iv[5], iv[6], iv[7], iv[8], iv[9], iv[10], iv[11], 0, 0, 0, 2]
    var off
    var i
    var k
    for (off = 0; off < data.length; off += 16) {
        var enc = aesEncryptBlock(ks, ctr.slice())
        for (i = 0; i < 16 && off + i < data.length; i++) out.push(data[off + i] ^ enc[i])
        for (k = 15; k >= 12; k--) {
            ctr[k] = (ctr[k] + 1) & 0xff
            if (ctr[k]) break
        }
    }
    return out
}

var B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

function b64ToBytes(str) {
    var s = String(str)
    s = s.replace(/-/g, '+').replace(/_/g, '/').replace(/[^A-Za-z0-9+/]/g, '')
    var out = []
    var i
    var n
    var n2
    var n3
    var n4
    for (i = 0; i + 3 < s.length; i += 4) {
        n = B64_CHARS.indexOf(s.charAt(i))
        n2 = B64_CHARS.indexOf(s.charAt(i + 1))
        n3 = B64_CHARS.indexOf(s.charAt(i + 2))
        n4 = B64_CHARS.indexOf(s.charAt(i + 3))
        out.push(((n << 2) | (n2 >> 4)) & 0xff)
        if (n3 >= 0) out.push((((n2 & 15) << 4) | (n3 >> 2)) & 0xff)
        if (n4 >= 0) out.push((((n3 & 3) << 6) | n4) & 0xff)
    }
    return out
}

function bytesToStr(bytes) {
    var s = ''
    var i = 0
    var c
    var c2
    var c3
    while (i < bytes.length) {
        c = bytes[i++]
        if (c < 0x80) s += String.fromCharCode(c)
        else if (c < 0xe0) {
            c2 = bytes[i++]
            s += String.fromCharCode(((c & 0x1f) << 6) | (c2 & 0x3f))
        } else if (c < 0xf0) {
            c2 = bytes[i++]
            c3 = bytes[i++]
            s += String.fromCharCode(((c & 0x0f) << 12) | ((c2 & 0x3f) << 6) | (c3 & 0x3f))
        } else {
            i += 3
        }
    }
    return s
}

function vnDecrypt(link) {
    var key = []
    var i
    for (i = 0; i < VN_AES.length; i += 2) key.push(parseInt(VN_AES.substring(i, i + 2), 16))
    var all = b64ToBytes(link)
    if (all.length < 29) return ''
    var iv = all.slice(0, 12)
    var ct = all.slice(12, all.length - 16)
    return bytesToStr(aesCtrDecrypt(key, iv, ct))
}
