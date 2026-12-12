/*
 * 野果短剧（https://blue.zdqswtdh.cc）—— XPTV type=3 自定义扩展
 * -----------------------------------
 * 站点：Nuxt 3 SSR，接口统一走同域 https://blue.zdqswtdh.cc/api.php
 * 方式：POST application/x-www-form-urlencoded，公共参数固定
 * 响应：{"errcode":0,"data":"<base64 密文>"}
 *      密文 = AES-128-CBC / PKCS7，密钥取自前端配置 chunk：
 *      key = "2acf7e91e9864673"  iv = "1c29882d3ddfcfd6"（ASCII 16 字节）
 *      解密后为 {data:{...}, status:1, msg:"ok", crypt:true}
 * 接口：
 *   列表 /api/theater/exploreList  （theme / setting / background 数字筛选）
 *   榜单 /api/theater/videoRank
 *   原创 /api/theater/originalList
 *   详情 /api/playlet/detail      （playlet_id & video_id）
 *   播放 /api/playlet/play        （playlet_id & video_id & host & episode_id）
 *   搜索 /api/search/result       （keyword & page & limit）
 * 播放：返回 op.orwebn.cn 的 HLS(m3u8)，实测可直连播放，无需 Referer
 * -----------------------------------
 * 兼容性：只用 JSON.parse / JSON.stringify / $fetch + 纯 JS AES，
 *         不依赖 WebCrypto / TextDecoder / atob / Buffer
 */

var BASE = 'https://blue.zdqswtdh.cc'
var API = BASE + '/api.php'
var UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

// 前端 BIgYouz_.js 里的加密配置（t() 把字符转成码点，等价于原 ASCII 串）
var CRYPT_KEY = '2acf7e91e9864673'
var CRYPT_IV = '1c29882d3ddfcfd6'

var COMMON =
    'bundleId=com.pwa.mater&version=1.3.2&oauth_type=web&language=zh&via=pwa' +
    '&oauth_id=7d05538c4b8a5e74e82f93c0dab0163c&trace_id=7d05538c4b8a5e74e82f93c0dab0163c&token='

var LIMIT = 24

/* ============================ 基础工具 ============================ */

function num(v, d) {
    var n = parseInt(v, 10)
    return isNaN(n) ? d : n
}

