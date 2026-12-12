/* ==========================================================================
 * Take2TV 播放源 · XPTV type=3 扩展
 * --------------------------------------------------------------------------
 * 站点：https://take2tv.org
 * 数据：站内 HTML 列表页 + /api/suggest 搜索 + /api/go 取 TMDB 编号
 * 播放：VixSrc（明文 HLS，master playlist 需 Referer: https://vixsrc.to/）
 *       playlist 参数不能自己拼：直接沿用播放页 window.streams 里的原始地址再追加 token/expires
 *        （电影要 b=1，剧集带 b=1 会 403，故按线上原始地址走）
 * 依赖：仅 JSON.parse/stringify 与 $fetch（带全局 fetch 兜底）
 * 导出：getConfig / getCards / getTracks / getPlayinfo / search（全部兜底，绝不抛错）
 * 版本：v7 · 2026-12-12
 * ========================================================================== */

var SITE = 'https://take2tv.org'
var VIX = 'https://vixsrc.to'
var UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
var PAGE_SIZE = 24
var TIMEOUT = 12000
var UAS = [
    UA,
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
]
var lastMeta = { url: '', status: 0, bytes: 0, err: '' }

/* 进程内缓存，避免重复请求（XPTV 反复调度 getTracks/getPlayinfo 时省事） */
var LIST_CACHE = {}
var INFO_CACHE = {}
var META_CACHE = {}
var LAST_ERR = ''

/* ============================ 基础工具 ============================ */

function asJson(v) {
    if (v == null) return null
    if (typeof v === 'object') return v
    var s = String(v).trim()
    if (!s) return null
    try {
        return JSON.parse(s)
    } catch (e) {}
    try {
        return JSON.parse('{' + s + '}')
    } catch (e2) {}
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

function qs(o) {
    var a = []
    for (var k in o) {
        var v = o[k]
        if (v === '' || v == null) continue
        a.push(enc(k) + '=' + enc(v))
    }
    return a.length ? '?' + a.join('&') : ''
}

function sleep(ms) {
    return new Promise(function (r) {
        setTimeout(r, ms)
    })
}

/* HTML 实体 */
function unEsc(s) {
    s = String(s == null ? '' : s)
    if (s.indexOf('&') < 0) return s
    return s
        .replace(/&#(\d+);/g, function (_m, d) {
            return String.fromCharCode(parseInt(d, 10))
        })
        .replace(/&#x([0-9a-fA-F]+);/g, function (_m, d) {
            return String.fromCharCode(parseInt(d, 16))
        })
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&apos;/g, "'")
        .replace(/&nbsp;/g, ' ')
}

