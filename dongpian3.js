/* XPTV 扩展源：懂片帝（dongpian3.com）
 * type=3 JS 源，接口为 /v1/* ，需要 HMAC-SHA256 请求签名
 * 签名串 = METHOD \n pathname+search \n timestamp \n nonce
 * 头部：X-AI-Movie-Site-Host / x-ai-movie-timestamp / x-ai-movie-nonce / x-ai-movie-signature
 */

var BASE = 'https://dongpian3.com'
var HOST = 'dongpian3.com'
var UA =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
var SIGN_KEY = '8b9a908a05eac640e1ee06f52acaa741bfe4ba9e004eeffdbeb635e532e06666'

/* ============================ 工具 ============================ */

function asJson(v) {
    if (!v) return {}
    if (typeof v === 'string') {
        try {
            var o = JSON.parse(v)
            return o && typeof o === 'object' ? o : {}
        } catch (e) {
            return {}
        }
    }
    return typeof v === 'object' ? v : {}
}

function bodyOf(res) {
    if (res === null || res === undefined) return ''
    if (typeof res === 'string') return res
    if (res.data !== undefined) return typeof res.data === 'string' ? res.data : JSON.stringify(res.data)
    if (res.body !== undefined) return typeof res.body === 'string' ? res.body : JSON.stringify(res.body)
    return String(res)
}

function statusOf(res) {
    if (!res) return 0
    if (typeof res === 'object') {
        if (typeof res.status === 'number') return res.status
        if (typeof res.statusCode === 'number') return res.statusCode
        if (typeof res.code === 'number') return res.code
    }
    return 200
}

function wait(ms) {
    try {
        if (typeof setTimeout === 'function') {
            return new Promise(function (r) {
                setTimeout(r, ms)
            })
        }
    } catch (e) {}
    return Promise.resolve()
}

function num(v, d) {
    var n = parseInt(v, 10)
    return isNaN(n) ? d : n
}

function esc(s) {
    return encodeURIComponent(String(s === undefined || s === null ? '' : s))
}

function decodeEntities(s) {
    if (!s) return ''
    return String(s)
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&nbsp;/g, ' ')
}

/* ============================ SHA-256 / HMAC ============================ */

