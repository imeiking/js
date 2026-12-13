/* ==========================================================================
 * AnimoTVSlash 播放源 · XPTV type=3 扩展  (v3)
 * --------------------------------------------------------------------------
 * 站点：https://animotvslash.org   （WordPress SSR，明文 HTML）
 * 列表：/anime/（48/页，/anime/page/N/）
 *       /genres/{slug}/（48/页，/genres/{slug}/page/N/）
 * 详情：/anime/{slug}/（整季内联，全部 -episode-N 链接）
 * 播放（四类播放器，页面上出现哪个就用哪个）：
 *   A) animotvslash.ru/watch/{aid}/{ep}?lang=sub  → /api/stream/sources/{koto|miku|beep}
 *      → {url,type,qualities}；koto 长序列最稳，miku 连拉 6 个分片后会 429，作备用；
 *      页面只给镜像壳时，用同系列其它集的 anilistId 反查补源
 *   B) /plyr-player/i-{id}    → 页面内 sources[].src（videa CDN，免鉴权）
 *   C) *.p2pplay.pro/#{id}    → /api/public/resolve?file1={id}&host={host} → {url}
 *   D) player.animotv.ru/e/{pid} → /v/{pid}.json → {master, alt[]}
 * 出口：getConfig / getCards / getTracks / getPlayinfo / search（全部兜底不抛错）
 * ========================================================================== */

var SITE = 'https://animotvslash.org'
var PLAYER = 'https://player.animotv.ru'
var SPA = 'https://animotvslash.ru'
var UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
var UAS = [
    UA,
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
]
var TIMEOUT = 12000
var TIMEOUT_API = 6500
var TIMEOUT_MP4 = 5000

var lastMeta = { url: '', status: 0, bytes: 0, err: '' }
var LIST_CACHE = {}
var EPS_CACHE = {}
var PLAY_CACHE = {}
var AID_CACHE = {}

/* ============================ 基础工具 ============================ */

function asJson(v) {
    if (v == null) return null
    if (typeof v === 'object') return v
    var s = String(v).trim()
    if (!s) return null
    try {
        return JSON.parse(s)
    } catch (e) {}
    return null
}

function num(v, d) {
    var n = parseInt(String(v), 10)
    return isNaN(n) ? d : n
}

function enc(s) {
    return encodeURIComponent(String(s == null ? '' : s))
}

function cut(s, n) {
    s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim()
    return s.length > n ? s.substring(0, n) + '…' : s
}