function stripTags(s) {
    return unEsc(String(s == null ? '' : s).replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim()
}

/* ============================ 网络层 ============================ */

function norm(r) {
    if (r == null) return ''
    if (typeof r === 'string') return r
    if (typeof r === 'number' || typeof r === 'boolean') return String(r)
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

async function tryOnce(url, h) {
    var out = { ok: false, text: '', status: 0, why: '' }

    try {
        if (typeof $fetch !== 'undefined' && $fetch) {
            var r = null
            if (typeof $fetch.get === 'function') {
                r = await $fetch.get(url, { headers: h, timeout: TIMEOUT })
            } else if (typeof $fetch === 'function') {
                r = await $fetch(url, { method: 'GET', headers: h, timeout: TIMEOUT })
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
                }, TIMEOUT)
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

/* 统一请求：依次换 UA 重试，全部失败才返回空串，并把诊断信息留在 lastMeta */
async function fetchAny(url, headers) {
    var merged = { Accept: '*/*' }
    if (headers) {
        for (var k in headers) if (headers[k] != null) merged[k] = headers[k]
    }

    var last = { url: url, status: 0, bytes: 0, err: '' }
    for (var i = 0; i < UAS.length; i++) {
        var h = {}
        for (var kk in merged) h[kk] = merged[kk]
        if (!h['User-Agent']) h['User-Agent'] = UAS[i]
        if (i > 0) h['Cache-Control'] = 'no-cache'

        var got = await tryOnce(url, h)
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

/* 站点 HTML（带 hv 反爬 cookie；被拦时重试一次） */
async function htmlGet(path) {
    var url = path.indexOf('http') === 0 ? path : SITE + path
    var headers = {
        'User-Agent': UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
        Referer: SITE + '/',
        Cookie: 'hv=1; hv2=1',
    }
    var html = await fetchAny(url, headers)
    for (var i = 0; i < 2; i++) {
        if (!isBlocked(html) && html.length > 800) break
        await sleep(800 + i * 900)
        var sep = url.indexOf('?') >= 0 ? '&' : '?'
        html = await fetchAny(url + sep + '_r=' + Date.now(), headers)
    }
    return html
}

function isBlocked(html) {
    if (!html) return true
    /* 只要出现卡片容器就一定是正常页（站点会把反爬脚本内联进正常页，不能只看关键字） */
    if (html.indexOf('bf-card') >= 0) return false
    if (html.length < 800) return true
    return (
        html.indexOf('Quick check') >= 0 ||
        html.indexOf('Just a moment') >= 0 ||
        html.indexOf('__hvchk') >= 0 ||
        /^Forbidden/i.test(html.trim())
    )
}

/* ============================ 列表解析 ============================ */

function splitTitle(t) {
    t = String(t || '').trim()
    var ms = /^(.*?)\s*[-–—:·.]*\s*Season\s+(\d+)\s*$/i.exec(t)
    if (ms) return { name: ms[1].trim(), season: num(ms[2], 0) }
    var my = /^(.*?)\s*\((\d{4})\)\s*$/.exec(t)
    if (my) return { name: my[1].trim(), year: my[2] }
    return { name: t, season: 0 }
}

function parseCards(html) {
    var out = []
    if (!html) return out
    var re = /<a class="bf-card"([^>]*)>([\s\S]*?)<\/a>/g
    var m
    while ((m = re.exec(html))) {
        var attrs = m[1] || ''
        var body = m[2] || ''
        var href = (/href="([^"]+)"/.exec(attrs) || [])[1] || ''
        if (href.indexOf('/watch/') !== 0) continue

        var rawTitle = unEsc((/title="([^"]*)"/.exec(attrs) || [])[1] || '')
        if (!rawTitle) {
            var nm = /class="bf-card__name"[^>]*>([\s\S]*?)<\/span>/.exec(body)
            rawTitle = nm ? stripTags(nm[1]) : ''
        }
        if (!rawTitle) continue

        var pic = (/<img[^>]+src="([^"]+)"/.exec(body) || [])[1] || ''
        if (pic.indexOf('//') === 0) pic = 'https:' + pic
        if (pic.indexOf('http') !== 0 && pic) pic = SITE + (pic.charAt(0) === '/' ? '' : '/') + pic

        var genre = stripTags((/class="bf-card__genre"[^>]*>([\s\S]*?)<\/span>/.exec(body) || [])[1] || '')
        var epsM = /class="bf-card__eps">\s*Eps\s*<i>(\d+)<\/i>/.exec(body)
        var eps = epsM ? num(epsM[1], 0) : 0
        var lang = (/data-lang="([^"]*)"/.exec(attrs) || [])[1] || ''
        var qual = stripTags((/class="bf-card__qual"[^>]*>([\s\S]*?)<\/span>/.exec(body) || [])[1] || '')

        var st = splitTitle(rawTitle)
        st.name = String(st.name || '').replace(/[.．]{2,}\s*$/, '').trim()
        var type = href.indexOf('/watch/tv-') === 0 ? 'tv' : 'movie'
        var id = href.replace('/watch/', '')

        var remarks = []
        if (type === 'tv') {
            remarks.push('剧集')
            if (st.season) remarks.push('S' + st.season)
            if (eps) remarks.push(eps + ' 集')
        } else {
            remarks.push('电影')
            if (st.year) remarks.push(st.year)
        }
        if (qual) remarks.push(qual)
        if (lang) remarks.push(lang.toUpperCase())

        out.push({
            vod_id: id,
            vod_name: st.name || rawTitle,
            vod_pic: pic,
            vod_remarks: remarks.join(' · '),
            vod_year: String(st.year || ''),
            vod_area: lang ? lang.toUpperCase() : '',
            vod_content: genre ? '题材：' + genre : '',
            ext: {
                id: id,
                name: st.name || rawTitle,
                type: type,
                pic: pic,
                season: st.season || 0,
                eps: eps || 0,
                year: st.year || '',
                genre: genre,
                qual: qual,
            },
        })
    }
    return out
}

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
    { name: '热门 Trending', path: '/trending' },
    { name: '最新上架', path: '/new-releases' },
    { name: '最新剧集', path: '/new-episodes' },
    { name: 'IMDb Top', path: '/top-imdb' },
    { name: '电影', path: '/movie' },
    { name: '剧集', path: '/tv' },
    { name: '动作', path: '/genre/action' },
    { name: '喜剧', path: '/genre/comedy' },
    { name: '剧情', path: '/genre/drama' },
    { name: '科幻', path: '/genre/science-fiction' },
    { name: '惊悚', path: '/genre/thriller' },
    { name: '恐怖', path: '/genre/horror' },
    { name: '动画', path: '/genre/animation' },
    { name: '犯罪', path: '/genre/crime' },
]

function xGetconfig() {
    var tabs = []
    for (var i = 0; i < TABS.length; i++) tabs.push({ name: TABS[i].name, ext: { path: TABS[i].path, page: 1 } })
    return JSON.stringify({
        ver: 1,
        title: 'Take2TV',
        site: SITE,
        tabs: tabs,
    })
}

/* ============================ 列表 ============================ */

async function xGetcards(ext) {
    ext = asJson(ext) || {}
    var page = num(ext.page, 1) || 1
    if (page < 1) page = 1
    var path = String(ext.path || '/trending')
    if (path.charAt(0) !== '/') path = '/' + path

    var ck = path + '|' + page
    if (LIST_CACHE[ck] && Date.now() - LIST_CACHE[ck].t < 300000) {
        return JSON.stringify({ list: LIST_CACHE[ck].list })
    }

    var url = path + qs({ page: page > 1 ? page : '' })
    var html = ''
    try {
        html = await htmlGet(url)
    } catch (e) {
        html = ''
    }

    var list = parseCards(html)
    if (list.length) {
        LIST_CACHE[ck] = { t: Date.now(), list: list }
        return JSON.stringify({ list: list })
    }

    if (isBlocked(html)) {
        try {
            await sleep(900)
            var html2 = await htmlGet(path + qs({ page: page > 1 ? page : '', _t: Date.now() }))
            var list2 = parseCards(html2)
            if (list2.length) return JSON.stringify({ list: list2 })
        } catch (e2) {}
        return JSON.stringify({ list: [diagCard('[加载失败]', '站点返回人机校验页，请稍后重试或换一页')] })
    }

    if (page > 1) return JSON.stringify({ list: [diagCard('[已到末页]', '第 ' + page + ' 页没有更多内容')] })
    return JSON.stringify({ list: [diagCard('[空分类]', '该分类暂时没有内容')] })
}

/* ============================ 详情：TMDB 编号 ============================ */

/* /api/go 有频率限制（返回 {"error":"slow down"}），失败后退避重试 */
async function goResolve(slug, type) {
    var url = SITE + '/api/go' + qs({ t: type, slug: slug, x: 0, st: 0 })
    var html = ''
    for (var i = 0; i < 4; i++) {
        html = await fetchAny(url, {
            'User-Agent': UA,
            Accept: 'text/html,*/*',
            Referer: SITE + '/watch/' + slug,
        })
        if (/\/embed\/(movie|tv)\/\d+/.test(html)) return html
        if (html.indexOf('slow down') >= 0 || !html) {
            await sleep(1200 + i * 900)
            continue
        }
        return html
    }
    return html
}

async function resolveInfo(ext) {
    var slug = String(ext.id || '')
    if (!slug) throw new Error('缺少条目 ID')
    if (INFO_CACHE[slug]) return INFO_CACHE[slug]

    var type = String(ext.type || '')
    if (!type) type = slug.indexOf('tv-') === 0 ? 'tv' : 'movie'

    var html = await goResolve(slug, type)
    var m = /\/embed\/(movie|tv)\/(\d+)(?:\/(\d+)\/)?/.exec(html)
    if (!m) {
        /* 备用通道：详情页 SSR 里的 cm-root 直接带编号 */
        var alt = await watchFallback(slug)
        if (alt) {
            INFO_CACHE[slug] = alt
            return alt
        }
        LAST_ERR = html.indexOf('slow down') >= 0 ? '站点接口限流' : '未取到片源编号'
        throw new Error(LAST_ERR)
    }
    var info = {
        type: m[1],
        tmdb: m[2],
        season: m[3] ? num(m[3], 1) : 0,
    }
    INFO_CACHE[slug] = info
    return info
}

async function watchFallback(slug) {
    try {
        var html = await htmlGet('/watch/' + slug)
        if (!html || isBlocked(html)) return null
        var m = /id="cm-root"[^>]*data-t="(movie|tv)"[^>]*data-id="(\d+)"/.exec(html)
        if (!m) m = /data-t="(movie|tv)"[^>]*data-id="(\d+)"/.exec(html)
        if (!m) return null
        var s = /data-s="(\d*)"/.exec(html)
        return { type: m[1], tmdb: m[2], season: s && s[1] ? num(s[1], 1) : 0 }
    } catch (e) {
        return null
    }
}

/* vidsrc 明文元数据：含整季集数与剧照 */
async function vidsrcMeta(type, tmdb) {
    var key = type + ':' + tmdb
    if (META_CACHE[key]) return META_CACHE[key]
    var t = await fetchAny('https://data.vidsrc.sh/api.php' + qs({ type: type, tmdb: tmdb }), {
        'User-Agent': UA,
        Accept: 'application/json',
        Origin: SITE,
        Referer: SITE + '/',
    })
    var j = asJson(t)
    var d = j && j.data ? j.data : null
    if (d) META_CACHE[key] = d
    return d
}

/* ============================ 分集 ============================ */

async function xGettracks(ext) {
    ext = asJson(ext) || {}
    var slug = String(ext.id || '')
    if (!slug) return JSON.stringify({ list: [] })

    try {
        var info = await resolveInfo(ext)

        if (info.type === 'movie') {
            return JSON.stringify({
                list: [
                    {
                        title: '正片',
                        tracks: [
                            {
                                name: '正片',
                                ext: {
                                    id: slug,
                                    type: 'movie',
                                    tmdb: info.tmdb,
                                    season: 0,
                                    episode: 0,
                                    name: ext.name || '',
                                    pic: ext.pic || '',
                                },
                            },
                        ],
                    },
                ],
            })
        }

        /* 站点 /api/go 的 URL 恒为 S1E1，真实季号以卡片标题里的 Season N 为准 */
        var season = num(ext.season, 0) || info.season || 1
        var meta = null
        try {
            meta = await vidsrcMeta('tv', info.tmdb)
        } catch (e) {}

        var epList = []
        if (meta && meta.eps) {
            var keys = []
            for (var k in meta.eps) keys.push(k)
            keys.sort(function (a, b) {
                return num(a, 0) - num(b, 0)
            })
            var want = String(season)
            var chosen = null
            for (var i = 0; i < keys.length; i++) if (keys[i] === want) chosen = keys[i]
            if (!chosen && keys.length) chosen = keys[0]
            if (chosen && meta.eps[chosen]) epList = meta.eps[chosen]
        }

        if (!epList.length && ext.eps) {
            for (var n = 1; n <= num(ext.eps, 0); n++) epList.push(String(n))
        }
        if (!epList.length) epList = ['1']

        var tracks = []
        for (var e = 0; e < epList.length; e++) {
            var eno = num(epList[e], e + 1)
            tracks.push({
                name: '第 ' + eno + ' 集',
                ext: {
                    id: slug,
                    type: 'tv',
                    tmdb: info.tmdb,
                    season: season,
                    episode: eno,
                    name: (ext.name ? ext.name + ' ' : '') + 'S' + season + 'E' + eno,
                    pic: ext.pic || '',
                },
            })
        }

        return JSON.stringify({
            list: [{ title: '第 ' + season + ' 季（共 ' + tracks.length + ' 集）', tracks: tracks }],
        })
    } catch (e) {
        var msg = String(e && e.message ? e.message : e)
        var tip = msg.indexOf('限流') >= 0 ? '[站点限流，请稍后重试]' : '[分集加载失败] ' + cut(msg, 40)
        return JSON.stringify({ list: [{ title: '提示', tracks: [{ name: tip, ext: {} }] }] })
    }
}

/* ============================ 播放 ============================ */

function isCF(html) {
    return !!html && (html.indexOf('Just a moment') >= 0 || html.indexOf('cf-browser-verification') >= 0 || html.indexOf('cf_chl') >= 0)
}

function parseStreams(html) {
    var m = /window\.streams\s*=\s*(\[[\s\S]*?\]);/.exec(html || '')
    if (!m) return []
    var arr = null
    try {
        arr = JSON.parse(m[1])
    } catch (e) {}
    var out = []
    if (arr && arr.length) {
        for (var i = 0; i < arr.length; i++) {
            var u = arr[i] && arr[i].url ? String(arr[i].url) : ''
            if (u.indexOf('http') !== 0) continue
            if (u.indexOf('/playlist/') < 0) continue
            out.push(u)
        }
    }
    return out
}

function withTok(u, tok, exp) {
    var sep = u.indexOf('?') >= 0 ? '&' : '?'
    return u + sep + 'token=' + tok + '&expires=' + exp
}

function pickToken(html) {
    var t = /'token'\s*:\s*'([^']+)'/.exec(html) || /"token"\s*:\s*"([^"]+)"/.exec(html)
    var x = /'expires'\s*:\s*'?(\d+)'?/.exec(html) || /"expires"\s*:\s*"?(\d+)"?/.exec(html)
    var v = /playlist\/(\d+)/.exec(html) || /\/embed\/(\d+)\?/.exec(html)
    return {
        token: t ? t[1] : '',
        expires: x ? x[1] : '',
        vid: v ? v[1] : '',
    }
}

