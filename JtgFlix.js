/*
 * JtgFlix（https://jtgflix.xyz）—— XPTV type=3 自定义扩展
 * -----------------------------------
 * 元数据：TMDB 开放接口（站点前端本身也直连 TMDB，key 取自站点配置）
 *         主用 api.tmdb.org，失败自动切 api.themoviedb.org
 * 取流  ：站点「Server 1 (Cinezo)」后端 punkflix
 *         GET https://punkflix.net/movie/{id}.json
 *         GET https://punkflix.net/tv/{id}/{season}/{episode}.json
 *         必须带 Referer/Origin = https://player.cinezo.live，否则 403
 *         返回 stream.hls（签名 m3u8，4 小时有效）+ subtitles
 * -----------------------------------
 * 兼容性：只用 JSON.parse / JSON.stringify 与 $fetch，
 *         不依赖 jsonify / argsify / $print / Buffer / TextDecoder
 */

var TMDB_HOSTS = ['https://api.tmdb.org', 'https://api.themoviedb.org']
var TMDB_KEY = 'c0b79a81a6aa67a832364e4a44df5319'
var IMG = 'https://image.tmdb.org/t/p/w342'
var PUNK = 'https://punkflix.net'
var PLAYER = 'https://player.cinezo.live'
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

/* ============================ 配置 ============================ */

function getConfig() {
    return JSON.stringify({
        ver: 1,
        title: 'JtgFlix',
        site: 'https://jtgflix.xyz',
        tabs: [
            { name: '① 自检', ext: { check: 1 } },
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

/* ============================ 自检 ============================ */

async function selfCheck() {
    var cards = []

    // 1) TMDB 列表
    try {
        var r1 = await tmdb('/movie/popular?page=1')
        var n1 = (r1 && r1.results && r1.results.length) || 0
        cards.push(
            n1
                ? diagCard('[通过] 1/5 TMDB 列表', n1 + ' 条 ｜ ' + tmdbHost.replace('https://', ''))
                : diagCard('[失败] 1/5 TMDB 列表', '返回无 results')
        )
    } catch (e) {
        cards.push(diagCard('[失败] 1/5 TMDB 列表', e))
    }

    // 2) TMDB 剧集详情（取季数）
    try {
        var r2 = await tmdb('/tv/1399')
        var s2 = (r2 && r2.seasons && r2.seasons.length) || 0
        cards.push(
            s2 ? diagCard('[通过] 2/5 TMDB 详情', '季数 ' + s2) : diagCard('[失败] 2/5 TMDB 详情', '无 seasons')
        )
    } catch (e) {
        cards.push(diagCard('[失败] 2/5 TMDB 详情', e))
    }

    // 3) punkflix 电影源
    var hls = ''
    try {
        var m3 = await punk(550, 'movie', 1, 1)
        hls = (m3.json.stream && m3.json.stream.hls) || ''
        cards.push(
            hls
                ? diagCard('[通过] 3/5 电影取源', (m3.json.title || '') + ' ｜ ' + ((m3.json.quality || {}).resolution || ''))
                : diagCard('[失败] 3/5 电影取源', 'HTTP ' + m3.status + ' ｜ 无 hls')
        )
    } catch (e) {
        cards.push(diagCard('[失败] 3/5 电影取源', e))
    }

    // 4) punkflix 剧集源
    try {
        var t4 = await punk(1399, 'tv', 1, 1)
        var h4 = (t4.json.stream && t4.json.stream.hls) || ''
        cards.push(
            h4
                ? diagCard('[通过] 4/5 剧集取源', (t4.json.title || '') + ' ｜ S01E01')
                : diagCard('[失败] 4/5 剧集取源', 'HTTP ' + t4.status + ' ｜ 无 hls')
        )
    } catch (e) {
        cards.push(diagCard('[失败] 4/5 剧集取源', e))
    }

    // 5) m3u8 主清单可读
    try {
        if (!hls) throw new Error('上一步没拿到 hls，跳过')
        var mr = await $fetch.get(hls, { headers: punkHeaders('/embed/movie/550') })
        var mt = String(bodyOf(mr))
        var vs = mt.split('#EXT-X-STREAM-INF').length - 1
        var okList = mt.indexOf('#EXTM3U') >= 0
        cards.push(
            okList && vs > 0
                ? diagCard('[通过] 5/5 清单可读', vs + ' 个清晰度 ｜ HTTP ' + statusOf(mr))
                : diagCard('[失败] 5/5 清单可读', 'HTTP ' + statusOf(mr) + ' ｜ ' + headOf(mr))
        )
    } catch (e) {
        cards.push(diagCard('[失败] 5/5 清单可读', e))
    }

    return cards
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

    if (ext.check) {
        var list0 = []
        try {
            list0 = await selfCheck()
        } catch (e) {
            list0 = [diagCard('[失败] 自检异常', e)]
        }
        return JSON.stringify({ list: list0 })
    }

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

    if (type !== 'tv') {
        return JSON.stringify({
            list: [
                {
                    title: '播放',
                    tracks: [{ name: '在线播放', ext: { id: id, type: 'movie', title: title, year: year } }],
                },
            ],
        })
    }

    var groups = []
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
            var tracks = []
            for (var e = 1; e <= cnt; e++) {
                tracks.push({
                    name: 'S' + pad2(sn) + 'E' + pad2(e),
                    ext: { id: id, type: 'tv', season: sn, episode: e, title: title, year: year },
                })
            }
            groups.push({ title: '第 ' + sn + ' 季', tracks: tracks })
        }
    } catch (err) {
        groups.push({ title: '播放', tracks: [{ name: '在线播放', ext: { id: id, type: 'tv', season: 1, episode: 1 } }] })
    }

    if (!groups.length) {
        groups.push({ title: '播放', tracks: [{ name: '在线播放', ext: { id: id, type: 'tv', season: 1, episode: 1 } }] })
    }

    return JSON.stringify({ list: groups })
}

/* ============================ 取流 ============================ */

async function getPlayinfo(ext) {
    ext = asJson(ext) || {}
    var id = num(ext.id, 0)
    var isTv = ext.type === 'tv'
    var s = num(ext.season, 1) || 1
    var e = num(ext.episode, 1) || 1
    var urls = []
    var extra = ''

    try {
        var r = await punk(id, isTv ? 'tv' : 'movie', s, e)
        var j = r.json || {}
        var st = j.stream || {}
        if (st.hls) urls.push(st.hls)
        // container 为 mp4/mov 时，直链文件也可作为备用线路
        var ct = String(j.container || '').toLowerCase()
        if (st.remux && (ct === 'mp4' || ct === 'mov' || ct === 'm4v')) urls.push(st.remux)
        if (!urls.length) {
            throw new Error('HTTP ' + r.status + ' ｜ 该片暂无源')
        }
        var q = j.quality || {}
        extra = [j.title || '', q.resolution || '', (j.subtitles || []).length + ' 字幕'].join(' ｜ ')
    } catch (err) {
        return JSON.stringify({ urls: [], msg: String(err).substring(0, 90) })
    }

    return JSON.stringify({
        urls: urls,
        headers: {
            'User-Agent': UA,
            Referer: PLAYER + '/',
            Origin: PLAYER,
        },
        msg: extra,
    })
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
