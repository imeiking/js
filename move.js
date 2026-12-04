/*
 * Movy（https://www.movy.sx）—— XPTV (type=3 自定义扩展) 点播源
 * ----------------------------------------------------------------------
 * 站点技术栈：Next.js SSR + TMDB 数据代理 + 自定义 StreamCrypto 流接口
 *
 * 数据链路（全部走 JSON 接口，不依赖页面 HTML 解析）：
 *   1) 列表/搜索  -> https://db.wecollege.net/3   （站点内置的 TMDB 代理）
 *   2) 播放源     -> https://api.wecollege.net/{city}/sources
 *      - 先取 /seed?mediaId={tmdbId} 拿到一次性 seed（ttl 30s）
 *      - sources 响应为 base64 文本，使用 seed 派生的密钥流做 XOR 解密，
 *        明文前 4 字节为魔数 "vm1"（0x6d 0x76 0x6d 0x31）
 *   3) 海报       -> https://www.movy.sx/img/w342{poster_path}/q50.webp
 *
 * 18 个播放线路（站点内部以城市命名，对应不同上游与音轨）：
 *   原声：miami boise nashville chicago vegas reno oakland seattle
 *         phoenix atlanta portland austin dallas
 *   德语：munich berlin   法语：paris   印地语：delhi   西语：cancun
 *
 * 说明：解密部分为纯 JS 实现，不使用 TextDecoder / Buffer，
 *       以兼容 XPTV 的 JSC 运行时。
 * ----------------------------------------------------------------------
 */

const SITE = 'https://www.movy.sx'
const TMDB = 'https://db.wecollege.net/3'
const STREAM = 'https://api.wecollege.net'
const UA =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

/* ============================ 播放线路 ============================ */

const PROVIDERS = [
    { city: 'miami', name: '原声·迈阿密 4K' },
    { city: 'boise', name: '原声·博伊西 4K' },
    { city: 'nashville', name: '原声·纳什维尔' },
    { city: 'chicago', name: '原声·芝加哥' },
    { city: 'vegas', name: '原声·拉斯维加斯' },
    { city: 'reno', name: '原声·里诺' },
    { city: 'oakland', name: '原声·奥克兰' },
    { city: 'seattle', name: '原声·西雅图' },
    { city: 'phoenix', name: '原声·凤凰城 1080P' },
    { city: 'atlanta', name: '原声·亚特兰大' },
    { city: 'portland', name: '原声·波特兰' },
    { city: 'austin', name: '原声·奥斯汀' },
    { city: 'dallas', name: '原声·达拉斯' },
    { city: 'berlin', name: '德语·柏林' },
    { city: 'munich', name: '德语·慕尼黑' },
    { city: 'paris', name: '法语·巴黎' },
    { city: 'delhi', name: '印地语·德里' },
    { city: 'cancun', name: '西语·坎昆' },
]

// 自动兜底顺序（仅原声线路，避免音轨错乱）
const FALLBACK = ['miami', 'phoenix', 'boise', 'berlin', 'seattle', 'chicago', 'nashville']
// 二次兜底：首轮全部落空时再扫一遍其余线路
const FALLBACK2 = ['reno', 'oakland', 'atlanta', 'portland', 'austin', 'dallas', 'vegas', 'munich']

/* ============================ 配置 ============================ */

const appConfig = {
    ver: 20261204,
    title: 'Movy 影视',
    site: SITE,
    tabs: [
        { name: '① 自检', ext: { selfcheck: 1 } },
        { name: '电影·热门', ext: { url: '/discover/movie?sort_by=popularity.desc', vt: 'movie' } },
        { name: '电影·高分', ext: { url: '/discover/movie?sort_by=vote_average.desc&vote_count.gte=300&vote_average.gte=6', vt: 'movie' } },
        { name: '电影·新片', ext: { url: '/movie/now_playing', vt: 'movie' } },
        { name: '剧集·热门', ext: { url: '/discover/tv?sort_by=popularity.desc', vt: 'tv' } },
        { name: '剧集·高分', ext: { url: '/discover/tv?sort_by=vote_average.desc&vote_count.gte=300&vote_average.gte=7', vt: 'tv' } },
        { name: '剧集·在播', ext: { url: '/tv/on_the_air', vt: 'tv' } },
        { name: '动漫', ext: { url: '/discover/tv?with_genres=16&sort_by=popularity.desc&vote_count.gte=50', vt: 'tv' } },
        { name: '华语电影', ext: { url: '/discover/movie?with_original_language=zh&sort_by=popularity.desc', vt: 'movie' } },
        { name: '日韩剧集', ext: { url: '/discover/tv?with_original_language=ko&sort_by=popularity.desc', vt: 'tv' } },
        { name: '纪录', ext: { url: '/discover/movie?with_genres=99&sort_by=popularity.desc', vt: 'movie' } },
    ],
}