async function vixsrcResolve(ext) {
    var type = ext.type === 'tv' ? 'tv' : 'movie'
    var tmdb = String(ext.tmdb || '')
    if (!tmdb) throw new Error('缺少片源编号')
    var season = num(ext.season, 1) || 1
    var episode = num(ext.episode, 1) || 1

    var langs = ['en', 'it']
    var lastErr = ''

    for (var i = 0; i < langs.length; i++) {
        var api =
            type === 'tv'
                ? VIX + '/api/tv/' + tmdb + '/' + season + '/' + episode + '?lang=' + langs[i]
                : VIX + '/api/movie/' + tmdb + '?lang=' + langs[i]

        var raw = await fetchAny(api, { 'User-Agent': UA, Accept: 'application/json', Referer: VIX + '/' })
        var j = asJson(raw)
        if (!j || !j.src) {
            if (!raw) lastErr = '播放接口无响应'
            else if (isCF(raw)) lastErr = '片源站被 Cloudflare 拦截（请用非大陆网络）'
            else lastErr = '片源库无此片（该线路未收录）'
            continue
        }

        var src = String(j.src)
        if (src.indexOf('//') === 0) src = 'https:' + src
        if (src.indexOf('http') !== 0) src = VIX + src

        var page = await fetchAny(src, {
            'User-Agent': UA,
            Accept: 'text/html,*/*',
            Referer: VIX + '/',
        })
        var p = pickToken(page)
        if (!p.token || !p.vid) {
            lastErr = isCF(page) ? '片源站被 Cloudflare 拦截（请用非大陆网络）' : '播放页解析失败'
            continue
        }

        /* 直接沿用播放页里 window.streams 的原始地址再拼 token：
           不同片对参数要求不同（电影要 b=1，剧集带 b=1 反而 403），不能自己拼 */
        var urls = []
        var streams = parseStreams(page)
        for (var si = 0; si < streams.length; si++) {
            var u1 = withTok(streams[si], p.token, p.expires)
            if (urls.indexOf(u1) < 0) urls.push(u1)
        }
        var base = VIX + '/playlist/' + p.vid
        var q = 'token=' + p.token + '&expires=' + p.expires
        var extra = [base + '?cf=1&' + q, base + '?b=1&cf=1&' + q, base + '?cf=0&' + q]
        for (var ei = 0; ei < extra.length; ei++) {
            if (urls.indexOf(extra[ei]) < 0) urls.push(extra[ei])
        }
        urls = urls.slice(0, 4)

        return {
            urls: urls,
            headers: { 'User-Agent': UA, Referer: VIX + '/' },
            lang: langs[i],
        }
    }

    throw new Error(lastErr || '取不到播放地址')
}

