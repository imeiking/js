/*
 * Anime1（https://anime1.ai）—— XPTV type=3 自定义扩展
 * ---------------------------------------------------
 * 站点：Nuxt 3 SSR，前端只做壳，数据全走独立 API 域
 *   apiBase      = https://api.39dmpxx2.top   （取自 window.__NUXT__.config.public.apiBase）
 *   列表/搜索     = GET /api/v1/series?page&limit&q&genre&region&status&initial&year&sort
 *   详情          = GET /api/v1/series/{series_id}      → episodes[] + seasons[]
 *   播放          = GET /api/v1/series/{sid}/episodes/{eid}/playback → { url, contentType }
 *   推荐          = GET /api/v1/series/{sid}/recommendations
 * 说明：
 *   1. 接口是明文 JSON，无加密、无签名，播放直出 MP4（h264 + aac），实测 2MB/s，不需要 Referer
 *   2. limit 上限 48（>48 返回 400 invalid_query），这里统一用 40
 *   3. apiBase 是随机二级域，站点随时可能换；请求失败会自动回 anime1.ai 首页读 __NUXT__ 配置重取
 *   4. 只用 JSON.parse / JSON.stringify / $fetch，不依赖 Buffer / TextDecoder / atob
 * ---------------------------------------------------
 */

var SITE = 'https://anime1.ai'
var API_DEFAULT = 'https://api.39dmpxx2.top'
var UA =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'
var PAGE_SIZE = 40

var API_BASE = API_DEFAULT // 记住当前可用的 API 域
var BASE_SOURCE = 'default' // default / site
var DETAIL_CACHE = {} // series_id -> 详情对象
var CARD_CACHE = {} // series_id -> 精简卡片字段

/* ============================ 基础工具 ============================ */

function asJson(v) {
    if (v === null || v === undefined) return null
    if (typeof v === 'object') return v
    try {
        return JSON.parse(v)
    } catch (e) {
        return null
    }
}

function bodyOf(res) {
    if (res === null || res === undefined) return ''
    if (typeof res === 'string') return res
    if (res.data !== undefined) return typeof res.data === 'string' ? res.data : JSON.stringify(res.data)
    if (res.body !== undefined) return typeof res.body === 'string' ? res.body : JSON.stringify(res.body)
    return String(res)
}

function statusOf(res) {
    if (res && res.status !== undefined) return res.status
    return 0
}

function num(v, d) {
    var n = Number(v)
    return isNaN(n) ? d : n
}

function enc(s) {
    return encodeURIComponent(String(s === null || s === undefined ? '' : s))
}

// 三种 $fetch 调用风格都兼容：$fetch.get(url,{headers}) / $fetch(url,{headers}) / 原生 fetch
async function rawGet(url) {
    var headers = { 'User-Agent': UA, Accept: 'application/json, text/plain, */*', 'Accept-Language': 'zh-CN,zh;q=0.9' }
    var lastErr = ''
    try {
        if (typeof $fetch === 'function' && $fetch.get) {
            var r1 = await $fetch.get(url, { headers: headers })
            if (statusOf(r1) > 0) return { status: statusOf(r1), text: bodyOf(r1) }
        }
    } catch (e1) {
        lastErr = String(e1)
    }
    try {
        if (typeof $fetch === 'function') {
            var r2 = await $fetch(url, { headers: headers })
            if (statusOf(r2) > 0) return { status: statusOf(r2), text: bodyOf(r2) }
        }
    } catch (e2) {
        lastErr = String(e2)
    }
    try {
        if (typeof fetch === 'function') {
            var r3 = await fetch(url, { headers: headers })
            return { status: r3.status, text: await r3.text() }
        }
    } catch (e3) {
        lastErr = String(e3)
    }
    return { status: 0, text: '', err: lastErr }
}

