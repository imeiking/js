/*
 * Anime1（https://anime1.ai）—— XPTV type=3 自定义扩展  v2
 * =================================================================
 * v2 相比 v1 的改动（针对「加载失败 / 没海报 / 没播放链接」）：
 *   1. 请求层重写：$fetch 的 5 种调用形态依次尝试（get(url) / get(url,{headers}) /
 *      (url,{method:'GET',headers}) / (url) / 全局 fetch），任何一种能用就跑
 *   2. 双通道：先走 API 域（快、可分页），失败自动回落到站点 SSR 页面
 *      列表 → /classify?genre=&region=&status=&year=    （__NUXT_DATA__ 里取 items）
 *      详情 → /detail/{series_id}                       （episodes 就在 payload 里）
 *      播放 → /video/{series_id}/{episode_id}            （payload 里直接有 .mp4 地址）
 *      搜索 → /search?q=                                （payload 里取 items）
 *      也就是：哪怕 API 域被墙 / DNS 挂了 / 证书不对，只要有 anime1.ai 就能看
 *   3. 失败时不再只丢一句"加载失败"，而是把「API 阶段错误 + 站点阶段错误」写进卡片
 * =================================================================
 * API（明文 JSON，无加密、无签名）：
 *   apiBase = https://api.39dmpxx2.top   （站点 window.__NUXT__.config.public.apiBase）
 *   GET /api/v1/series?page&limit&q&genre&region&status&year&sort   limit 上限 48
 *   GET /api/v1/series/{sid}
 *   GET /api/v1/series/{sid}/episodes/{eid}/playback  → { url, contentType }
 * =================================================================
 */

var SITE = 'https://anime1.ai'
var API_FALLBACK = 'https://api.39dmpxx2.top'
var UA =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36'
var PAGE_SIZE = 40

var API_BASE = API_FALLBACK
var API_OK = true // 最近一次 API 请求是否成功
var LAST_API_ERR = ''
var DETAIL_CACHE = {}
var DETAIL_FALLBACK = {} // sid -> true 表示这条详情是从 HTML 兜底拿的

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

function num(v, d) {
    var n = Number(v)
    return isNaN(n) ? d : n
}

function enc(s) {
    return encodeURIComponent(String(s === null || s === undefined ? '' : s))
}

