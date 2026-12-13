/* ==========================================================================
 * AnimoTVSlash 播放源 · XPTV type=3 扩展  (v5)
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
var TIMEOUT_SITE = 4500
var TIMEOUT_API = 6500
/* p2p 镜像壳常年失效，只给它一次短机会，别拖慢主链路 */
var TIMEOUT_P2P = 2500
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
        var keys = ['data', 'body', 'content', 'text', 'result', 'html']
        for (var i = 0; i < keys.length; i++) {
            var v = r[keys[i]]
            if (typeof v === 'string' && v) return v
            /* XPTV 的 $fetch 可能已经把 JSON 解析好，这里再序列化回字符串 */
            if (v && typeof v === 'object') {
                try {
                    return JSON.stringify(v)
                } catch (e0) {}
            }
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
                if (!out.ok) {
                    out.why = '空响应'
                    return out
                }
                /* 拿到的是 4xx/5xx 且不是可用页面时，标记失败让上层换 UA 重试 */
                if (out.status >= 400) out.ok = false
                if (!out.ok) out.why = 'HTTP ' + out.status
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
                if (typeof setTimeout === 'function') {
                    setTimeout(function () {
                        try {
                            ctl.abort()
                        } catch (e) {}
                    }, TO)
                }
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
    /* 三次尝试：首次正常，后两次带时间戳绕缓存；网络抖动/被拦时快速失败并给出原因 */
    for (var i = 0; i < 3; i++) {
        var u = url
        if (i > 0) u = url + (url.indexOf('?') >= 0 ? '&' : '?') + '_r=' + Date.now() + i
        var html = await fetchAny(u, siteHeaders(), TIMEOUT_SITE, i === 0 ? 2 : 1)
        if (!isBlocked(html)) return html
        if (i < 2) await sleep(250 + i * 400)
    }
    return ''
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
    if (!out.length) return parseCardsLoose(html)
    return out
}