function unEsc(s) {
    return String(s == null ? '' : s)
        .replace(/&#0?38;|&amp;/g, '&')
        .replace(/&quot;/g, '"')
        .replace(/&#0?39;|&apos;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&nbsp;/g, ' ')
        .replace(/&#8217;/g, "'")
        .replace(/&#8220;|&#8221;/g, '"')
        .replace(/&#8211;|&#8212;/g, '-')
        .replace(/&#(\d+);/g, function (a, d) {
            var n = parseInt(d, 10)
            return isNaN(n) || n < 32 || n > 65535 ? a : String.fromCharCode(n)
        })
}

function stripTags(s) {
    return unEsc(String(s == null ? '' : s).replace(/<[^>]*>/g, '')).trim()
}

function sleep(ms) {
    return new Promise(function (r) {
        setTimeout(r, ms)
    })
}

/* ============================ 网络层 ============================ */

function norm(r) {
    if (r == null) return ''
    if (typeof r === 'string') return r
    if (typeof r === 'object') {
        var keys = ['body', 'data', 'content', 'text', 'result', 'html']
        for (var i = 0; i < keys.length; i++) {
            var v = r[keys[i]]
            if (typeof v === 'string' && v) return v
        }
        for (var j = 0; j < keys.length; j++) {
            var o = r[keys[j]]
            if (o && typeof o === 'object' && typeof o.body === 'string') return o.body
        }
        try {
            return JSON.stringify(r)
        } catch (e) {}
    }
    return String(r)
}

async function tryOnce(url, h, tmo) {
    var out = { ok: false, text: '', status: 0, why: '' }
    var TO = tmo || TIMEOUT

    try {
        if (typeof $fetch !== 'undefined' && $fetch) {
            var r = null
            if (typeof $fetch.get === 'function') {
                r = await $fetch.get(url, { headers: h, timeout: TO })
            } else if (typeof $fetch === 'function') {
                r = await $fetch(url, { method: 'GET', headers: h, timeout: TO })
            }
            if (r != null) {
                if (r && typeof r.status === 'number') out.status = r.status
                else if (r && typeof r.code === 'number') out.status = r.code
                if (r && typeof r.text === 'function') {
                    try {
                        r = await r.text()
                    } catch (e1) {}
                }
                out.text = norm(r)
                out.ok = !!out.text
                if (!out.ok) out.why = '空响应'
                return out
            }
        }
    } catch (e) {
        out.why = '$fetch: ' + String(e && e.message ? e.message : e)
    }

    try {
        if (typeof fetch === 'function') {
            var ctl = null
            if (typeof AbortController === 'function') {
                ctl = new AbortController()
                setTimeout(function () {
                    try {
                        ctl.abort()
                    } catch (e) {}
                }, TO)
            }
            var r2 = await fetch(url, { method: 'GET', headers: h, signal: ctl ? ctl.signal : undefined })
            if (r2 && typeof r2.status === 'number') out.status = r2.status
            var t2 = ''
            if (r2 && typeof r2.text === 'function') {
                try {
                    t2 = await r2.text()
                } catch (e3) {}
            }
            if (!t2) t2 = norm(r2)
            out.text = t2
            out.ok = !!t2
            if (!out.ok) out.why = 'HTTP ' + out.status + ' 空响应'
            return out
        }
    } catch (e4) {
        out.why = 'fetch: ' + String(e4 && e4.message ? e4.message : e4)
    }

    if (!out.why) out.why = '无可用网络能力'
    return out
}

/* tries：最多换几个 UA（默认 3；API 用 1，避免超时被放大 3 倍） */
async function fetchAny(url, headers, tmo, tries) {
    var merged = { Accept: '*/*' }
    if (headers) {
        for (var k in headers) if (headers[k] != null) merged[k] = headers[k]
    }

    var max = tries && tries > 0 ? tries : UAS.length
    var last = { url: url, status: 0, bytes: 0, err: '' }
    for (var i = 0; i < max; i++) {
        var h = {}
        for (var kk in merged) h[kk] = merged[kk]
        if (!h['User-Agent']) h['User-Agent'] = UAS[i]

        var got = await tryOnce(url, h, tmo)
        last.status = got.status
        last.bytes = got.text ? got.text.length : 0
        last.err = got.why
        if (got.ok) {
            lastMeta = { url: url, status: got.status, bytes: last.bytes, err: '' }
            return got.text
        }
        if (got.status === 404) break
    }

    lastMeta = last
    return ''
}

function diagWhy() {
    var m = lastMeta || {}
    var host = String(m.url || '').replace(/^https?:\/\//, '')
    var bits = []
    if (m.status) bits.push('HTTP ' + m.status)
    if (m.bytes) bits.push(m.bytes + 'B')
    if (m.err) bits.push(m.err)
    return cut(host + (bits.length ? ' · ' + bits.join(' · ') : ''), 100)
}

function siteHeaders(extra) {
    var h = {
        'User-Agent': UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
        Referer: SITE + '/',
    }
    if (extra) for (var k in extra) h[k] = extra[k]
    return h
}

/* 播放头：m3u8 分片必须 Referer + Origin，Sec-Fetch-Site 再保险 */
function playHeaders() {
    return {
        'User-Agent': UA,
        Accept: '*/*',
        Referer: SPA + '/',
        Origin: SPA,
        'Sec-Fetch-Site': 'cross-site',
    }
}

async function htmlGet(path) {
    var url = path.indexOf('http') === 0 ? path : SITE + path
    var html = await fetchAny(url, siteHeaders())
    if (isBlocked(html)) {
        await sleep(600)
        var sep = url.indexOf('?') >= 0 ? '&' : '?'
        html = await fetchAny(url + sep + '_r=' + Date.now(), siteHeaders())
    }
    return html
}

function isBlocked(html) {
    if (!html) return true
    if (html.indexOf('wp-content') >= 0) return false
    if (html.length < 1500) return true
    var low = html.substring(0, 4000).toLowerCase()
    return low.indexOf('just a moment') >= 0 || low.indexOf('attention required') >= 0 || low.indexOf('cf-browser-verification') >= 0
}

/* ============================ 列表解析 ============================ */

function parseCards(html) {
    var out = []
    if (!html) return out

    var re = /<a href="https?:\/\/animotvslash\.org\/anime\/([^"\/]+)\/" itemprop="url" title="([^"]*)"[\s\S]*?<\/a>/g
    var m
    var seen = {}
    while ((m = re.exec(html))) {
        var slug = m[1]
        var title = unEsc(m[2])
        var block = m[0]
        if (!slug || !title || seen[slug]) continue
        seen[slug] = 1

        var pic = (/<img[^>]+src="([^"]+)"/.exec(block) || [])[1] || ''
        pic = unEsc(pic)
        if (pic.indexOf('//') === 0) pic = 'https:' + pic
        pic = pic.replace(/[?#].*$/, '')
        if (pic) pic += '?w=400&quality=78'

        var kind = stripTags((/<div class="typez[^"]*">([\s\S]*?)<\/div>/.exec(block) || [])[1] || '')
        var epx = stripTags((/<span class="epx">([\s\S]*?)<\/span>/.exec(block) || [])[1] || '')

        var remarks = kind || '动画'
        if (epx) remarks += ' · ' + epx

        out.push({
            vod_id: slug,
            vod_name: title,
            vod_pic: pic,
            vod_remarks: remarks,
            vod_year: '',
            vod_area: '',
            vod_content: '',
            ext: { id: slug, name: title, pic: pic, kind: kind, eps: epx },
        })
    }
    return out
}

/* 只保留本剧的 -episode-N（兼容 -episode-23-2 这类重发后缀）；同集多版本只留一个 */
function parseEps(html, slug) {
    var all = []
    var seen = {}
    var re = /href="https?:\/\/animotvslash\.org\/([a-z0-9._%-]*?-episode-(\d+)(?:-\d+)?)\/"/gi
    var m
    while ((m = re.exec(html))) {
        var id = m[1].toLowerCase()
        var no = num(m[2], 0)
        if (!id || !no || seen[id]) continue
        seen[id] = 1
        all.push({ id: id, no: no })
    }
    if (!all.length) return all

    if (slug) {
        var pre = String(slug).toLowerCase() + '-episode-'
        var own = []
        for (var i = 0; i < all.length; i++) if (all[i].id.indexOf(pre) === 0) own.push(all[i])
        if (own.length) all = own
    }

    /* 同一集号可能有「-episode-23」和「-episode-23-2」两份，取 id 更短（原始）的那份 */
    var byNo = {}
    var arr = []
    for (var j = 0; j < all.length; j++) {
        var cur = all[j]
        var old = byNo[cur.no]
        if (!old) {
            byNo[cur.no] = cur
            arr.push(cur)
        } else if (cur.id.length < old.id.length) {
            for (var k = 0; k < arr.length; k++) if (arr[k] === old) arr[k] = cur
            byNo[cur.no] = cur
        }
    }
    arr.sort(function (a, b) {
        return a.no - b.no
    })
    return arr
}

/* ============================ 播放器定位 ============================ */

/* 一行里可能出现的四类播放器；优先取 #pembed 内的 iframe，再退全页 */
function embedHtml(html) {
    if (!html) return ''
    var m = /<div[^>]*id="pembed"[^>]*>([\s\S]{0,1200}?)<\/div>/.exec(html)
    if (m && /iframe|player|watch/i.test(m[1])) return m[1]
    m = /<iframe[^>]+src="([^"]*(?:watch|plyr-player|p2pplay|jw-player|player\.animotv)[^"]*)"/i.exec(html)
    return m ? m[1] : ''
}

function pickSpa(html) {
    var s = embedHtml(html)
    if (!s) return null
    var m = /\/watch\/(\d+)\/(\d+)/.exec(s)
    return m ? { aid: m[1], ep: m[2] } : null
}

function pickPlyr(html) {
    var s = embedHtml(html)
    if (!s) return ''
    var m = /\/plyr-player\/i-([A-Za-z0-9]+)/.exec(s)
    return m ? m[1] : ''
}

function pickP2p(html) {
    var s = embedHtml(html)
    if (!s) return null
    var m = /(https?:\/\/[a-z0-9.-]*p2pplay\.pro)\/?#([A-Za-z0-9_-]+)/i.exec(s)
    return m ? { host: m[1], frag: m[2] } : null
}

function pickJw(html) {
    var s = embedHtml(html)
    if (!s) return ''
    var m = /\/jw-player\/i-([A-Za-z0-9]+)/.exec(s)
    return m ? m[1] : ''
}

function pickPlayerId(html) {
    var s = embedHtml(html)
    if (!s) return ''
    var m = /player\.animotv\.[a-z]+\/e\/([A-Za-z0-9_-]+)/.exec(s)
    if (m) return m[1]
    m = /\/v\/([A-Za-z0-9_-]{6,20})\.json/.exec(s)
    return m ? m[1] : ''
}

/* 镜像下拉里的 base64 iframe（有的集只在这里给备线） */
function mirrorEmbeds(html) {
    var out = []
    if (!html) return out
    var re = /<option value="([A-Za-z0-9+/=]{16,})"/g
    var m
    while ((m = re.exec(html))) {
        var b = m[1]
        var dec = ''
        try {
            if (typeof atob === 'function') dec = atob(b)
        } catch (e) {}
        if (!dec) {
            try {
                dec = b64decode(b)
            } catch (e2) {}
        }
        if (!dec) continue
        var s = /src="([^"]+)"/.exec(dec)
        if (s) out.push(s[1])
        if (out.length >= 8) break
    }
    return out
}

/* 极简 base64（不依赖 atob/Buffer；只在镜像解码用，失败就算了） */
function b64decode(s) {
    var chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
    var out = ''
    var i = 0
    s = String(s).replace(/[^A-Za-z0-9+/]/g, '')
    while (i + 4 <= s.length) {
        var n = 0
        for (var k = 0; k < 4; k++) n = (n << 6) | chars.indexOf(s.charAt(i + k))
        out += String.fromCharCode((n >> 16) & 255, (n >> 8) & 255, n & 255)
        i += 4
    }
    return out
}

function collectEmbeds(html) {
    var list = mirrorEmbeds(html)
    list.push(embedHtml(html))
    var res = { spa: null, plyr: '', p2p: null, jw: '', pid: '' }
    for (var i = 0; i < list.length; i++) {
        var s = list[i]
        if (!s) continue
        if (!res.spa && /\/watch\/(\d+)\/(\d+)/.test(s)) {
            var mm = /\/watch\/(\d+)\/(\d+)/.exec(s)
            res.spa = { aid: mm[1], ep: mm[2] }
        }
        if (!res.plyr && /\/plyr-player\/i-([A-Za-z0-9]+)/.test(s)) res.plyr = /\/plyr-player\/i-([A-Za-z0-9]+)/.exec(s)[1]
        if (!res.p2p && /p2pplay\.pro/i.test(s)) {
            var mp = /(https?:\/\/[a-z0-9.-]*p2pplay\.pro)\/?#([A-Za-z0-9_-]+)/i.exec(s)
            if (mp) res.p2p = { host: mp[1], frag: mp[2] }
        }
        if (!res.jw && /\/jw-player\/i-([A-Za-z0-9]+)/.test(s)) res.jw = /\/jw-player\/i-([A-Za-z0-9]+)/.exec(s)[1]
        if (!res.pid && /player\.animotv\.[a-z]+\/e\/([A-Za-z0-9_-]+)/.test(s)) res.pid = /player\.animotv\.[a-z]+\/e\/([A-Za-z0-9_-]+)/.exec(s)[1]
    }
    return res
}

function hasEmbed(html) {
    var e = collectEmbeds(html)
    return !!(e.spa || e.plyr || e.p2p || e.jw || e.pid)
}

/* ============================ 诊断卡 ============================ */

function diagCard(name, detail) {
    return {
        vod_id: 'diag_' + String(name).replace(/[^\w]/g, ''),
        vod_name: name,
        vod_pic: '',
        vod_remarks: cut(detail, 110),
        vod_content: cut(detail, 300),
        ext: { id: '', name: name, diag: 1 },
    }
}

/* ============================ 配置 ============================ */

var TABS = [
    { name: '最新上架', path: '/anime/' },
    { name: '动作', path: '/genres/action/' },
    { name: '冒险', path: '/genres/adventure/' },
    { name: '喜剧', path: '/genres/comedy/' },
    { name: '剧情', path: '/genres/drama/' },
    { name: '奇幻', path: '/genres/fantasy/' },
    { name: '恋爱', path: '/genres/romance/' },
    { name: '科幻', path: '/genres/sci-fi/' },
    { name: '悬疑', path: '/genres/mystery/' },
    { name: '超自然', path: '/genres/supernatural/' },
    { name: '日常', path: '/genres/slice-of-life/' },
    { name: '运动', path: '/genres/sports/' },
    { name: '机战', path: '/genres/mecha/' },
    { name: '异世界', path: '/genres/isekai/' },
]

function xGetconfig() {
    var tabs = []
    for (var i = 0; i < TABS.length; i++) tabs.push({ name: TABS[i].name, ext: { path: TABS[i].path, page: 1 } })
    return JSON.stringify({
        ver: 1,
        title: 'AnimoTVSlash',
        site: SITE,
        tabs: tabs,
    })
}

/* ============================ 列表 ============================ */

async function xGetcards(ext) {
    ext = asJson(ext) || {}
    var page = num(ext.page, 1)
    if (page < 1) page = 1
    var path = String(ext.path || '/anime/')
    if (path.charAt(0) !== '/') path = '/' + path
    if (path.charAt(path.length - 1) !== '/') path += '/'

    var ck = path + '|' + page
    if (LIST_CACHE[ck] && Date.now() - LIST_CACHE[ck].t < 300000) {
        return JSON.stringify({ list: LIST_CACHE[ck].list, page: page })
    }

    var url = page > 1 ? path + 'page/' + page + '/' : path
    var html = await htmlGet(url)
    var list = parseCards(html)

    if (!list.length) {
        /* 第 1 页空 → 报原因；后续页空 → 正常结束，避免无限下拉 */
        return JSON.stringify({ list: [], page: page, empty: 1, why: diagWhy() })
    }

    LIST_CACHE[ck] = { t: Date.now(), list: list }
    return JSON.stringify({ list: list, page: page })
}

/* ============================ 分集 ============================ */

async function xGettracks(ext) {
    ext = asJson(ext) || {}
    var slug = String(ext.id || '')
    if (!slug) return JSON.stringify({ list: [] })

    var hit = EPS_CACHE[slug]
    if (hit && Date.now() - hit.t < 1800000) return JSON.stringify(hit.data)

    var html = await htmlGet('/anime/' + slug + '/')
    var eps = parseEps(html, slug)

    var data
    if (eps.length) {
        var tracks = []
        for (var i = 0; i < eps.length; i++) {
            tracks.push({
                name: '第 ' + eps[i].no + ' 集',
                ext: {
                    id: eps[i].id,
                    name: (ext.name ? ext.name + ' ' : '') + 'EP' + eps[i].no,
                    pic: ext.pic || '',
                    series: slug,
                    ep: eps[i].no,
                },
            })
        }
        data = { list: [{ title: '共 ' + tracks.length + ' 集', tracks: tracks }] }
    } else if (hasEmbed(html)) {
        /* 剧场版/单集页：系列页本身就是播放页 */
        data = {
            list: [
                {
                    title: '正片',
                    tracks: [{ name: '正片', ext: { id: slug, name: ext.name || '', pic: ext.pic || '', series: slug, ep: 1 } }],
                },
            ],
        }
    } else {
        data = { list: [{ title: '提示', tracks: [{ name: '暂无可用剧集（可能尚未上线）', ext: {} }] }] }
    }

    EPS_CACHE[slug] = { t: Date.now(), data: data }
    return JSON.stringify(data)
}

/* ============================ 播放 ============================ */

function hasHls(list) {
    for (var i = 0; i < list.length; i++) {
        var it = list[i]
        if (it && it.main && (it.main.type === 'hls' || /\.m3u8(\?|$)/.test(it.main.url))) return true
    }
    return false
}

async function fetchServerLang(aid, epNum, server, lang) {
    var url = SPA + '/api/stream/sources/' + server + '?anilistId=' + enc(aid) + '&episode=' + enc(epNum) + '&lang=' + lang
    var hd = { 'User-Agent': UA, Accept: 'application/json', Referer: SPA + '/', Origin: SPA }
    var to = server === 'beep' ? TIMEOUT_MP4 : TIMEOUT_API
    var raw = await fetchAny(url, hd, to, 1)
    var j = asJson(raw)
    /* 只有「压根没拿到 JSON」才重试；站点已明确报错（cachedFailure）不再耗时间 */
    if (!j) {
        await sleep(400)
        raw = await fetchAny(url, hd, to, 1)
        j = asJson(raw)
    }
    if (!j || j.error || !j.url) return null

    var quality = ''
    var q = j.qualities || []
    if (q.length && q[0] && q[0].quality) quality = String(q[0].quality)

    var tagMap = { koto: 'HLS 高清', miku: 'HLS 备用', beep: 'MP4 直连' }
    var item = {
        tag: (tagMap[server] || 'HLS') + (quality ? ' ' + quality + 'P' : ''),
        url: String(j.url),
        type: String(j.type || (server === 'beep' ? 'mp4' : 'hls')),
        soft: j.subtitleType === 'softsub',
    }
    return item
}

/* A) 站内 SPA：miku / koto 两条 HLS 并行取（互为备份），都空才碰 beep（MP4，慢）与 dub */
async function spaSources(spa) {
    var pair = await Promise.all([
        fetchServerLang(spa.aid, spa.ep, 'miku', 'sub'),
        fetchServerLang(spa.aid, spa.ep, 'koto', 'sub'),
    ])
    var out = []
    /* koto（reanime）长序列稳定排第一；miku（anikoto）连续 6 个分片后会 429，作备用 */
    if (pair[1]) out.push(pair[1])
    if (pair[0]) out.push(pair[0])

    if (!out.length) {
        var beep = await fetchServerLang(spa.aid, spa.ep, 'beep', 'sub')
        if (beep) out.push(beep)
    }
    if (!out.length) {
        var dub = await fetchServerLang(spa.aid, spa.ep, 'miku', 'dub')
        if (dub) out.push(dub)
    }
    return out
}

/* B) Plyr 壳 → videa 直链 HLS（无需特殊头） */
async function plyrSources(id) {
    var page = await fetchAny(SITE + '/plyr-player/i-' + id, siteHeaders({ Referer: SITE + '/' }), TIMEOUT, 2)
    if (!page) return []
    var out = []
    var re = /src\s*:\s*"([^"]+\.m3u8[^"]*)"/g
    var m
    while ((m = re.exec(page))) {
        var u = String(m[1]).replace(/\\\//g, '/')
        if (u && u.indexOf('http') === 0 && !inList(out, u)) out.push({ tag: '直连 HLS', url: u, type: 'hls', soft: false })
        if (out.length >= 2) break
    }
    return out
}

/* C) p2pplay 镜像壳 → /api/public/resolve */
async function p2pSources(p2p) {
    var host = p2p.host
    var url = host + '/api/public/resolve?file1=' + enc(p2p.frag) + '&host=' + enc(host.replace(/^https?:\/\//, ''))
    var raw = await fetchAny(
        url,
        {
            'User-Agent': UA,
            Accept: 'application/json',
            Referer: host + '/',
            'X-Forwarded-Host': host.replace(/^https?:\/\//, ''),
        },
        TIMEOUT_API,
        1
    )
    var j = asJson(raw)
    if (!j || !j.url) return []
    var u = String(j.url)
    return [{ tag: '镜像 HLS', url: u, type: /\.mp4(\?|$)/.test(u) ? 'mp4' : 'hls', soft: false }]
}

/* D) jw-player 壳：页面里 CFG.src（常被 CF 拦，拿不到就跳过） */
async function jwSources(id) {
    var page = await fetchAny(SITE + '/jw-player/i-' + id, siteHeaders(), TIMEOUT_API, 1)
    if (!page) return []
    var m = /file\s*:\s*["']([^"']+\.(?:m3u8|mp4)[^"']*)["']/.exec(page)
    if (!m) m = /(https?:\/\/[^"'\s]+\.m3u8[^"'\s]*)/.exec(page)
    if (!m) return []
    var u = String(m[1]).replace(/\\\//g, '/')
    return [{ tag: '备用 HLS', url: u, type: /\.mp4(\?|$)/.test(u) ? 'mp4' : 'hls', soft: false }]
}

/* E) 老播放器 player.animotv.ru */
async function legacySources(pid) {
    var raw = await fetchAny(PLAYER + '/v/' + pid + '.json', { 'User-Agent': UA, Accept: 'application/json', Referer: PLAYER + '/' }, TIMEOUT_API, 1)
    var j = asJson(raw)
    if (!j) return []
    var out = []
    if (j.master) out.push({ tag: '备用 HLS', url: String(j.master), type: 'hls', soft: false })
    var alt = j.alt || []
    for (var i = 0; i < alt.length; i++) {
        var u = String(alt[i] || '')
        if (!u) continue
        out.push({ tag: '备用 ' + (i + 1), url: u, type: /\.m3u8/.test(u) ? 'hls' : 'mp4', soft: false })
    }
    return out
}

/* 同系列 anilistId（兜底用）：从本系列任意一集的播放页里取，缓存 1h */
async function seriesAid(slug) {
    var hit = AID_CACHE[slug]
    if (hit && Date.now() - hit.t < 3600000) return hit.aid

    var html = await htmlGet('/anime/' + slug + '/')
    var eps = parseEps(html, slug)
    var cands = []
    for (var i = eps.length - 1; i >= 0 && cands.length < 3; i--) cands.push(eps[i].id)
    if (!cands.length) cands.push(slug)

    var aid = ''
    for (var c = 0; c < cands.length; c++) {
        var pg = await htmlGet('/' + cands[c] + '/')
        var e = collectEmbeds(pg)
        if (e.spa) {
            aid = e.spa.aid
            break
        }
    }
    AID_CACHE[slug] = { t: Date.now(), aid: aid }
    return aid
}

function inList(list, url) {
    for (var i = 0; i < list.length; i++) if (list[i].url === url) return true
    return false
}

async function resolvePlay(id, series) {
    var paths = ['/' + id + '/']
    if (series && series !== id) paths.push('/anime/' + series + '/')

    var page = ''
    var emb = { spa: null, plyr: '', p2p: null, jw: '', pid: '' }
    for (var p = 0; p < paths.length; p++) {
        page = await htmlGet(paths[p])
        if (!page) continue
        emb = collectEmbeds(page)
        if (emb.spa || emb.plyr || emb.p2p || emb.jw || emb.pid) break
        /* 偶发半截页：再抓一次 */
        page = await htmlGet(paths[p] + (paths[p].indexOf('?') >= 0 ? '&' : '?') + '_t=' + Date.now())
        emb = collectEmbeds(page)
        if (emb.spa || emb.plyr || emb.p2p || emb.jw || emb.pid) break
    }

    if (!emb.spa && !emb.plyr && !emb.p2p && !emb.jw && !emb.pid) {
        throw new Error('播放页没有可用播放器 · ' + cut(id, 28) + (lastMeta.status ? ' · HTTP ' + lastMeta.status : ''))
    }

    var items = []

    /* 免鉴权直连优先：videa / p2p 镜像，播放器不带特殊头也能播 */
    if (emb.plyr) {
        var d1 = await plyrSources(emb.plyr)
        for (var a = 0; a < d1.length; a++) items.push(d1[a])
    }
    if (emb.p2p) {
        var d2 = await p2pSources(emb.p2p)
        for (var b = 0; b < d2.length; b++) items.push(d2[b])
    }
    if (!items.length && emb.jw) {
        var d3 = await jwSources(emb.jw)
        for (var c = 0; c < d3.length; c++) items.push(d3[c])
    }

    /* 站内 SPA → miku HLS */
    if (emb.spa) {
        var got = await spaSources(emb.spa)
        for (var i = 0; i < got.length; i++) items.push(got[i])
    }

    /* 老播放器（ia.* 免特殊头） */
    if (emb.pid) {
        var lg = await legacySources(emb.pid)
        for (var l = 0; l < lg.length; l++) items.push(lg[l])
    }

    /* 兜底：本集页面只给了镜像壳（p2pplay 常见已失效）时，用同系列其它集的 anilistId 取 miku */
    if (!items.length) {
        var epNo = num((/-episode-(\d+)/.exec(id) || [])[1], 0)
        if (series) {
            var aidFb = await seriesAid(series)
            if (aidFb && (!emb.spa || emb.spa.aid !== aidFb)) {
                var fb = await fetchServerLang(aidFb, epNo || 1, 'miku', 'sub')
                if (!fb) fb = await fetchServerLang(aidFb, epNo || 1, 'beep', 'sub')
                if (fb) items.push(fb)
            }
        }
    }

    if (!items.length) {
        var why = ''
        if (emb.spa) why = ' · SPA ' + emb.spa.aid + '/' + emb.spa.ep + ' 无源'
        throw new Error('该集上游暂无片源' + why)
    }

    /* HLS 优先、MP4 兜底；去重保序；统一重编号 */
    var hls = [],
        mp4 = [],
        seen = {}
    for (var n = 0; n < items.length; n++) {
        var it = items[n]
        if (!it.url || seen[it.url]) continue
        seen[it.url] = 1
        if (it.type === 'hls' || /\.m3u8(\?|$)/.test(it.url)) hls.push(it)
        else mp4.push(it)
    }
    var ordered = hls.concat(mp4).slice(0, 6)

    var urls = [],
        labels = []
    for (var o = 0; o < ordered.length; o++) {
        urls.push(ordered[o].url)
        var tag = ordered[o].tag || '高清'
        labels.push('线路' + (o + 1) + ' · ' + tag + (ordered[o].soft ? '（软字幕）' : ''))
    }

    return { urls: urls, labels: labels }
}

async function xGetplayinfo(ext) {
    ext = asJson(ext) || {}
    var id = String(ext.id || '')
    if (!id) return JSON.stringify({ urls: [], msg: '缺少剧集编号' })

    var hit = PLAY_CACHE[id]
    if (hit && Date.now() - hit.t < 600000) {
        var c = hit.data
        return JSON.stringify({ urls: c.urls, labels: c.labels, headers: playHeaders(), msg: ext.name || '' })
    }

    var r = await resolvePlay(id, String(ext.series || ''))
    PLAY_CACHE[id] = { t: Date.now(), data: r }

    return JSON.stringify({ urls: r.urls, labels: r.labels, headers: playHeaders(), msg: ext.name || '' })
}

/* ============================ 搜索 ============================ */

async function xSearch(ext) {
    ext = asJson(ext) || {}
    var text = String(ext.text || ext.wd || ext.keyword || ext.q || '').trim()
    if (!text) return JSON.stringify({ list: [] })

    var html = await htmlGet('/?s=' + enc(text))
    var list = parseCards(html)
    if (!list.length) return JSON.stringify({ list: [diagCard('[无结果]', '未找到「' + cut(text, 24) + '」')] })
    return JSON.stringify({ list: list })
}

/* ============================ 对外导出 ============================ */

function errMsg(e) {
    var m = String(e && e.message ? e.message : e)
    return cut(m || '未知错误', 90)
}

function getConfig() {
    try {
        return xGetconfig()
    } catch (e) {
        return JSON.stringify({
            ver: 1,
            title: 'AnimoTVSlash',
            site: SITE,
            tabs: [{ name: '最新上架', ext: { path: '/anime/', page: 1 } }],
        })
    }
}

async function getCards(ext) {
    var out = ''
    try {
        out = await xGetcards(ext)
    } catch (e) {
        return JSON.stringify({ list: [diagCard('[加载失败]', errMsg(e))] })
    }
    var j = asJson(out)
    if (j && j.empty) return out
    if (j && j.list && j.list.length) return out
    return JSON.stringify({ list: [diagCard('[列表为空]', (j && j.why) || diagWhy() || '站点未返回卡片')] })
}

async function getTracks(ext) {
    try {
        return await xGettracks(ext)
    } catch (e) {
        return JSON.stringify({ list: [{ title: '提示', tracks: [{ name: '[分集加载失败] ' + errMsg(e), ext: {} }] }] })
    }
}

async function getPlayinfo(ext) {
    try {
        return await xGetplayinfo(ext)
    } catch (e) {
        return JSON.stringify({ urls: [], msg: '[播放失败] ' + errMsg(e) })
    }
}

async function search(ext) {
    try {
        return await xSearch(ext)
    } catch (e) {
        return JSON.stringify({ list: [diagCard('[搜索失败]', errMsg(e) + ' · ' + diagWhy())] })
    }
}