function bodyOf(res) {
    if (res === null || res === undefined) return ''
    if (typeof res === 'string') return res
    if (res.data !== undefined) {
        return typeof res.data === 'string' ? res.data : JSON.stringify(res.data)
    }
    if (res.body !== undefined) {
        return typeof res.body === 'string' ? res.body : JSON.stringify(res.body)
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

function siteHeaders(extra) {
    var h = {
        'User-Agent': UA,
        Accept: 'application/json, text/plain, */*',
        'Accept-Language': 'zh-CN,zh;q=0.9',
        Origin: BASE,
        Referer: BASE + '/',
    }
    if (extra) for (var k in extra) h[k] = extra[k]
    return h
}

/* ============================ 纯 JS AES-128-CBC 解密 ============================ */

var SB = [
    0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76, 0xca,
    0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0, 0xb7, 0xfd,
    0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15, 0x04, 0xc7, 0x23,
    0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75, 0x09, 0x83, 0x2c, 0x1a,
    0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84, 0x53, 0xd1, 0x00, 0xed, 0x20,
    0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf, 0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d,
    0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8, 0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38,
    0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2, 0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17,
    0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73, 0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46,
    0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb, 0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3,
    0xac, 0x62, 0x91, 0x95, 0xe4, 0x79, 0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4,
    0xea, 0x65, 0x7a, 0xae, 0x08, 0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f,
    0x4b, 0xbd, 0x8b, 0x8a, 0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86,
    0xc1, 0x1d, 0x9e, 0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55,
    0x28, 0xdf, 0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb,
    0x16,
]

var ISB = new Array(256)
;(function () {
    for (var i = 0; i < 256; i++) ISB[SB[i]] = i
})()

var RCON = [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36]

function xtime(a) {
    return ((a << 1) ^ (a & 0x80 ? 0x1b : 0)) & 0xff
}

function gmul(a, b) {
    var r = 0
    while (b) {
        if (b & 1) r ^= a
        a = xtime(a)
        b >>= 1
    }
    return r & 0xff
}

function expandKey128(key) {
    var w = []
    var i
    for (i = 0; i < 4; i++) w[i] = [key[4 * i], key[4 * i + 1], key[4 * i + 2], key[4 * i + 3]]
    for (i = 4; i < 44; i++) {
        var t = w[i - 1].slice()
        if (i % 4 === 0) {
            t = [SB[t[1]] ^ RCON[i / 4 - 1], SB[t[2]], SB[t[3]], SB[t[0]]]
        }
        w[i] = [w[i - 4][0] ^ t[0], w[i - 4][1] ^ t[1], w[i - 4][2] ^ t[2], w[i - 4][3] ^ t[3]]
    }
    return w
}

// 解密单个 16 字节分组（state 按列主序：idx = 行 + 4*列）
function decryptBlock(w, input) {
    var s = input.slice()
    var r
    var c
    var i
    var t

    function addRoundKey(round) {
        for (c = 0; c < 4; c++) {
            var k = w[round * 4 + c]
            for (r = 0; r < 4; r++) s[r + 4 * c] ^= k[r]
        }
    }

    function invShiftRows() {
        // 第 r 行右移 r 位
        for (r = 1; r < 4; r++) {
            var row = [s[r], s[r + 4], s[r + 8], s[r + 12]]
            for (c = 0; c < 4; c++) s[r + 4 * ((c + r) % 4)] = row[c]
        }
    }

    function invSubBytes() {
        for (i = 0; i < 16; i++) s[i] = ISB[s[i]]
    }

    function invMixColumns() {
        for (c = 0; c < 4; c++) {
            var a0 = s[4 * c]
            var a1 = s[4 * c + 1]
            var a2 = s[4 * c + 2]
            var a3 = s[4 * c + 3]
            s[4 * c] = gmul(a0, 14) ^ gmul(a1, 11) ^ gmul(a2, 13) ^ gmul(a3, 9)
            s[4 * c + 1] = gmul(a0, 9) ^ gmul(a1, 14) ^ gmul(a2, 11) ^ gmul(a3, 13)
            s[4 * c + 2] = gmul(a0, 13) ^ gmul(a1, 9) ^ gmul(a2, 14) ^ gmul(a3, 11)
            s[4 * c + 3] = gmul(a0, 11) ^ gmul(a1, 13) ^ gmul(a2, 9) ^ gmul(a3, 14)
        }
    }

    addRoundKey(10)
    for (var round = 9; round >= 1; round--) {
        invShiftRows()
        invSubBytes()
        addRoundKey(round)
        invMixColumns()
    }
    invShiftRows()
    invSubBytes()
    addRoundKey(0)
    return s
}

/* ============================ base64 / UTF-8 ============================ */

var B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

function b64ToBytes(str) {
    var out = []
    var buf = 0
    var bits = 0
    for (var i = 0; i < str.length; i++) {
        var ch = str.charAt(i)
        if (ch === '=') break
        var v = B64.indexOf(ch)
        if (v < 0) continue
        buf = (buf << 6) | v
        bits += 6
        if (bits >= 8) {
            bits -= 8
            out.push((buf >> bits) & 0xff)
        }
    }
    return out
}

function utf8Decode(bytes) {
    var s = ''
    var i = 0
    while (i < bytes.length) {
        var b = bytes[i++]
        var cp
        if (b < 0x80) cp = b
        else if (b >= 0xc0 && b < 0xe0) cp = ((b & 0x1f) << 6) | (bytes[i++] & 0x3f)
        else if (b >= 0xe0 && b < 0xf0)
            cp = ((b & 0x0f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f)
        else {
            cp = ((b & 0x07) << 18) | ((bytes[i++] & 0x3f) << 12) | ((bytes[i++] & 0x3f) << 6) | (bytes[i++] & 0x3f)
        }
        if (cp > 0xffff) {
            cp -= 0x10000
            s += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff))
        } else {
            s += String.fromCharCode(cp)
        }
    }
    return s
}

function aesCbcDecrypt(b64text) {
    var ct = b64ToBytes(b64text)
    if (ct.length % 16 !== 0 || ct.length === 0) throw new Error('密文长度异常')
    var key = []
    var iv = []
    for (var i = 0; i < 16; i++) {
        key.push(CRYPT_KEY.charCodeAt(i))
        iv.push(CRYPT_IV.charCodeAt(i))
    }
    var w = expandKey128(key)
    var out = []
    var prev = iv
    for (var off = 0; off < ct.length; off += 16) {
        var block = ct.slice(off, off + 16)
        var dec = decryptBlock(w, block)
        for (var j = 0; j < 16; j++) out.push(dec[j] ^ prev[j])
        prev = block
    }
    var pad = out[out.length - 1]
    if (pad > 0 && pad <= 16 && out.length >= pad) out = out.slice(0, out.length - pad)
    return utf8Decode(out)
}

/* ============================ 接口层 ============================ */

async function postForm(path, params) {
    var body = COMMON + (params ? '&' + params : '')
    var headers = siteHeaders({ 'Content-Type': 'application/x-www-form-urlencoded' })
    var url = API + path
    // $fetch 的实现因播放器版本而异，这里按常见三种写法依次尝试
    var tries = [
        function () {
            return $fetch.post(url, body, { headers: headers })
        },
        function () {
            return $fetch.post(url, { body: body, headers: headers })
        },
        function () {
            return $fetch.get(url + '?' + body, { headers: headers })
        },
    ]
    var res = null
    var last = ''
    for (var i = 0; i < tries.length; i++) {
        try {
            res = await tries[i]()
        } catch (e) {
            last = String(e)
            continue
        }
        var st0 = statusOf(res)
        var txt0 = bodyOf(res)
        var j0 = asJson(txt0)
        if (j0) {
            last = ''
            break
        }
        last = '接口无 JSON ｜ HTTP ' + st0 + ' ｜ ' + String(txt0).substring(0, 40)
        res = null
    }
    if (!res) throw new Error(last || '请求失败')
    var j = asJson(bodyOf(res))
    if (j.errcode !== undefined && j.errcode !== 0) throw new Error('接口错误 ' + j.errcode + ' ' + String(j.msg || ''))
    if (typeof j.data === 'string') {
        var plain = aesCbcDecrypt(j.data)
        var o = asJson(plain)
        if (!o) throw new Error('解密结果非 JSON')
        return o
    }
    return j
}

// 统一取 data 字段（接口成功时 status=1）
function payload(o) {
    if (!o) return null
    if (o.status !== undefined && o.status !== 1) {
        throw new Error(String(o.msg || 'status ' + o.status))
    }
    return o.data
}

/* ============================ 卡片 ============================ */

function makeCard(it) {
    var id = it.video_id || it.id
    var title = it.title || ('#' + id)
    var remarks = []
    if (it.play_count_text) remarks.push(it.play_count_text)
    if (it.serialize_status_text) remarks.push(it.serialize_status_text)
    if (it.episodes) remarks.push(it.episodes + '集')
    var tags = it.tags || []
    if (tags.length) remarks.push(tags.slice(0, 2).join('/'))
    return {
        vod_id: String(id),
        vod_name: title,
        vod_pic: it.cover || '',
        vod_content: String(it.description || it.intro || '').substring(0, 200),
        vod_remarks: remarks.join(' · '),
        ext: { id: id, name: title },
    }
}

function diagCard(name, detail) {
    return {
        vod_id: 'diag',
        vod_name: name,
        vod_pic: '',
        vod_remarks: String(detail || '').substring(0, 120),
        ext: { id: 0, name: name },
    }
}

/* ============================ 配置 ============================ */

function getConfig() {
    return JSON.stringify({
        ver: 1,
        title: '野果短剧',
        site: BASE,
        tabs: [
            { name: '全部·最新', ext: { kind: 'explore' } },
            { name: '热度榜', ext: { kind: 'rank' } },
            { name: '野果原创', ext: { kind: 'original' } },
            { name: '真人短剧', ext: { kind: 'explore', theme: 8 } },
            { name: '魔改漫剧', ext: { kind: 'explore', theme: 9 } },
            { name: '网红改编', ext: { kind: 'explore', theme: 10 } },
            { name: 'PMV裸舞', ext: { kind: 'explore', theme: 11 } },
            { name: '成人综艺', ext: { kind: 'explore', theme: 47 } },
            { name: '精品里番', ext: { kind: 'explore', theme: 50 } },
            { name: '3D同人', ext: { kind: 'explore', theme: 54 } },
            { name: '禁忌伦理', ext: { kind: 'explore', setting: 23 } },
            { name: '职场反差', ext: { kind: 'explore', setting: 24 } },
            { name: '改造调教', ext: { kind: 'explore', setting: 25 } },
            { name: '出轨绿帽', ext: { kind: 'explore', setting: 26 } },
            { name: '高H剧情', ext: { kind: 'explore', setting: 27 } },
            { name: '后宫多人', ext: { kind: 'explore', setting: 28 } },
            { name: '校园', ext: { kind: 'explore', background: 39 } },
            { name: '都市', ext: { kind: 'explore', background: 40 } },
        ],
    })
}

/* ============================ 列表 ============================ */

async function getCards(ext) {
    ext = asJson(ext) || {}
    var page = num(ext.page, 1) || 1
    if (page < 1) page = 1
    var kind = ext.kind || 'explore'
    var cards = []
    var pagecount = 1

    try {
        var params = 'page=' + page + '&limit=' + LIMIT
        var path = '/api/theater/exploreList'
        if (kind === 'rank') path = '/api/theater/videoRank'
        else if (kind === 'original') path = '/api/theater/originalList'
        else {
            if (ext.theme) params += '&theme=' + ext.theme
            if (ext.setting) params += '&setting=' + ext.setting
            if (ext.background) params += '&background=' + ext.background
        }
        var d = payload(await postForm(path, params))
        var list = (d && d.list) || []
        var total = num(d && d.total, 0)
        if (total > 0) pagecount = Math.ceil(total / LIMIT)
        for (var i = 0; i < list.length; i++) {
            if (list[i] && (list[i].video_id || list[i].id)) cards.push(makeCard(list[i]))
        }
        if (!cards.length) cards.push(diagCard('[空列表]', '第 ' + page + ' 页没有数据'))
    } catch (e) {
        cards.push(diagCard('[加载失败]', e))
    }

    return JSON.stringify({ list: cards, page: page, pagecount: pagecount, limit: LIMIT })
}

/* ============================ 分集 ============================ */

async function getTracks(ext) {
    ext = asJson(ext) || {}
    var id = num(ext.id, 0)
    var name = ext.name || ''
    if (!id) return JSON.stringify({ list: [] })

    try {
        var o = await postForm('/api/playlet/detail', 'playlet_id=' + id + '&video_id=' + id)
        var d = payload(o)
        var eps = (d && d.episodes) || []
        var title = (d && d.title) || name
        var tracks = []
        for (var i = 0; i < eps.length; i++) {
            var ep = eps[i]
            if (!ep || !ep.id) continue
            var label = '第' + (num(ep.sort, i + 1) || i + 1) + '集'
            var acc = ep.access || {}
            if (acc.can_play === false) label += '(需解锁)'
            tracks.push({
                name: label,
                ext: { id: id, eid: ep.id, sort: num(ep.sort, i + 1), name: title },
            })
        }
        if (!tracks.length) {
            return JSON.stringify({
                list: [{ title: '提示', tracks: [{ name: '暂无分集', ext: { id: id, eid: 0, name: title } }] }],
            })
        }
        return JSON.stringify({ list: [{ title: '野果线路', tracks: tracks }] })
    } catch (e) {
        return JSON.stringify({ list: [{ title: '提示', tracks: [{ name: '分集加载失败', ext: { id: id, eid: 0, name: name } }] }] })
    }
}

/* ============================ 播放 ============================ */

async function getPlayinfo(ext) {
    ext = asJson(ext) || {}
    var id = num(ext.id, 0)
    var eid = num(ext.eid, 0)
    if (!id || !eid) return JSON.stringify({ urls: [], msg: '缺少视频或分集参数' })

    try {
        var o = await postForm(
            '/api/playlet/play',
            'playlet_id=' + id + '&video_id=' + id + '&host=blue.zdqswtdh.cc&episode_id=' + eid
        )
        var d = payload(o)
        var urls = []
        var seen = {}
        var add = function (u, label) {
            if (!u || seen[u]) return
            seen[u] = 1
            urls.push({ name: label, url: u })
        }
        var lines = (d && d.video_lines) || []
        for (var i = 0; i < lines.length; i++) {
            var ln = lines[i] || {}
            add(ln.url, ln.name || '线路' + (i + 1))
        }
        add(d && d.video_url, '高清')
        add(d && d.video_url_h265, 'H265')

        if (!urls.length) return JSON.stringify({ urls: [], msg: '接口未返回播放地址' })
        return JSON.stringify({
            urls: urls,
            headers: { 'User-Agent': UA, Referer: BASE + '/', Origin: BASE },
            msg: 'ok',
        })
    } catch (e) {
        return JSON.stringify({ urls: [], msg: String(e).substring(0, 100) })
    }
}

/* ============================ 搜索 ============================ */

async function search(ext) {
    ext = asJson(ext) || {}
    var text = ext.text || ext.wd || ext.keyword || ''
    var page = num(ext.page, 1) || 1
    var cards = []
    if (!text) return JSON.stringify({ list: [] })

    try {
        var d = payload(
            await postForm(
                '/api/search/result',
                'keyword=' + encodeURIComponent(text) + '&page=' + page + '&limit=' + LIMIT
            )
        )
        var list = (d && d.list) || []
        for (var i = 0; i < list.length; i++) {
            if (list[i] && (list[i].video_id || list[i].id)) cards.push(makeCard(list[i]))
        }
        if (!cards.length) cards.push(diagCard('[无结果]', '未匹配到「' + text + '」'))
    } catch (e) {
        cards.push(diagCard('[搜索失败]', e))
    }

    return JSON.stringify({ list: cards, page: page })
}