var Sha256 = (function () {
    var K = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ]

    function utf8(str) {
        var out = []
        for (var i = 0; i < str.length; i++) {
            var c = str.charCodeAt(i)
            if (c < 0x80) out.push(c)
            else if (c < 0x800) {
                out.push(0xc0 | (c >> 6), 0x80 | (c & 63))
            } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
                var c2 = str.charCodeAt(i + 1)
                if (c2 >= 0xdc00 && c2 <= 0xdfff) {
                    var cp = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00)
                    out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63))
                    i++
                } else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63))
            } else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63))
        }
        return out
    }

    function rotr(x, n) {
        return (x >>> n) | (x << (32 - n))
    }

    // 输入字节数组，输出 32 字节摘要数组
    function digest(bytes) {
        var H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]
        var l = bytes.length
        var withPad = bytes.slice(0)
        withPad.push(0x80)
        while (withPad.length % 64 !== 56) withPad.push(0)
        var bitLen = l * 8
        // 64 位长度，高位补 0（消息不会超 2^32 位）
        withPad.push(0, 0, 0, 0, (bitLen >>> 24) & 255, (bitLen >>> 16) & 255, (bitLen >>> 8) & 255, bitLen & 255)

        var w = new Array(64)
        for (var off = 0; off < withPad.length; off += 64) {
            for (var i = 0; i < 16; i++) {
                w[i] =
                    (withPad[off + i * 4] << 24) |
                    (withPad[off + i * 4 + 1] << 16) |
                    (withPad[off + i * 4 + 2] << 8) |
                    withPad[off + i * 4 + 3]
            }
            for (var j = 16; j < 64; j++) {
                var s0 = rotr(w[j - 15], 7) ^ rotr(w[j - 15], 18) ^ (w[j - 15] >>> 3)
                var s1 = rotr(w[j - 2], 17) ^ rotr(w[j - 2], 19) ^ (w[j - 2] >>> 10)
                w[j] = (w[j - 16] + s0 + w[j - 7] + s1) | 0
            }
            var a = H[0],
                b = H[1],
                c = H[2],
                d = H[3],
                e = H[4],
                f = H[5],
                g = H[6],
                h = H[7]
            for (var r = 0; r < 64; r++) {
                var S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
                var ch = (e & f) ^ (~e & g)
                var t1 = (h + S1 + ch + K[r] + w[r]) | 0
                var S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
                var maj = (a & b) ^ (a & c) ^ (b & c)
                var t2 = (S0 + maj) | 0
                h = g
                g = f
                f = e
                e = (d + t1) | 0
                d = c
                c = b
                b = a
                a = (t1 + t2) | 0
            }
            H[0] = (H[0] + a) | 0
            H[1] = (H[1] + b) | 0
            H[2] = (H[2] + c) | 0
            H[3] = (H[3] + d) | 0
            H[4] = (H[4] + e) | 0
            H[5] = (H[5] + f) | 0
            H[6] = (H[6] + g) | 0
            H[7] = (H[7] + h) | 0
        }
        var out = []
        for (var k = 0; k < 8; k++) {
            out.push((H[k] >>> 24) & 255, (H[k] >>> 16) & 255, (H[k] >>> 8) & 255, H[k] & 255)
        }
        return out
    }

    function hex(bytes) {
        var s = ''
        for (var i = 0; i < bytes.length; i++) {
            var h = bytes[i].toString(16)
            s += h.length === 1 ? '0' + h : h
        }
        return s
    }

    function hmacHex(keyStr, msgStr) {
        var key = utf8(keyStr)
        if (key.length > 64) key = digest(key)
        while (key.length < 64) key.push(0)
        var ipad = [],
            opad = []
        for (var i = 0; i < 64; i++) {
            ipad.push(key[i] ^ 0x36)
            opad.push(key[i] ^ 0x5c)
        }
        var inner = digest(ipad.concat(utf8(msgStr)))
        return hex(digest(opad.concat(inner)))
    }

    function sha256Hex(str) {
        return hex(digest(utf8(str)))
    }

    return { hmacHex: hmacHex, sha256Hex: sha256Hex, utf8: utf8 }
})()

/* ============================ 请求 ============================ */

function randHex(n) {
    var s = ''
    for (var i = 0; i < n; i++) {
        var v = Math.floor(Math.random() * 256)
        s += (v < 16 ? '0' : '') + v.toString(16)
    }
    return s
}

function signHeaders(method, pathQuery) {
    var ts = String(Date.now())
    var nonce = randHex(16)
    var sig = Sha256.hmacHex(SIGN_KEY, method + '\n' + pathQuery + '\n' + ts + '\n' + nonce)
    return {
        'X-AI-Movie-Site-Host': HOST,
        'x-ai-movie-timestamp': ts,
        'x-ai-movie-nonce': nonce,
        'x-ai-movie-signature': sig,
        'User-Agent': UA,
        Accept: 'application/json',
        Referer: BASE + '/',
    }
}

async function dpGet(pathQuery) {
    var h = signHeaders('GET', pathQuery)
    var url = BASE + pathQuery
    var res
    var hasXf = typeof $fetch !== 'undefined' && $fetch
    if (hasXf && typeof $fetch.get === 'function') res = await $fetch.get(url, { headers: h })
    else if (typeof $fetch === 'function') res = await $fetch(url, { headers: h })
    else if (typeof fetch === 'function') res = await fetch(url, { headers: h })
    else throw new Error('运行环境不支持网络请求')

    // 兼容 fetch Response / {$status, data} / {$status, body} / 纯字符串
    if (res && typeof res === 'object' && typeof res.text === 'function' && typeof res.json === 'function') {
        var st = typeof res.status === 'number' ? res.status : 200
        var tx = await res.text()
        return { status: st, text: tx }
    }
    return { status: statusOf(res), text: bodyOf(res) }
}