// 从站点 HTML 里读 apiBase（api 域是随机串，站点换域时靠这里自愈）
async function detectBase() {
    var r = await rawGet(SITE + '/classify')
    var h = String(r.text || '')
    var m = h.match(/apiBase["']?\s*:\s*["'](https?:\/\/[^"']+)["']/)
    if (m && m[1]) {
        API_BASE = m[1].replace(/\/+$/, '')
        BASE_SOURCE = 'site'
        return API_BASE
    }
    return ''
}

async function detectBaseAlt() {
    // 主路径失败时再看一次首页（有的构建只在首页注入配置）
    var r = await rawGet(SITE + '/')
    var h = String(r.text || '')
    var m = h.match(/apiBase["']?\s*:\s*["'](https?:\/\/[^"']+)["']/)
    if (m && m[1]) {
        API_BASE = m[1].replace(/\/+$/, '')
        BASE_SOURCE = 'site'
        return API_BASE
    }
    return ''
}

// 统一 GET：失败先自动纠正 apiBase，再重试一次
async function apiGet(path) {
    var url = API_BASE + path
    var r = await rawGet(url)
    var j = asJson(r.text)
    if (j && (r.status === 0 || r.status < 400)) return j
    // 4xx 是业务性错误（片不存在、参数非法），不必再纠正域名
    if (r.status >= 400 && r.status < 500 && j) {
        return { __err: 'HTTP ' + r.status + ' ' + String(j.error || j.message || '').substring(0, 40) }
    }

    var seen = API_BASE
    var nb = (await detectBase()) || (await detectBaseAlt())
    if (nb && nb !== seen) {
        var r2 = await rawGet(nb + path)
        var j2 = asJson(r2.text)
        if (j2 && (r2.status === 0 || r2.status < 400)) return j2
        return { __err: 'HTTP ' + r2.status + ' ' + String(r2.text).substring(0, 80) }
    }
    return { __err: 'HTTP ' + r.status + ' ' + String(r.text).substring(0, 80) }
}

function qs(obj) {
    var out = []
    for (var k in obj) {
        if (!obj.hasOwnProperty(k)) continue
        var v = obj[k]
        if (v === '' || v === null || v === undefined) continue
        out.push(enc(k) + '=' + enc(v))
    }
    return out.length ? '?' + out.join('&') : ''
}

/* ============================ 配置 ============================ */

function getConfig() {
    return JSON.stringify({
        ver: 1,
        title: 'Anime1 动画',
        site: SITE,
        tabs: [
            { name: '最近更新', ext: {} },
            { name: '热度榜', ext: { sort: 'popular' } },
            { name: '连载中', ext: { status: 'ongoing' } },
            { name: '已完结', ext: { status: 'complete' } },
            { name: '国漫', ext: { region: 'cn' } },
            { name: '日本', ext: { region: 'jp' } },
            { name: '其他地区', ext: { region: 'other' } },
            { name: '动作', ext: { genre: 'action' } },
            { name: '奇幻', ext: { genre: 'fantasy' } },
            { name: '热血', ext: { genre: 'hotblood' } },
            { name: '恋爱', ext: { genre: 'romance' } },
            { name: '校园', ext: { genre: 'school' } },
            { name: '喜剧', ext: { genre: 'comedy' } },
            { name: '异世界', ext: { genre: 'isekai' } },
            { name: '悬疑', ext: { genre: 'mystery' } },
            { name: '科幻', ext: { genre: 'science-fiction' } },
            { name: '2026', ext: { year: '2026' } },
            { name: '2025', ext: { year: '2025' } },
        ],
    })
}

/* ============================ 卡片 ============================ */

var REGION_CN = { tw: '台湾', jp: '日本', cn: '国漫', kr: '韩国', other: '其他' }

function statusCn(s) {
    if (s === 'ongoing') return '连载中'
    if (s === 'complete') return '完结'
    return ''
}

function makeCard(it) {
    var sid = String(it.series_id || '')
    var title = String(it.title || '') || '未命名'
    var pic = String(it.posterUrl || '')
    if (pic.indexOf('//') === 0) pic = 'https:' + pic

    var tags = []
    if (it.releaseYear) tags.push(String(it.releaseYear))
    var rg = REGION_CN[it.region] || ''
    if (rg) tags.push(rg)
    var st = statusCn(it.status)
    if (st) tags.push(st)
    var upd = String(it.updatedOn || '')
    if (upd.length >= 10) tags.push('更新 ' + upd.substring(5, 10))

    var genres = []
    if (it.genres && it.genres.length) {
        for (var i = 0; i < it.genres.length && i < 4; i++) genres.push(String(it.genres[i].label || ''))
    }

    var card = {
        vod_id: sid,
        vod_name: title,
        vod_pic: pic,
        vod_remarks: tags.join(' · '),
        vod_year: String(it.releaseYear || ''),
        vod_area: rg,
        vod_content: String(it.synopsis || '') + (genres.length ? '\n标签：' + genres.join(' / ') : ''),
        ext: { id: sid, name: title, pic: pic, year: String(it.releaseYear || ''), region: rg },
    }
    if (sid) CARD_CACHE[sid] = card.ext
    return card
}

function diagCard(name, detail) {
    return {
        vod_id: 'diag_' + String(name).replace(/[^\w]/g, ''),
        vod_name: name,
        vod_pic: '',
        vod_remarks: String(detail || '').substring(0, 120),
        ext: { id: '', name: name, diag: 1 },
    }
}

/* ============================ 列表 ============================ */

async function getCards(ext) {
    ext = asJson(ext) || {}
    var page = num(ext.page, 1) || 1
    if (page < 1) page = 1

    var q = {
        page: page,
        limit: PAGE_SIZE,
        sort: ext.sort || '',
        genre: ext.genre || '',
        region: ext.region || '',
        status: ext.status || '',
        initial: ext.initial || '',
        year: ext.year || '',
    }

    var d = await apiGet('/api/v1/series' + qs(q))
    var list = []
    if (d && d.__err) return JSON.stringify({ list: [diagCard('[加载失败]', d.__err)] })
    var items = (d && d.items) || []
    for (var i = 0; i < items.length; i++) {
        if (items[i] && items[i].series_id) list.push(makeCard(items[i]))
    }
    if (!list.length) {
        var total = num(d && d.total, 0)
        if (total === 0) list.push(diagCard('[空分类]', '该分类下暂时没有内容'))
        else list.push(diagCard('[已到末页]', '第 ' + page + ' 页没有内容（共 ' + total + ' 部）'))
    }
    return JSON.stringify({ list: list })
}

/* ============================ 分集 ============================ */

async function seriesDetail(sid) {
    if (DETAIL_CACHE[sid]) return DETAIL_CACHE[sid]
    var d = await apiGet('/api/v1/series/' + enc(sid))
    if (d && d.__err) throw new Error(d.__err)
    if (!d || !d.series_id) throw new Error('详情为空')
    DETAIL_CACHE[sid] = d
    return d
}

async function getTracks(ext) {
    ext = asJson(ext) || {}
    var sid = String(ext.id || '')
    if (!sid) return JSON.stringify({ list: [] })

    try {
        var d = await seriesDetail(sid)
        var seasons = (d.seasons && d.seasons.length ? d.seasons : [{ number: d.number || 1, series_id: sid }]).slice()
        seasons.sort(function (a, b) {
            return num(a.number, 0) - num(b.number, 0)
        })

        var groups = []
        for (var s = 0; s < seasons.length; s++) {
            var sObj = seasons[s] || {}
            var sSid = String(sObj.series_id || sid)
            var sd = sSid === sid ? d : await seriesDetail(sSid)
            var eps = sd.episodes || []
            if (!eps.length) continue

            var tracks = []
            for (var i = 0; i < eps.length; i++) {
                var ep = eps[i] || {}
                var eid = String(ep.episode_id || '')
                if (!eid) continue
                var n = num(ep.number, i + 1)
                var nm = String(ep.title || '')
                if (!nm) nm = '第' + n + '集'
                tracks.push({
                    name: nm,
                    ext: { id: sid, sid: sSid, eid: eid, name: nm, n: n, season: num(sObj.number, 1) },
                })
            }
            if (!tracks.length) continue

            var gname = '正片'
            if (seasons.length > 1) gname = '第 ' + num(sObj.number, s + 1) + ' 季'
            if (sSid === sid && seasons.length > 1) gname += '（本页）'
            groups.push({ title: gname, tracks: tracks })
        }

        if (!groups.length) return JSON.stringify({ list: [] })
        return JSON.stringify({ list: groups })
    } catch (e) {
        var m = String(e)
        var tip = m.indexOf('404') >= 0 ? '[该剧集不存在或已下架]' : '[分集加载失败] ' + m.substring(0, 50)
        return JSON.stringify({ list: [{ title: '提示', tracks: [{ name: tip, ext: {} }] }] })
    }
}

/* ============================ 播放 ============================ */

async function getPlayinfo(ext) {
    ext = asJson(ext) || {}
    var sid = String(ext.sid || ext.id || '')
    var eid = String(ext.eid || '')
    var name = String(ext.name || '')

    if (!sid || !eid) return JSON.stringify({ urls: [], msg: '缺少剧集参数' })

    var d = await apiGet('/api/v1/series/' + enc(sid) + '/episodes/' + enc(eid) + '/playback')
    if (d && d.__err) {
        var tipErr = String(d.__err).indexOf('404') >= 0 ? '该集不存在（可能已下架）' : d.__err
        return JSON.stringify({ urls: [], msg: tipErr })
    }
    var url = String((d && d.url) || '')
    if (!url) return JSON.stringify({ urls: [], msg: '该集暂无片源' })
    if (url.indexOf('//') === 0) url = 'https:' + url

    var headers = { 'User-Agent': UA, Accept: '*/*' }
    var ct = String((d && d.contentType) || 'video/mp4')
    var tip = ct.indexOf('mpegurl') >= 0 ? 'HLS' : 'MP4'

    return JSON.stringify({
        urls: [url],
        headers: headers,
        labels: ['直连 · ' + tip],
        msg: (name ? name + ' ｜ ' : '') + tip + ' 直连',
    })
}

/* ============================ 搜索 ============================ */

async function search(ext) {
    ext = asJson(ext) || {}
    var text = String(ext.text || ext.wd || ext.keyword || ext.q || '').trim()
    var page = num(ext.page, 1) || 1
    var list = []
    if (!text) return JSON.stringify({ list: list })

    var d = await apiGet('/api/v1/series' + qs({ q: text, page: page, limit: PAGE_SIZE }))
    if (d && d.__err) return JSON.stringify({ list: [diagCard('[搜索失败]', d.__err)] })
    var items = (d && d.items) || []
    for (var i = 0; i < items.length; i++) {
        if (items[i] && items[i].series_id) list.push(makeCard(items[i]))
    }
    if (!list.length) list.push(diagCard('[无结果]', '未匹配到「' + text + '」'))
    return JSON.stringify({ list: list })
}