/* 结构兜底：任何指向 /anime/{slug}/ 的链接 + 可选 poster/title */
function parseCardsLoose(html) {
    var out = []
    var seen = {}
    var re = /<a[^>]+href="(?:https?:\/\/animotvslash\.org)?\/anime\/([a-z0-9._%\-]+)\/"[^>]*>/gi
    var m
    while ((m = re.exec(html))) {
        var slug = m[1]
        if (!slug || slug === 'anime' || seen[slug]) continue
        seen[slug] = 1
        var tail = html.substring(m.index, m.index + 1200)
        var title = ''
        var tt = /title="([^"]*)"/.exec(m[0]) || /<h[23][^>]*>([\s\S]{0,120}?)<\/h[23]>/.exec(tail) || /alt="([^"]*)"/.exec(tail)
        title = stripTags(tt ? tt[1] : slug)
        var pic = (/<img[^>]+src="([^"]+)"/.exec(tail) || [])[1] || ''
        pic = unEsc(pic).replace(/[?#].*$/, '')
        if (pic.indexOf('//') === 0) pic = 'https:' + pic
        if (pic) pic += '?w=400&quality=78'
        out.push({
            vod_id: slug,
            vod_name: title || slug,
            vod_pic: pic,
            vod_remarks: '动画',
            vod_year: '',
            vod_area: '',
            vod_content: '',
            ext: { id: slug, name: title || slug, pic: pic, kind: '', eps: '' },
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
        name: 'AnimoTVSlash',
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
    var cached = LIST_CACHE[ck]
    if (cached && Date.now() - cached.t < 300000) {
        return JSON.stringify({ list: cached.list, page: page })
    }

    var url = page > 1 ? path + 'page/' + page + '/' : path
    var html = await htmlGet(url)
    var list = parseCards(html)

    /* 第 1 页拿不到时再走一次显式 page/1/ 与镜像 www，尽量自愈 */
    if (!list.length && page === 1) {
        var alt = await htmlGet('https://www.animotvslash.org' + path)
        list = parseCards(alt)
        if (!list.length) {
            var alt2 = await htmlGet(path + 'page/1/')
            list = parseCards(alt2)
        }
    }

    if (!list.length) {
        /* 后续页空 → 正常结束，避免无限下拉 */
        if (page > 1) return JSON.stringify({ list: [], page: page, empty: 1 })
        /* 第 1 页：有旧缓存就先给旧数据（自愈），否则出诊断卡，绝不留白屏 */
        if (cached) return JSON.stringify({ list: cached.list, page: page, stale: 1 })
        return JSON.stringify({ list: [], page: page, why: diagWhy() || '站点未返回卡片' })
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
    if (!html && hit) return JSON.stringify(hit.data)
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
        TIMEOUT_P2P,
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

/* ---- 系列标题 → AniList id（站点 anilistId 就是 AniList 媒体 id，实测 One Piece=21、JJK=113415）---- */
function pageTitle(html) {
    if (!html) return ''
    var m = /property="og:title"\s+content="([^"]+)"/.exec(html) || /<title>([^<]+)<\/title>/.exec(html)
    var t = m ? unEsc(m[1]) : ''
    t = t.replace(/\s*[|\-\u2013\u2014]\s*AnimoTVSlash.*$/i, '')
    t = t.replace(/\s*\b(Episode|EP)\s*\d+.*$/i, '')
    t = t.replace(/\s*\((Sub|Dub|TV|Movie|OVA|ONA)\)\s*$/i, '')
    return t.trim()
}

function normTitle(s) {
    return String(s || '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .replace(/^\s+|\s+$/g, '')
}

/* 通用 POST（XPTV 的 $fetch.post 签名有差异，逐一尝试；最后退回全局 fetch） */
async function postJson(url, bodyStr) {
    var h = { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': UA }
    try {
        if (typeof $fetch !== 'undefined' && $fetch && typeof $fetch.post === 'function') {
            var r = await $fetch.post(url, bodyStr, { headers: h })
            var t = norm(r)
            if (t) return t
        }
    } catch (e1) {}
    try {
        if (typeof $fetch !== 'undefined' && $fetch && typeof $fetch.post === 'function') {
            var r2 = await $fetch.post(url, JSON.parse(bodyStr), { headers: h })
            var t2 = norm(r2)
            if (t2) return t2
        }
    } catch (e2) {}
    try {
        if (typeof $fetch === 'function') {
            var r3 = await $fetch(url, { method: 'POST', headers: h, body: bodyStr })
            var t3 = norm(r3)
            if (t3) return t3
        }
    } catch (e3) {}
    try {
        if (typeof fetch === 'function') {
            var r4 = await fetch(url, { method: 'POST', headers: h, body: bodyStr })
            return await r4.text()
        }
    } catch (e4) {}
    return ''
}

async function graphqlAid(title) {
    title = String(title || '').trim()
    if (title.length < 2) return ''
    var q = 'query($s:String){Page(perPage:8){media(search:$s,type:ANIME){id title{romaji english}}}}'
    var body = JSON.stringify({ query: q, variables: { s: title } })
    var j = asJson(await postJson('https://graphql.anilist.co', body))
    var media = j && j.data && j.data.Page && j.data.Page.media

    var aid = ''
    if (media && media.length) {
        var nt = normTitle(title)
        var bestScore = 0
        var bestLen = 999
        for (var i = 0; i < media.length; i++) {
            var it = media[i] || {}
            var names = [it.title && it.title.romaji, it.title && it.title.english]
            for (var k = 0; k < names.length; k++) {
                var nn = normTitle(names[k])
                if (!nn) continue
                var sc = 0
                if (nn === nt) sc = 3
                else if (nt.length >= 6 && (nn.indexOf(nt) >= 0 || nt.indexOf(nn) >= 0)) sc = 2
                if (sc > bestScore || (sc === bestScore && sc > 0 && nn.length < bestLen)) {
                    bestScore = sc
                    bestLen = nn.length
                    aid = it.id ? String(it.id) : ''
                }
            }
        }
        if (bestScore < 2) aid = ''
    }
    return aid
}

/* Kitsu 是纯 GET：$fetch 只给 get 时也能用；mappings 里带 anilist 的媒体 id */
async function kitsuAid(title) {
    title = String(title || '').trim()
    if (title.length < 2) return ''
    var hd = { Accept: 'application/vnd.api+json', 'User-Agent': UA }
    var raw = await fetchAny(
        'https://kitsu.io/api/edge/anime?filter[text]=' + enc(title) + '&page[limit]=5',
        hd,
        TIMEOUT_API,
        1
    )
    var j = asJson(raw)
    var arr = (j && j.data) || []
    if (!arr.length) return ''

    var nt = normTitle(title)
    var best = ''
    var bestScore = 0
    var bestLen = 999
    for (var i = 0; i < arr.length; i++) {
        var at = (arr[i] && arr[i].attributes) || {}
        var names = [at.canonicalTitle, at.titles && at.titles.en, at.titles && at.titles.en_jp]
        for (var k = 0; k < names.length; k++) {
            var nn = normTitle(names[k])
            if (!nn) continue
            var sc = 0
            if (nn === nt) sc = 3
            else if (nt.length >= 6 && (nn.indexOf(nt) >= 0 || nt.indexOf(nn) >= 0)) sc = 2
            if (sc > bestScore || (sc === bestScore && sc > 0 && nn.length < bestLen)) {
                bestScore = sc
                bestLen = nn.length
                best = arr[i].id ? String(arr[i].id) : ''
            }
        }
    }
    if (bestScore < 2 || !best) return ''

    var raw2 = await fetchAny('https://kitsu.io/api/edge/anime/' + enc(best) + '/mappings', hd, TIMEOUT_API, 1)
    var j2 = asJson(raw2)
    var maps = (j2 && j2.data) || []
    for (var m = 0; m < maps.length; m++) {
        var a = (maps[m] && maps[m].attributes) || {}
        if (String(a.externalSite || '').indexOf('anilist') !== 0) continue
        var hit = String(a.externalId || '').match(/(\d+)/)
        if (hit) return hit[1]
    }
    return ''
}

/* 标题 → anilistId：GraphQL 优先（准），失败退 Kitsu（纯 GET，兼容极简 $fetch） */
async function anilistAid(title, key) {
    title = String(title || '').trim()
    if (title.length < 2) return ''
    var ck = 'al:' + (key || title)
    var hitC = AID_CACHE[ck]
    if (hitC && Date.now() - hitC.t < 3600000) return hitC.aid

    var aid = await graphqlAid(title)
    if (!aid) aid = await kitsuAid(title)

    AID_CACHE[ck] = { t: Date.now(), aid: aid }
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
    var epPage = ''
    var emb = { spa: null, plyr: '', p2p: null, jw: '', pid: '' }
    for (var p = 0; p < paths.length; p++) {
        page = await htmlGet(paths[p])
        if (p === 0 && page) epPage = page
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

    /* 取源顺序：站内 SPA（权威、最快） → videa 直连 → 老播放器 → jw 壳 → p2p 镜像 → 标题反查 aid */
    if (emb.spa) {
        var got = await spaSources(emb.spa)
        for (var i = 0; i < got.length; i++) items.push(got[i])
    }
    if (!items.length && emb.plyr) {
        var d1 = await plyrSources(emb.plyr)
        for (var a = 0; a < d1.length; a++) items.push(d1[a])
    }
    if (!items.length && emb.pid) {
        var lg = await legacySources(emb.pid)
        for (var l = 0; l < lg.length; l++) items.push(lg[l])
    }
    if (!items.length && emb.jw) {
        var d3 = await jwSources(emb.jw)
        for (var c = 0; c < d3.length; c++) items.push(d3[c])
    }

    /* 还没有源：本集页面多半只剩失效的 p2pplay 镜像壳，改用系列标题去 AniList 换 anilistId 直接取源 */
    if (!items.length) {
        var epNo = num((/-episode-(\d+)/.exec(id) || [])[1], 0)
        var aidFb = ''
        if (!emb.spa) aidFb = await anilistAid(pageTitle(epPage || page), series || id)
        if (!aidFb && series) aidFb = await seriesAid(series)
        if (aidFb && (!emb.spa || emb.spa.aid !== aidFb)) {
            var fb = await fetchServerLang(aidFb, epNo || 1, 'koto', 'sub')
            if (!fb) fb = await fetchServerLang(aidFb, epNo || 1, 'miku', 'sub')
            if (!fb) fb = await fetchServerLang(aidFb, epNo || 1, 'beep', 'sub')
            if (fb) items.push(fb)
        }
    }

    /* 最后才碰 p2p 镜像壳（常年 404 / 超时，给它一次短机会） */
    if (!items.length && emb.p2p) {
        var d2 = await p2pSources(emb.p2p)
        for (var b = 0; b < d2.length; b++) items.push(d2[b])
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

    var r
    try {
        r = await resolvePlay(id, String(ext.series || ''))
    } catch (e) {
        if (hit) {
            var old = hit.data
            return JSON.stringify({ urls: old.urls, labels: old.labels, headers: playHeaders(), msg: ext.name || '' })
        }
        throw e
    }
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

/* 硬超时：绝不让 XPTV 等到自己超时后留白屏 */
function deadline(p, ms) {
    if (typeof setTimeout !== 'function') {
        return new Promise(function (res) {
            p.then(
                function (v) {
                    res({ ok: true, value: v })
                },
                function (e) {
                    res({ err: e })
                }
            )
        })
    }
    return new Promise(function (res) {
        var done = false
        var t = setTimeout(function () {
            if (!done) {
                done = true
                res({ timeout: true })
            }
        }, ms)
        p.then(
            function (v) {
                if (!done) {
                    done = true
                    if (typeof clearTimeout === 'function') clearTimeout(t)
                    res({ ok: true, value: v })
                }
            },
            function (e) {
                if (!done) {
                    done = true
                    if (typeof clearTimeout === 'function') clearTimeout(t)
                    res({ err: e })
                }
            }
        )
    })
}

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
            name: 'AnimoTVSlash',
            title: 'AnimoTVSlash',
            site: SITE,
            tabs: [{ name: '最新上架', ext: { path: '/anime/', page: 1 } }],
        })
    }
}

async function getCards(ext) {
    var r = await deadline(xGetcards(ext), 8000)
    if (r.timeout) return JSON.stringify({ list: [diagCard('[加载超时]', '8 秒内未取到列表，请后退重进该分类')] })
    if (r.err) return JSON.stringify({ list: [diagCard('[加载失败]', errMsg(r.err))] })
    var j = asJson(r.value)
    if (j && j.empty) return r.value
    if (j && j.list && j.list.length) return r.value
    return JSON.stringify({ list: [diagCard('[列表为空]', (j && j.why) || diagWhy() || '站点未返回卡片')] })
}

async function getTracks(ext) {
    var r = await deadline(xGettracks(ext), 12000)
    if (r.timeout) return JSON.stringify({ list: [{ title: '提示', tracks: [{ name: '[分集加载超时] 请返回重进', ext: {} }] }] })
    if (r.err) return JSON.stringify({ list: [{ title: '提示', tracks: [{ name: '[分集加载失败] ' + errMsg(r.err), ext: {} }] }] })
    return r.value
}

async function getPlayinfo(ext) {
    var r = await deadline(xGetplayinfo(ext), 17000)
    if (r.timeout) return JSON.stringify({ urls: [], msg: '[解析超时] 上游响应慢，请重试' })
    if (r.err) return JSON.stringify({ urls: [], msg: '[播放失败] ' + errMsg(r.err) })
    return r.value
}

/* 兼容需要 module.exports 的宿主；纯全局函数照样可用 */
try {
    var __api = {
        getConfig: getConfig,
        getCards: getCards,
        getTracks: getTracks,
        getPlayinfo: getPlayinfo,
        search: search,
    }
    if (typeof module !== 'undefined' && module) module.exports = __api
} catch (e) {}

async function search(ext) {
    try {
        return await xSearch(ext)
    } catch (e) {
        return JSON.stringify({ list: [diagCard('[搜索失败]', errMsg(e) + ' · ' + diagWhy())] })
    }
}