// 站点偶发返回 HTTP 200 + {"error":"internal_error"}，需识别并重试
async function dpJsonOnce(pathQuery) {
    var r = await dpGet(pathQuery)
    var j = null
    try {
        j = JSON.parse(r.text)
    } catch (e) {
        j = null
    }
    if (!j) throw new Error('HTTP ' + r.status + ' 数据异常')
    if (j.error || j.errors) {
        var m = j.error
        if (m && typeof m === 'object') m = m.message || m.code || ''
        throw new Error(String(m || 'server_error') + (j.message ? ':' + j.message : ''))
    }
    if (r.status >= 400) throw new Error('HTTP ' + r.status)
    var sts = j.source_statuses || []
    for (var k = 0; k < sts.length; k++) {
        if (sts[k] && sts[k].status && sts[k].status !== 'ok') {
            throw new Error(sts[k].message || '数据源暂时不可用')
        }
    }
    return j
}

async function dpJson(pathQuery, retry) {
    var n = typeof retry === 'number' ? retry : 3
    var last = null
    for (var i = 0; i < n; i++) {
        try {
            return await dpJsonOnce(pathQuery)
        } catch (e) {
            last = e
            if (i < n - 1) await wait(260 * (i + 1))
        }
    }
    throw last || new Error('请求失败')
}

/* ============================ 卡片 ============================ */

var KIND_LABEL = {
    movie: '电影',
    series: '剧集',
    short_drama: '短剧',
    anime: '动漫',
    variety: '综艺',
    documentary: '纪录片',
    sports: '体育',
}

function makeCard(card) {
    var title = decodeEntities(card.title || card.normalized_title || '')
    var pic = card.poster_url || card.carousel_url || card.backdrop_url || ''
    var bits = []
    if (card.remarks) bits.push(card.remarks)
    if (card.year) bits.push(String(card.year))
    if (typeof card.score === 'number' && card.score > 0) bits.push(card.score.toFixed(1) + '分')
    if (!bits.length && KIND_LABEL[card.content_kind]) bits.push(KIND_LABEL[card.content_kind])
    return {
        vod_id: String(card.id || ''),
        vod_name: title,
        vod_pic: pic,
        vod_remarks: bits.join(' · '),
        ext: { id: String(card.id || '') },
    }
}

/* ============================ 列表 ============================ */

// 列表接口整体不可用时，用首页/短剧 feed 拼一个备用列表（仅第一页）
async function feedCardsByKind(kind) {
    var pool = await feedPool()
    var seen = {}
    var out = []
    for (var i = 0; i < pool.length; i++) {
        var c = pool[i]
        var id = String(c.id || '')
        if (!id || seen[id]) continue
        if (kind && c.content_kind && c.content_kind !== kind) continue
        seen[id] = 1
        out.push(makeCard(c))
        if (out.length >= 40) break
    }
    return out
}

function catalogQuery(kind, sort, win, page, limit) {
    var qs = '?sort=' + esc(sort) + '&window=' + esc(win) + '&page=' + page + '&limit=' + limit
    if (kind) qs = '?kind=' + esc(kind) + '&' + qs.substring(1)
    return '/v1/browse/catalog' + qs
}

var _listCache = {}