/* ============================ 解密核心 ============================ */

function h32(e) {
    e = e >>> 0
    e ^= e >>> 16
    e = Math.imul(e, 0x85ebca6b) >>> 0
    e ^= e >>> 13
    e = Math.imul(e, 0xc2b2ae35) >>> 0
    e ^= e >>> 16
    return e >>> 0
}

function rotl(e, a) {
    e = e >>> 0
    a &= 31
    if (a === 0) return e >>> 0
    return ((e << a) | (e >>> (32 - a))) >>> 0
}

function makeState(seed, mediaId) {
    const S = new Array(61)
    let a = 0x811c9dc5 >>> 0
    for (let i = 0; i < seed.length; i++) {
        a = Math.imul(a ^ seed.charCodeAt(i), 0x1000193) >>> 0
    }
    let n = h32(h32(a) ^ h32((mediaId >>> 0) ^ 0x9e3779b9)) >>> 0
    // 站点实现中 r(e) 恒为真，此处直接展开其主分支
    for (let e = 0; e < 8; e++) {
        const idx = n % 61
        n = rotl((n + 0x9e3779b9) >>> 0, 7 + (7 & e))
        S[idx] = (n ^ h32(n)) >>> 0
        n = h32((n + idx) >>> 0)
    }
    return { S: S, acc: h32((0xa5a5a5a5 ^ n) >>> 0) }
}

function nextWord(st, counter) {
    const S = st.S
    let l = st.acc
    const d = l % 61
    const i = 0 - Number(d in S)
    const c = Math.imul(0x9e3779b9, counter + 1) >>> 0
    const s = (((S[d] >>> 0) ^ c)) >>> 0
    let b = (((l ^ s) >>> 0) | ((l & s & i) >>> 0)) >>> 0
    b = (rotl((b + l) >>> 0, 31 & d) ^ rotl(l, 31 & Math.imul(d, 7))) >>> 0
    l = h32((b + 0x9e3779b9) >>> 0)
    S[d] = l >>> 0
    st.acc = l
    return l >>> 0
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

function b64ToBytes(str) {
    let s = String(str || '').replace(/[\s\r\n]+/g, '')
    s = s.replace(/-/g, '+').replace(/_/g, '/')
    const out = []
    let buf = 0
    let bits = 0
    for (let i = 0; i < s.length; i++) {
        const ch = s.charAt(i)
        if (ch === '=') break
        const v = B64.indexOf(ch)
        if (v < 0) continue
        buf = ((buf << 6) | v) & 0xffffff
        bits += 6
        if (bits >= 8) {
            bits -= 8
            out.push((buf >> bits) & 0xff)
        }
    }
    return out
}

function utf8Decode(bytes) {
    let s = ''
    let i = 0
    while (i < bytes.length) {
        const b = bytes[i++]
        if (b < 0x80) {
            s += String.fromCharCode(b)
        } else if (b >= 0xc0 && b < 0xe0) {
            const b2 = bytes[i++] || 0
            s += String.fromCharCode(((b & 0x1f) << 6) | (b2 & 0x3f))
        } else if (b >= 0xe0 && b < 0xf0) {
            const b2 = bytes[i++] || 0
            const b3 = bytes[i++] || 0
            s += String.fromCharCode(((b & 0x0f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f))
        } else if (b >= 0xf0) {
            const b2 = bytes[i++] || 0
            const b3 = bytes[i++] || 0
            const b4 = bytes[i++] || 0
            let cp = ((b & 0x07) << 18) | ((b2 & 0x3f) << 12) | ((b3 & 0x3f) << 6) | (b4 & 0x3f)
            cp -= 0x10000
            s += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff))
        } else {
            s += '\ufffd'
        }
    }
    return s
}