function cut(s, n) {
    s = String(s === null || s === undefined ? '' : s)
    return s.length > n ? s.substring(0, n) + '…' : s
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

/* ============================ 请求层 ============================ */

// 把各种返回形态统一成 { status, text }
function norm(res) {
    if (res === null || res === undefined) return { status: 0, text: '' }
    if (typeof res === 'string') return { status: res.length ? 200 : 0, text: res }
    if (typeof res !== 'object') return { status: 200, text: String(res) }

    var st = 0
    if (res.status !== undefined) st = num(res.status, 0)
    else if (res.statusCode !== undefined) st = num(res.statusCode, 0)
    else if (res.code !== undefined) st = num(res.code, 0)
    if (!st) st = 200

    var body = res.data
    if (body === undefined || body === null) body = res.body
    if (body === undefined || body === null) body = res._data
    if (body === undefined || body === null) body = res.text
    if (body === undefined || body === null) body = ''

    var text
    if (typeof body === 'string') text = body
    else {
        try {
            text = JSON.stringify(body)
        } catch (e) {
            text = String(body)
        }
    }
    if (!text || text === '{}' || text === 'null') {
        // 有些实现把结果直接挂在返回对象上
        try {
            var alt = JSON.stringify(res)
            if (alt && alt.length > 4) text = alt
        } catch (e2) {}
    }
    return { status: st, text: text }
}

var HEAD_JSON = { Accept: 'application/json, text/plain, */*', 'Accept-Language': 'zh-CN,zh;q=0.9' }
var HEAD_HTML = { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8', 'Accept-Language': 'zh-CN,zh;q=0.9' }

// 依次尝试多种调用方式，任意一种拿到内容即返回
async function fetchAny(url, headers) {
    var errs = []
    var f = typeof $fetch !== 'undefined' ? $fetch : null

    if (f) {
        if (typeof f.get === 'function') {
            try {
                var a = norm(await f.get(url))
                if (a.text) return a
            } catch (e1) {
                errs.push('get#1 ' + cut(e1, 40))
            }
            try {
                var b = norm(await f.get(url, { headers: headers }))
                if (b.text) return b
            } catch (e2) {
                errs.push('get#2 ' + cut(e2, 40))
            }
        }
        if (typeof f === 'function') {
            try {
                var c = norm(await f(url, { method: 'GET', headers: headers }))
                if (c.text) return c
            } catch (e3) {
                errs.push('fn#1 ' + cut(e3, 40))
            }
            try {
                var d = norm(await f(url))
                if (d.text) return d
            } catch (e4) {
                errs.push('fn#2 ' + cut(e4, 40))
            }
        }
    }

    if (typeof fetch === 'function') {
        try {
            var r = await fetch(url, { headers: headers })
            var t = await r.text()
            if (t) return { status: r.status, text: t }
        } catch (e5) {
            errs.push('fetch ' + cut(e5, 40))
        }
    }
    return { status: 0, text: '', err: errs.join(' / ') }
}

/* ============================ API 层 ============================ */

async function detectBase() {
    var r = await fetchAny(SITE + '/classify', HEAD_HTML)
    var m = String(r.text || '').match(/apiBase["']?\s*:\s*["'](https?:\/\/[^"']+)["']/)
    if (m && m[1]) {
        API_BASE = m[1].replace(/\/+$/, '')
        return API_BASE
    }
    return ''
}

async function apiGet(path) {
    var r = await fetchAny(API_BASE + path, HEAD_JSON)
    var j = asJson(r.text)
    if (j && !j.__err && (r.status === 0 || r.status < 400)) {
        API_OK = true
        LAST_API_ERR = ''
        return j
    }
    if (r.status >= 400 && r.status < 500 && j) {
        // 业务错误（404 not_found / 400 invalid_query），不用换域名
        API_OK = true
        return { __err: 'HTTP ' + r.status + ' ' + String(j.error || j.message || '') }
    }

    LAST_API_ERR = 'API ' + (r.status ? 'HTTP ' + r.status : '不可达')

    // 域名被换掉时自愈一次
    var old = API_BASE
    var nb = await detectBase()
    if (nb && nb !== old) {
        var r2 = await fetchAny(nb + path, HEAD_JSON)
        var j2 = asJson(r2.text)
        if (j2 && (r2.status === 0 || r2.status < 400)) {
            API_OK = true
            LAST_API_ERR = ''
            return j2
        }
        LAST_API_ERR = 'API(新域) ' + (r2.status ? 'HTTP ' + r2.status : '不可达')
    }
    API_OK = false
    return { __err: LAST_API_ERR }
}

/* ============================ 站点 SSR 兜底 ============================ */

async function htmlGet(path) {
    var r = await fetchAny(SITE + path, HEAD_HTML)
    return r.text || ''
}

// __NUXT_DATA__ 是「值数组 + 下标引用」的压缩结构，这里还原成普通对象
function nuxtArray(html) {
    var m = String(html || '').match(/id="__NUXT_DATA__"[^>]*>([\s\S]*?)<\/script>/)
    if (!m) return null
    var arr = asJson(m[1])
    if (!arr || !arr.length) return null
    return arr
}

function deref(arr, v, depth) {
    depth = depth || 0
    if (depth > 6) return null
    if (typeof v === 'number' && v >= 0 && v < arr.length) {
        var raw = arr[v]
        if (typeof raw === 'number' && v === raw) return raw
        return deref(arr, raw, depth + 1)
    }
    if (v && typeof v === 'object') {
        if (v instanceof Array || (v.length !== undefined && v.splice !== undefined)) {
            var out = []
            for (var i = 0; i < v.length && i < 300; i++) out.push(deref(arr, v[i], depth + 1))
            return out
        }
        var o = {}
        for (var k in v) {
            if (!v.hasOwnProperty(k)) continue
            if (k === 'token' || k === 'value') continue
            o[k] = deref(arr, v[k], depth + 1)
        }
        return o
    }
    return v
}

// 列表页：找 payload 里第一个含 items/total 的对象
function pickList(html) {
    var arr = nuxtArray(html)
    if (!arr) return null
    for (var i = 0; i < arr.length; i++) {
        var v = arr[i]
        if (v && typeof v === 'object' && v.items !== undefined && v.total !== undefined) {
            var itemsRaw = typeof v.items === 'number' ? arr[v.items] : v.items
            var items = []
            if (itemsRaw && itemsRaw.length !== undefined) {
                for (var k = 0; k < itemsRaw.length; k++) items.push(deref(arr, itemsRaw[k]))
            }
            return { total: deref(arr, v.total), items: items }
        }
    }
    return null
}

// 详情页：找 payload 里含 episodes 的对象
function pickDetail(html) {
    var arr = nuxtArray(html)
    if (!arr) return null
    for (var i = 0; i < arr.length; i++) {
        var v = arr[i]
        if (v && typeof v === 'object' && v.episodes !== undefined) {
            var d = deref(arr, v)
            if (d && d.episodes && d.episodes.length) return d
        }
    }
    return null
}

// 播放页：payload 里直接有 .mp4 / .m3u8 地址
function pickPlay(html) {
    var arr = nuxtArray(html)
    if (arr) {
        for (var i = 0; i < arr.length; i++) {
            var s = arr[i]
            if (typeof s !== 'string') continue
            if (s.indexOf('http') !== 0) continue
            if (!/\.(mp4|m3u8|m4v|mov)(\?|$)/i.test(s)) continue
            return s
        }
    }
    // 再退一步：直接在 HTML 里找
    var m = String(html || '').match(/https?:\/\/[^"'\s\\]+\.(?:mp4|m3u8)[^"'\s\\]*/)
    if (m) return m[0].replace(/\\u002F/g, '/')
    return ''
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
    var sid = String((it && it.series_id) || '')
    var title = String((it && it.title) || '') || '未命名'
    var pic = String((it && it.posterUrl) || '')
    if (pic.indexOf('//') === 0) pic = 'https:' + pic

    var tags = []
    if (it.releaseYear) tags.push(String(it.releaseYear))
    var rg = REGION_CN[it.region] || ''
    if (rg) tags.push(rg)
    var st = statusCn(it.status)
    if (st) tags.push(st)
    var upd = String(it.updatedOn || '')
    if (/^\d{4}-\d{2}-\d{2}/.test(upd)) tags.push('更新 ' + upd.substring(5, 10))

    var genres = []
    if (it.genres && it.genres.length) {
        for (var i = 0; i < it.genres.length && i < 4; i++) genres.push(String((it.genres[i] || {}).label || ''))
    }

    return {
        vod_id: sid,
        vod_name: title,
        vod_pic: pic,
        vod_remarks: tags.join(' · '),
        vod_year: String(it.releaseYear || ''),
        vod_area: rg,
        vod_content: String(it.synopsis || '') + (genres.length ? '\n标签：' + genres.join(' / ') : ''),
        ext: { id: sid, name: title, pic: pic, year: String(it.releaseYear || ''), region: rg },
    }
}

function diagCard(name, detail) {
    return {
        vod_id: 'diag_' + String(name).replace(/[^\w]/g, ''),
        vod_name: name,
        vod_pic: '',
        vod_remarks: cut(detail, 110),
        ext: { id: '', name: name, diag: 1 },
    }
}

/* ============================ 列表 ============================ */

function cardsFromItems(items) {
    var out = []
    for (var i = 0; i < items.length; i++) {
        var it = items[i]
        if (it && it.series_id) out.push(makeCard(it))
    }
    return out
}

async function getCards(ext) {
    ext = asJson(ext) || {}
    var page = num(ext.page, 1) || 1
    if (page < 1) page = 1

    // 1) API
    var d = await apiGet(
        '/api/v1/series' +
            qs({
                page: page,
                limit: PAGE_SIZE,
                sort: ext.sort || '',
                genre: ext.genre || '',
                region: ext.region || '',
                status: ext.status || '',
                initial: ext.initial || '',
                year: ext.year || '',
            })
    )
    if (d && !d.__err) {
        var list = cardsFromItems(d.items || [])
        if (list.length) return JSON.stringify({ list: list })
        var total = num(d.total, 0)
        return JSON.stringify({
            list: [total === 0 ? diagCard('[空分类]', '该分类下暂时没有内容') : diagCard('[已到末页]', '第 ' + page + ' 页没有内容（共 ' + total + ' 部）')],
        })
    }
    var apiErr = (d && d.__err) || LAST_API_ERR || 'API 无响应'

    // 2) 站点 SSR 兜底（只有第 1 页）
    if (page > 1) {
        return JSON.stringify({ list: [diagCard('[已到末页]', '备用模式下只提供第 1 页 ｜ ' + cut(apiErr, 60))] })
    }
    try {
        var html = await htmlGet(
            '/classify' + qs({ genre: ext.genre || '', region: ext.region || '', status: ext.status || '', year: ext.year || '' })
        )
        var pl = pickList(html)
        var list2 = cardsFromItems((pl && pl.items) || [])
        if (list2.length) return JSON.stringify({ list: list2 })
        return JSON.stringify({ list: [diagCard('[加载失败]', 'API：' + cut(apiErr, 40) + ' ｜ 站点：页面无数据')] })
    } catch (e) {
        return JSON.stringify({ list: [diagCard('[加载失败]', 'API：' + cut(apiErr, 40) + ' ｜ 站点：' + cut(e, 40))] })
    }
}

/* ============================ 分集 ============================ */

async function seriesDetail(sid) {
    if (DETAIL_CACHE[sid]) return DETAIL_CACHE[sid]
    var d = await apiGet('/api/v1/series/' + enc(sid))
    if (d && !d.__err && d.series_id) {
        DETAIL_CACHE[sid] = d
        return d
    }
    // 兜底：详情页 SSR
    var html = await htmlGet('/detail/' + enc(sid))
    var dd = pickDetail(html)
    if (dd && dd.episodes && dd.episodes.length) {
        dd.series_id = dd.series_id || sid
        DETAIL_CACHE[sid] = dd
        DETAIL_FALLBACK[sid] = true
        return dd
    }
    throw new Error(d && d.__err ? d.__err : '详情页无分集数据')
}

async function getTracks(ext) {
    ext = asJson(ext) || {}
    var sid = String(ext.id || '')
    if (!sid) return JSON.stringify({ list: [] })

    try {
        var d = await seriesDetail(sid)
        var seasons = d.seasons && d.seasons.length ? d.seasons.slice() : [{ number: d.number || 1, series_id: sid }]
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
                var nm = String(ep.title || '') || '第' + n + '集'
                tracks.push({ name: nm, ext: { id: sid, sid: sSid, eid: eid, name: nm, n: n, season: num(sObj.number, 1) } })
            }
            if (!tracks.length) continue

            var gname = '正片'
            if (seasons.length > 1) gname = '第 ' + num(sObj.number, s + 1) + ' 季' + (sSid === sid ? '（本页）' : '')
            groups.push({ title: gname, tracks: tracks })
        }
        return JSON.stringify({ list: groups })
    } catch (e) {
        var m = String(e)
        var tip = m.indexOf('404') >= 0 ? '[该剧集不存在或已下架]' : '[分集加载失败] ' + cut(m, 50)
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

    var headers = { 'User-Agent': UA, Accept: '*/*' }

    // 1) API
    var d = await apiGet('/api/v1/series/' + enc(sid) + '/episodes/' + enc(eid) + '/playback')
    var url = ''
    if (d && !d.__err) url = String(d.url || '')
    if (url) {
        if (url.indexOf('//') === 0) url = 'https:' + url
        var ct = String((d && d.contentType) || 'video/mp4')
        return JSON.stringify({
            urls: [url],
            headers: headers,
            labels: ['直连 · ' + (ct.indexOf('mpegurl') >= 0 ? 'HLS' : 'MP4')],
            msg: (name ? name + ' ｜ ' : '') + '直连',
        })
    }

    // 2) 兜底：播放页 SSR 里直接就有 mp4 地址
    try {
        var html = await htmlGet('/video/' + enc(sid) + '/' + enc(eid))
        var u2 = pickPlay(html)
        if (u2) {
            return JSON.stringify({
                urls: [u2],
                headers: headers,
                labels: ['直连 · MP4'],
                msg: (name ? name + ' ｜ ' : '') + '备用通道',
            })
        }
    } catch (e) {}

    var err = (d && d.__err) || '取不到播放地址'
    var tip = String(err).indexOf('404') >= 0 ? '该集不存在（可能已下架）' : cut(err, 80)
    return JSON.stringify({ urls: [], msg: tip })
}

/* ============================ 搜索 ============================ */

async function search(ext) {
    ext = asJson(ext) || {}
    var text = String(ext.text || ext.wd || ext.keyword || ext.q || '').trim()
    var page = num(ext.page, 1) || 1
    if (!text) return JSON.stringify({ list: [] })

    var d = await apiGet('/api/v1/series' + qs({ q: text, page: page, limit: PAGE_SIZE }))
    if (d && !d.__err) {
        var list = cardsFromItems(d.items || [])
        if (list.length) return JSON.stringify({ list: list })
        return JSON.stringify({ list: [diagCard('[无结果]', '未匹配到「' + cut(text, 20) + '」')] })
    }

    // 兜底：搜索页 SSR
    if (page > 1) return JSON.stringify({ list: [diagCard('[已到末页]', '备用模式只提供第 1 页')] })
    try {
        var html = await htmlGet('/search' + qs({ q: text }))
        var pl = pickList(html)
        var list2 = cardsFromItems((pl && pl.items) || [])
        if (list2.length) return JSON.stringify({ list: list2 })
        return JSON.stringify({ list: [diagCard('[无结果]', '未匹配到「' + cut(text, 20) + '」')] })
    } catch (e) {
        return JSON.stringify({ list: [diagCard('[搜索失败]', cut(e, 80))] })
    }
}