async function getCards(ext) {
    ext = asJson(ext)
    var page = num(ext.page, 1)
    if (page < 1) page = 1
    var limit = num(ext.limit, 20)
    if (limit < 5 || limit > 50) limit = 20
    var kind = ext.kind ? String(ext.kind) : ''
    var sort = ext.sort ? String(ext.sort) : 'trending'
    var win = ext.window ? String(ext.window) : 'week'

    // 主查询失败（站点 trending 数据源偶发不可用）时退到最新/近一月
    var plan = [
        [sort, win],
        ['latest', win],
        ['trending', 'month'],
        ['latest', 'all'],
        ['trending', 'all'],
        ['', ''],
    ]
    var lastMsg = ''
    for (var i = 0; i < plan.length; i++) {
        var path
        var pi = i
        if (!plan[pi][0] && !plan[pi][1]) {
            // 最后兜底：不带排序条件，让服务端用默认排序
            path = '/v1/browse/catalog?page=' + page + '&limit=' + limit + (kind ? '&kind=' + esc(kind) : '')
        } else {
            path = catalogQuery(kind, plan[pi][0], plan[pi][1], page, limit)
        }
        if (_listCache[path] && _listCache[path].t > Date.now() - 90000) return _listCache[path].v
        try {
            var j = await dpJson(path, 1)
            var list = (j.cards || []).map(makeCard)
            var pag = j.pagination || {}
            var total = num(pag.total, 0)
            if (!list.length && total === 0 && i < plan.length - 1) {
                lastMsg = '数据源暂时不可用'
                continue
            }
            var pc = total > 0 ? Math.ceil(total / limit) : page
            if (pc < page) pc = page
            if (!list.length) return JSON.stringify({ list: [], page: page, pagecount: page, msg: '该页没有内容' })
            var out = JSON.stringify({ list: list, page: page, pagecount: pc })
            _listCache[path] = { t: Date.now(), v: out }
            return out
        } catch (e) {
            lastMsg = String(e).substring(0, 110)
        }
    }
    // 全部变体失败：稍等后用主参数再试一次（站点抖动常在几百毫秒内恢复）
    try {
        await wait(500)
        var p0 = catalogQuery(kind, sort, win, page, limit)
        var j0 = await dpJson(p0, 1)
        var l0 = (j0.cards || []).map(makeCard)
        if (l0.length) {
            var pg0 = j0.pagination || {}
            var t0 = num(pg0.total, 0)
            var pc0 = t0 > 0 ? Math.ceil(t0 / limit) : page
            if (pc0 < page) pc0 = page
            var o0 = JSON.stringify({ list: l0, page: page, pagecount: pc0 })
            _listCache[p0] = { t: Date.now(), v: o0 }
            return o0
        }
    } catch (e4) {}

    if (page === 1) {
        try {
            var fb = await feedCardsByKind(kind)
            if (fb.length) return JSON.stringify({ list: fb, page: 1, pagecount: 1, msg: '备用列表' })
        } catch (e3) {}
    }
    return JSON.stringify({ list: [], page: page, pagecount: page, msg: lastMsg || '加载失败' })
}

/* ============================ 详情 / 分集 ============================ */

var _detailCache = {}

async function fetchDetail(id) {
    if (_detailCache[id] && _detailCache[id].t > Date.now() - 120000) return _detailCache[id].d
    var d = await dpJson('/v1/catalog/' + esc(id))
    _detailCache[id] = { d: d, t: Date.now() }
    return d
}

function mainEpisodes(d) {
    var eps = (d.episodes || []).slice(0)
    var main = eps.filter(function (e) {
        return !e.episode_track || e.episode_track === 'main'
    })
    if (!main.length) main = eps
    // 后端已按集数/播出顺序返回；综艺等存在 number 缺失的条目，重新排序会打乱顺序，故保持原序
    return main
}

// 集名清洗：纯数字日期（如 20261024）转成「10月24日 加更」，过长标题截断
function epName(ep, i) {
    var nm = String(ep.title || '').replace(/\s+/g, ' ').trim()
    if (/^\d{8}$/.test(nm)) return nm.substring(4, 6) + '月' + nm.substring(6, 8) + '日 加更'
    if (!nm) {
        var no = num(ep.number, i + 1)
        return '第' + no + '集'
    }
    if (nm.length > 40) nm = nm.substring(0, 40)
    return nm
}

async function getTracks(ext) {
    ext = asJson(ext)
    var id = String(ext.id || '')
    if (!id) return JSON.stringify({ list: [] })
    try {
        var d = await fetchDetail(id)
        var eps = mainEpisodes(d)
        var tracks = []
        if (eps.length) {
            for (var i = 0; i < eps.length; i++) {
                var ep = eps[i]
                var no = num(ep.number, i + 1)
                var nm = epName(ep, i)
                tracks.push({ name: nm, ext: { id: id, ep: no, token: ep.token || '', name: d.title || '' } })
            }
        } else {
            tracks.push({ name: '正片', ext: { id: id, ep: 1, token: '', name: d.title || '' } })
        }
        var head = (d.title || '懂片帝') + ' · 共' + tracks.length + '集'
        if (d.description) head += ''
        return JSON.stringify({ list: [{ title: head, tracks: tracks }] })
    } catch (e) {
        return JSON.stringify({ list: [{ title: '懂片帝', tracks: [{ name: '正片', ext: { id: id, ep: 1 } }] }] })
    }
}