const MAGIC = [109, 118, 109, 49] // "vm1"

function streamDecrypt(text, seed, mediaId) {
    const bytes = b64ToBytes(text)
    if (!bytes.length) throw new Error('empty payload')
    const st = makeState(String(seed), mediaId)
    let ctr = 0
    let i = 0
    while (i < bytes.length) {
        const a = nextWord(st, ctr++)
        bytes[i] ^= a & 255
        i++
        if (i < bytes.length) {
            bytes[i] ^= (a >>> 8) & 255
            i++
        }
        if (i < bytes.length) {
            bytes[i] ^= (a >>> 16) & 255
            i++
        }
        if (i < bytes.length) {
            bytes[i] ^= (a >>> 24) & 255
            i++
        }
    }
    for (let k = 0; k < 4; k++) {
        if (bytes[k] !== MAGIC[k]) {
            throw new Error('streamcrypto: bad magic')
        }
    }
    return utf8Decode(bytes.slice(4))
}

/* ============================ 工具 ============================ */

function httpGet(url, extra) {
    const headers = Object.assign(
        {
            'User-Agent': UA,
            Accept: 'application/json, text/plain, */*',
            Origin: SITE,
            Referer: SITE + '/',
        },
        extra || {}
    )
    return $fetch.get(url, { headers: headers })
}

function asJson(data) {
    if (data === null || data === undefined) return null
    if (typeof data === 'object') return data
    try {
        return argsify(data)
    } catch (e) {
        return null
    }
}

function poster(path, size) {
    if (!path) return ''
    if (path.indexOf('http') === 0) return path
    return SITE + '/img/' + (size || 'w342') + path + '/q50.webp'
}

function pad(n) {
    return n < 10 ? '0' + n : '' + n
}

function num(v, dft) {
    const n = parseInt(v, 10)
    return isFinite(n) ? n : dft || 0
}

function dedup(list) {
    const seen = {}
    const out = []
    for (let i = 0; i < list.length; i++) {
        const v = list[i]
        if (!v || seen[v]) continue
        seen[v] = 1
        out.push(v)
    }
    return out
}

/* ============================ 生命周期 ============================ */

async function getConfig() {
    return jsonify(appConfig)
}

/* ============================ 自检 ============================ */

function errCard(name, detail) {
    return {
        vod_id: 'check:' + name,
        vod_name: name,
        vod_pic: '',
        vod_remarks: String(detail || '').substring(0, 120),
        ext: { id: 0, type: 'movie' },
    }
}