async function xGetplayinfo(ext) {
    ext = asJson(ext) || {}
    var slug = String(ext.id || '')
    var name = String(ext.name || '')

    try {
        if (!ext.tmdb && slug) {
            var info = await resolveInfo(ext)
            ext.tmdb = info.tmdb
            ext.type = info.type
            if (info.type === 'tv') {
                if (!ext.season) ext.season = info.season || 1
                if (!ext.episode) ext.episode = 1
            }
        }

        var r = await vixsrcResolve(ext)
        return JSON.stringify({
            urls: r.urls,
            headers: r.headers,
            labels: (function (n) {
                var a = []
                for (var i = 0; i < n; i++) a.push('线路' + (i + 1) + (i === 0 ? ' · 主用' : ' · 备用'))
                return a
            })((r.urls || []).length),
            msg: (name ? name + ' ｜ ' : '') + 'Take2TV · VixSrc(' + r.lang + ')',
        })
    } catch (e) {
        var msg = String(e && e.message ? e.message : e)
        var tip =
            msg.indexOf('404') >= 0 || msg.indexOf('无此片') >= 0
                ? '该片暂无可用线路（其他线路需浏览器验证）'
                : '播放失败：' + cut(msg, 60)
        return JSON.stringify({ urls: [], msg: tip })
    }
}