/* ============================ 播放 ============================ */

// 线路优先级：越靠前越先尝试（按实测可用度排序）
var LINE_ORDER = [
    // 实测可播（北京节点 curl+ffprobe 通过）
    'hongniu',
    'bfzy',
    'hhzy',
    'xinlang',
    'subo',
    'mgzy',
    'dytt',
    'ikun',
    'liangzi',
    // 常见线路
    'zuida',
    'zy360',
    'jinying',
    'iqiyi',
    'uku',
    'maoyan',
    'maotai',
    'xigua',
    'mdzy',
    'niuniu',
    'jszy',
    // 实测常挂/超时，放最后兜底
    'ffzy',
    'yyzy1080',
    'yzzy',
    'wsyzy',
    'suoni',
    'wujin',
]

function lineRank(pid) {
    var i = LINE_ORDER.indexOf(String(pid || ''))
    return i < 0 ? 100 : i
}

function hasDirect(opts) {
    for (var i = 0; i < opts.length; i++) {
        if (String(opts[i].url || '').indexOf('http') === 0) return true
    }
    return false
}

var _playCache = {}

async function resolveToken(token) {
    if (_playCache[token] && _playCache[token].t > Date.now() - 60000) return _playCache[token].d
    var d = await dpJson('/v1/playback/resolve/' + esc(token))
    _playCache[token] = { d: d, t: Date.now() }
    return d
}

async function getPlayinfo(ext) {
    ext = asJson(ext)
    var token = String(ext.token || '')
    var id = String(ext.id || '')
    var ep = num(ext.ep, 1)
    var headers = { 'User-Agent': UA, Accept: '*/*', Referer: BASE + '/' }
    try {
        if (!token && id) {
            var d = await fetchDetail(id)
            var eps = mainEpisodes(d)
            var pick = null
            for (var i = 0; i < eps.length; i++) {
                if (num(eps[i].number, 0) === ep) {
                    pick = eps[i]
                    break
                }
            }
            if (!pick && eps.length) pick = eps[0]
            if (pick) token = pick.token || ''
        }
        if (!token) return JSON.stringify({ urls: [], msg: '缺少播放令牌' })
        var j = await resolveToken(token)
        var opts = j.line_options || []
        if (!hasDirect(opts)) {
            // 偶发 internal_error / 空线路，稍等后重新解析
            await wait(700)
            delete _playCache[token]
            try {
                j = await resolveToken(token)
                opts = j.line_options || []
            } catch (e2) {}
        }
        var direct = []
        for (var k = 0; k < opts.length; k++) {
            var o = opts[k]
            var u = String(o.url || '')
            if (u.indexOf('http') !== 0) continue
            direct.push({ url: u, pid: o.provider_id, label: o.label, pri: num(o.preference_weight, 0), sel: o.selected ? 1 : 0 })
        }
        // 以实测线路优先级为主，服务端 preference_weight 作为同档内排序
        direct.sort(function (a, b) {
            var ra = lineRank(a.pid),
                rb = lineRank(b.pid)
            if (ra !== rb) return ra - rb
            if (b.pri !== a.pri) return b.pri - a.pri
            return b.sel - a.sel
        })
        var urls = []
        var seen = {}
        for (var m = 0; m < direct.length && urls.length < 16; m++) {
            if (seen[direct[m].url]) continue
            seen[direct[m].url] = 1
            urls.push(direct[m].url)
        }
        if (!urls.length) return JSON.stringify({ urls: [], msg: '该集暂无可用直链' })
        return JSON.stringify({
            urls: urls,
            headers: headers,
            msg: String(ext.name ? ext.name + ' · ' : '') + urls.length + ' 条线路',
        })
    } catch (e) {
        return JSON.stringify({ urls: [], headers: headers, msg: String(e).substring(0, 110) })
    }
}

/* ============================ 搜索 ============================ */

// 站点搜索源偶尔整体不可用，取首页/短剧 feed 做本地关键词兜底
var _poolCache = { t: 0, d: [] }