async function selfCheck() {
    const cards = []

    // 1) TMDB 列表接口
    try {
        const res = await httpGet(TMDB + '/movie/popular?page=1&language=en')
        const j = asJson(res && res.data !== undefined ? res.data : res)
        const n = (j && j.results && j.results.length) || 0
        cards.push(n ? errCard('[通过] 1/4 列表接口', '取到 ' + n + ' 条数据') : errCard('[失败] 1/4 列表接口', '返回内容无法解析：' + String(res && res.data).substring(0, 60)))
    } catch (e) {
        cards.push(errCard('[失败] 1/4 列表接口', e))
    }

    // 2) 种子接口
    let seed = ''
    try {
        const res = await httpGet(STREAM + '/seed?mediaId=1137888')
        const j = asJson(res && res.data !== undefined ? res.data : res)
        seed = (j && j.seed) || ''
        cards.push(seed ? errCard('[通过] 2/4 种子接口', 'seed 长度 ' + seed.length) : errCard('[失败] 2/4 种子接口', '未返回 seed：' + String(res && res.data).substring(0, 60)))
    } catch (e) {
        cards.push(errCard('[失败] 2/4 种子接口', e))
    }

    // 3) 播放源接口 + 解密
    let firstUrl = ''
    try {
        if (!seed) throw new Error('缺少 seed，跳过')
        const ext = { id: 1137888, type: 'movie', title: 'The Man with the Bag', year: '2026', imdbId: 'tt16995302', totalSeasons: 0, city: 'miami' }
        const srcs = await tryProvider('miami', ext, seed)
        firstUrl = srcs.length ? srcs[0].url : ''
        cards.push(srcs.length ? errCard('[通过] 3/4 播放源解密', '解出 ' + srcs.length + ' 个清晰度') : errCard('[失败] 3/4 播放源解密', '该片在迈阿密线路无源'))
    } catch (e) {
        cards.push(errCard('[失败] 3/4 播放源解密', e))
    }

    // 4) 播放 CDN 可达性
    try {
        if (!firstUrl) throw new Error('无播放地址，跳过')
        const res = await httpGet(firstUrl)
        const body = String(res && res.data !== undefined ? res.data : res)
        if (body.indexOf('#EXTM3U') >= 0) {
            cards.push(errCard('[通过] 4/4 播放CDN', '清单正常，可直接播放'))
        } else {
            cards.push(errCard('[失败] 4/4 播放CDN', '返回非 HLS 清单：' + body.substring(0, 70)))
        }
    } catch (e) {
        cards.push(errCard('[失败] 4/4 播放CDN', '取流失败（多为 CDN 拒绝当前网络）：' + e))
    }

    return cards
}

async function getCards(ext) {
    ext = argsify(ext) || {}
    if (ext.selfcheck) {
        let list = []
        try {
            list = await selfCheck()
        } catch (e) {
            list = [errCard('[失败] 自检异常', e)]
        }
        return jsonify({ list: list })
    }
    const page = num(ext.page, 1) || 1
    const path = ext.url || '/discover/movie?sort_by=popularity.desc'
    const vt = ext.vt || (path.indexOf('/discover/tv') >= 0 || path.indexOf('/tv/') >= 0 ? 'tv' : 'movie')
    const sep = path.indexOf('?') >= 0 ? '&' : '?'
    const url = TMDB + path + sep + 'page=' + page + '&language=en'

    const cards = []
    try {
        const res = await httpGet(url)
        const j = asJson(res.data)
        const results = (j && (j.results || j.items)) || []
        for (let i = 0; i < results.length; i++) {
            const it = results[i]
            if (!it || !it.id) continue
            const type = it.media_type === 'movie' || it.media_type === 'tv' ? it.media_type : vt
            if (it.media_type && it.media_type !== 'movie' && it.media_type !== 'tv') continue
            const title = it.title || it.name || it.original_title || it.original_name || ''
            const date = it.release_date || it.first_air_date || ''
            const year = date ? String(date).substring(0, 4) : ''
            const score = it.vote_average ? Number(it.vote_average).toFixed(1) : ''
            const remark = [year, score ? score + '分' : ''].filter(Boolean).join(' · ')
            cards.push({
                vod_id: type + '/' + it.id,
                vod_name: title,
                vod_pic: poster(it.poster_path, 'w342'),
                vod_remarks: remark,
                ext: {
                    id: it.id,
                    type: type,
                    title: title,
                    year: year,
                },
            })
        }
    } catch (e) {
        $print('movy getCards error: ' + e)
        cards.push(errCard('[加载失败] 列表请求出错', e))
    }

    if (!cards.length) {
        cards.push(errCard('[空列表] 接口返回无数据', '该分类第 ' + page + ' 页没有内容，或接口暂时异常'))
    }

    return jsonify({ list: cards, page: page })
}