/* ============================ 搜索 ============================ */

function cardsFromSuggest(arr) {
    var out = []
    for (var i = 0; i < arr.length; i++) {
        var it = arr[i] || {}
        var url = String(it.url || '')
        if (url.indexOf('/watch/') !== 0) continue
        var id = url.replace('/watch/', '')
        var type = String(it.type || (id.indexOf('tv-') === 0 ? 'tv' : 'movie'))
        var poster = String(it.poster || it.poster_path || '')
        if (poster.indexOf('//') === 0) poster = 'https:' + poster
        if (poster.indexOf('/') === 0) poster = 'https://image.tmdb.org/t/p/w342' + poster
        poster = poster.replace('/w92/', '/w342/')

        out.push({
            vod_id: id,
            vod_name: String(it.title || ''),
            vod_pic: poster,
            vod_remarks: (type === 'tv' ? '剧集' : '电影') + (it.year ? ' · ' + it.year : ''),
            vod_year: String(it.year || ''),
            vod_area: '',
            vod_content: '',
            ext: {
                id: id,
                name: String(it.title || ''),
                type: type,
                pic: poster,
                season: 0,
                eps: 0,
                year: String(it.year || ''),
            },
        })
    }
    return out
}

async function xSearch(ext) {
    ext = asJson(ext) || {}
    var text = String(ext.text || ext.wd || ext.keyword || ext.q || '').trim()
    if (!text) return JSON.stringify({ list: [] })

    var raw = await fetchAny(SITE + '/api/suggest' + qs({ q: text }), {
        'User-Agent': UA,
        Accept: 'application/json',
        Referer: SITE + '/',
        Cookie: 'hv=1; hv2=1',
    })
    var arr = asJson(raw)
    if (arr && arr.length) {
        var list = cardsFromSuggest(arr)
        if (list.length) return JSON.stringify({ list: list })
    }

    /* 兜底：站点搜索页 */
    try {
        var html = await htmlGet('/browser' + qs({ keyword: text }))
        var list2 = parseCards(html)
        if (list2.length) return JSON.stringify({ list: list2 })
    } catch (e) {}

    return JSON.stringify({ list: [diagCard('[无结果]', '未找到「' + cut(text, 24) + '」')] })
}
/* ============================ 对外导出（全兜底，绝不抛错） ============================ */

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
            title: 'Take2TV',
            site: SITE,
            tabs: [{ name: '热门 Trending', ext: { path: '/trending', page: 1 } }],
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
    if (j && j.list && j.list.length) return out
    return JSON.stringify({ list: [diagCard('[列表为空]', diagWhy() || '站点未返回卡片')] })
}

async function getTracks(ext) {
    try {
        return await xGettracks(ext)
    } catch (e) {
        return JSON.stringify({
            list: [{ title: '提示', tracks: [{ name: '[分集加载失败] ' + errMsg(e), ext: {} }] }],
        })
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