async function feedPool() {
    if (_poolCache.d.length && _poolCache.t > Date.now() - 120000) return _poolCache.d
    var out = []
    var feeds = ['/v1/feed/home', '/v1/short-drama/feed']
    for (var i = 0; i < feeds.length; i++) {
        try {
            var j = await dpJson(feeds[i], 1)
            var secs = j.sections || []
            for (var k = 0; k < secs.length; k++) {
                var cs = secs[k].cards || []
                for (var m = 0; m < cs.length; m++) out.push(cs[m])
            }
            var its = j.items || j.cards || []
            for (var n = 0; n < its.length; n++) out.push(its[n])
        } catch (e) {}
    }
    if (out.length) _poolCache = { t: Date.now(), d: out }
    return out
}

function kwMatch(title, kw) {
    var t = String(title || '').toLowerCase()
    var k = String(kw || '').toLowerCase()
    if (!t || !k) return false
    if (t.indexOf(k) >= 0) return true
    // 去掉空格/符号再比一次（如「碟中谍 8」对「碟中谍8」）
    var t2 = t.replace(/[\s:：·・,，.。!！?？()（）\[\]【】\-—_]/g, '')
    var k2 = k.replace(/[\s:：·・,，.。!！?？()（）\[\]【】\-—_]/g, '')
    return k2.length > 1 && t2.indexOf(k2) >= 0
}

async function search(ext) {
    ext = asJson(ext)
    var kw = ext.text || ext.wd || ext.keyword || ext.key || ''
    kw = String(kw).trim()
    if (!kw) return JSON.stringify({ list: [] })
    var limit = num(ext.limit, 30)
    if (limit < 5 || limit > 50) limit = 30
    var lastMsg = ''
    try {
        var j = await dpJson('/v1/browse/catalog?q=' + esc(kw) + '&page=1&limit=' + limit, 2)
        var list = (j.cards || []).map(makeCard)
        if (list.length) return JSON.stringify({ list: list, page: 1, pagecount: 1 })
    } catch (e) {
        lastMsg = String(e).substring(0, 110)
    }
    // 搜索源无结果/不可用时，退回 feed + 各分类首页本地过滤
    try {
        var seen = {}
        var hit = []
        var pool = await feedPool()
        for (var i = 0; i < pool.length; i++) {
            var c = pool[i]
            var cid = String(c.id || '')
            if (!cid || seen[cid] || !kwMatch(c.title, kw)) continue
            seen[cid] = 1
            hit.push(makeCard(c))
            if (hit.length >= limit) break
        }
        if (hit.length < limit) {
            var kinds = ['movie', 'series', 'short_drama']
            for (var k = 0; k < kinds.length && hit.length < limit; k++) {
                var jl = {}
                try {
                    jl = JSON.parse(await getCards({ kind: kinds[k], page: 1 }))
                } catch (e5) {
                    continue
                }
                var arr = jl.list || []
                for (var n = 0; n < arr.length && hit.length < limit; n++) {
                    var it = arr[n]
                    if (seen[it.vod_id] || !kwMatch(it.vod_name, kw)) continue
                    seen[it.vod_id] = 1
                    hit.push(it)
                }
            }
        }
        if (hit.length) return JSON.stringify({ list: hit, page: 1, pagecount: 1, msg: '本地匹配 ' + hit.length + ' 条' })
    } catch (e2) {}
    return JSON.stringify({ list: [], page: 1, pagecount: 1, msg: lastMsg || '没有找到相关内容' })
}

/* ============================ 配置 ============================ */

function getConfig() {
    return JSON.stringify({
        ver: 1,
        title: '懂片帝',
        site: BASE,
        tabs: [
            { name: '热门电影', ext: { kind: 'movie', sort: 'trending', window: 'week' } },
            { name: '热门剧集', ext: { kind: 'series', sort: 'trending', window: 'week' } },
            { name: '短剧', ext: { kind: 'short_drama', sort: 'trending', window: 'week' } },
            { name: '动漫', ext: { kind: 'anime', sort: 'trending', window: 'week' } },
            { name: '综艺', ext: { kind: 'variety', sort: 'trending', window: 'week' } },
            { name: '纪录片', ext: { kind: 'documentary', sort: 'trending', window: 'week' } },
            { name: '今日热榜', ext: { kind: '', sort: 'trending', window: 'day' } },
        ],
    })
}