async function getTracks(ext) {
    ext = argsify(ext) || {}
    const id = num(ext.id, 0)
    const type = ext.type === 'tv' ? 'tv' : 'movie'
    const groups = []

    if (!id) return jsonify({ list: groups })

    // 取详情：补 imdbId / 年份 / 季数（部分线路需要 IMDB）
    let title = ext.title || ''
    let year = ext.year || ''
    let imdbId = ''
    let totalSeasons = 0

    try {
        const res = await httpGet(
            TMDB + '/' + type + '/' + id + '?append_to_response=external_ids&language=en'
        )
        const d = asJson(res.data) || {}
        title = title || d.title || d.name || ''
        const date = d.release_date || d.first_air_date || ''
        if (!year && date) year = String(date).substring(0, 4)
        imdbId = (d.external_ids && d.external_ids.imdb_id) || d.imdb_id || ''

        if (type === 'tv') {
            const seasons = (d.seasons || []).filter(function (s) {
                const nm = s && s.name ? String(s.name) : ''
                return nm !== 'Specials' && nm !== 'Especiales' && nm !== 'Especiais'
            })
            totalSeasons = seasons.length

            for (let i = 0; i < seasons.length && groups.length < 40; i++) {
                const se = seasons[i]
                const sn = num(se.season_number, i + 1)
                if (sn <= 0) continue
                const count = Math.min(num(se.episode_count, 0), 300)
                if (!count) continue
                const tracks = []
                for (let ep = 1; ep <= count; ep++) {
                    tracks.push({
                        name: 'S' + pad(sn) + 'E' + pad(ep),
                        pan: '',
                        ext: {
                            id: id,
                            type: type,
                            title: title,
                            year: year,
                            imdbId: imdbId,
                            totalSeasons: totalSeasons,
                            season: sn,
                            episode: ep,
                        },
                    })
                }
                groups.push({ title: se.name || '第' + sn + '季', tracks: tracks })
            }
        }
    } catch (e) {
        $print('movy getTracks detail error: ' + e)
    }

    if (type === 'movie') {
        const tracks = []
        for (let i = 0; i < PROVIDERS.length; i++) {
            const p = PROVIDERS[i]
            tracks.push({
                name: p.name,
                pan: '',
                ext: {
                    id: id,
                    type: 'movie',
                    title: title,
                    year: year,
                    imdbId: imdbId,
                    totalSeasons: 0,
                    city: p.city,
                },
            })
        }
        groups.push({ title: '播放线路', tracks: tracks })
    }

    return jsonify({ list: groups })
}

/* ====================== 播放地址（含解密） ====================== */

async function fetchSeed(tmdbId) {
    const res = await httpGet(STREAM + '/seed?mediaId=' + tmdbId)
    const j = asJson(res.data)
    if (!j || !j.seed) throw new Error('seed unavailable')
    return j.seed
}

function buildQuery(ext, seed) {
    const parts = [
        'title=' + encodeURIComponent(ext.title || ''),
        'mediaType=' + (ext.type === 'tv' ? 'tv' : 'movie'),
        'year=' + encodeURIComponent(ext.year || ''),
        'totalSeasons=' + num(ext.totalSeasons, 0),
        'tmdbId=' + num(ext.id, 0),
        'imdbId=' + encodeURIComponent(ext.imdbId || ''),
        'seed=' + encodeURIComponent(seed),
    ]
    if (ext.type === 'tv') {
        parts.push('seasonId=' + num(ext.season, 1))
        parts.push('episodeId=' + num(ext.episode, 1))
    }
    return parts.join('&')
}

function sortSources(list) {
    function rank(q) {
        const s = String(q || '').toLowerCase()
        if (s.indexOf('1080') >= 0) return 5
        if (s.indexOf('2160') >= 0 || s.indexOf('4k') >= 0) return 6
        if (s.indexOf('720') >= 0) return 4
        if (s.indexOf('480') >= 0) return 2
        return 3
    }
    return list.slice().sort(function (a, b) {
        return rank(b.quality) - rank(a.quality)
    })
}

async function tryProvider(city, ext, seed) {
    const url = STREAM + '/' + city + '/sources?' + buildQuery(ext, seed)
    const res = await httpGet(url)
    const raw = res && res.data !== undefined ? res.data : res

    let parsed = null
    // 正常情况：base64 密文；异常情况：上游直接返回明文 JSON 错误体
    if (typeof raw === 'string' && /^\s*[{[]/.test(raw)) {
        parsed = asJson(raw)
    } else {
        try {
            parsed = argsify(streamDecrypt(raw, seed, num(ext.id, 0)))
        } catch (e) {
            parsed = asJson(raw)
        }
    }

    const srcs = (parsed && parsed.sources) || []
    const out = []
    for (let i = 0; i < srcs.length; i++) {
        const s = srcs[i]
        if (s && s.url) out.push({ quality: s.quality || '', url: String(s.url) })
    }
    return out
}

// 按线路顺序收集播放地址，最多 max 条
async function collect(ext, seed, order, max) {
    const urls = []
    for (let i = 0; i < order.length && urls.length < max; i++) {
        const city = order[i]
        try {
            const srcs = await tryProvider(city, ext, seed)
            if (!srcs.length) continue
            // 用户点选的线路：返回其全部清晰度；兜底线路：只取一条
            const picked = ext.city === city ? sortSources(srcs) : sortSources(srcs).slice(0, 1)
            for (let k = 0; k < picked.length && urls.length < max; k++) {
                urls.push(picked[k].url)
            }
            if (ext.city === city) break
        } catch (e) {
            $print('movy playinfo ' + city + ' failed: ' + e)
        }
    }
    return urls
}

async function getPlayinfo(ext) {
    ext = argsify(ext) || {}
    let urls = []

    try {
        const tmdbId = num(ext.id, 0)
        if (!tmdbId) return jsonify({ urls: [] })

        let seed = ''
        try {
            seed = await fetchSeed(tmdbId)
        } catch (e) {
            $print('movy seed retry: ' + e)
            seed = await fetchSeed(tmdbId)
        }

        // 第一轮：指定线路优先 + 主兜底线路
        const order = []
        if (ext.city) order.push(ext.city)
        for (let i = 0; i < FALLBACK.length; i++) {
            if (order.indexOf(FALLBACK[i]) < 0) order.push(FALLBACK[i])
        }
        urls = await collect(ext, seed, order, 4)

        // 第二轮：首轮落空时，用新 seed 扫描其余线路（规避上游瞬时限流）
        if (!urls.length) {
            try {
                seed = await fetchSeed(tmdbId)
            } catch (e) {
                $print('movy seed pass2 error: ' + e)
            }
            const order2 = []
            if (ext.city) order2.push(ext.city)
            for (let i = 0; i < FALLBACK2.length; i++) {
                if (order2.indexOf(FALLBACK2[i]) < 0) order2.push(FALLBACK2[i])
            }
            urls = await collect(ext, seed, order2, 4)
        }
    } catch (e) {
        $print('movy getPlayinfo error: ' + e)
    }

    return jsonify({
        urls: dedup(urls),
        headers: { 'User-Agent': UA },
    })
}

/* ============================ 搜索 ============================ */

async function search(ext) {
    ext = argsify(ext) || {}
    const text = ext.text || ext.wd || ''
    const page = num(ext.page, 1) || 1
    const cards = []

    if (!text) return jsonify({ list: cards })

    try {
        const url =
            TMDB +
            '/search/multi?query=' +
            encodeURIComponent(text) +
            '&page=' +
            page +
            '&language=en&include_adult=false'
        const res = await httpGet(url)
        const j = asJson(res.data)
        const results = (j && j.results) || []
        for (let i = 0; i < results.length; i++) {
            const it = results[i]
            if (!it || !it.id) continue
            const type = it.media_type
            if (type !== 'movie' && type !== 'tv') continue
            const title = it.title || it.name || ''
            const date = it.release_date || it.first_air_date || ''
            const year = date ? String(date).substring(0, 4) : ''
            const score = it.vote_average ? Number(it.vote_average).toFixed(1) : ''
            cards.push({
                vod_id: type + '/' + it.id,
                vod_name: title,
                vod_pic: poster(it.poster_path, 'w342'),
                vod_remarks: [year, score ? score + '分' : ''].filter(Boolean).join(' · '),
                ext: { id: it.id, type: type, title: title, year: year },
            })
        }
    } catch (e) {
        $print('movy search error: ' + e)
    }

    return jsonify({ list: cards, page: page })
}
