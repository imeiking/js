/*
 * 黄果短剧（https://huangguoai.com）—— XPTV type=3 自定义扩展
 * -----------------------------------
 * 列表：站点为服务端渲染页面
 *       最新      /newest/      /newest/{n}/
 *       分类      /ai-duanju/   /ai-manju/   /original/   /recommend/
 *       热榜      /ranks/hot/
 *       搜索      /search/video/{关键词}/
 * 详情：GET /api/videos/{id}  明文 JSON，含标题/封面/简介/分集列表
 * 取流：站点已切换到加密播放通道 dx150-edge-v1：
 *       POST /api/playback/request
 *       hello（P-256 ECDH 交换）→ HKDF-SHA256 派生收发密钥 → AES-256-GCM 信封
 *       信封内请求 /api/videos/{id}/episodes/{ep}/playback，返回 HLS(m3u8)
 *       所有密码学运算在纯 JS 内完成（JSCore 无 crypto.subtle）
 * -----------------------------------
 * 兼容性：只用 JSON.parse / JSON.stringify / $fetch，不依赖 Buffer / TextDecoder / crypto
 */

var BASE = 'https://huangguoai.com'
var UA =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

/* ============================ 基础工具 ============================ */

function asJson(v) {
    if (v === null || v === undefined) return {}
    if (typeof v === 'object') return v
    try {
        return JSON.parse(String(v)) || {}
    } catch (e) {
        return {}
    }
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
    if (res && typeof res.status === 'number') return res.status
    if (res && typeof res.statusCode === 'number') return res.statusCode
    return 200
}

function headOf(res) {
    var s = bodyOf(res).replace(/\s+/g, ' ')
    return s.substring(0, 60)
}

function num(v, d) {
    var n = Number(v)
    return isNaN(n) ? d : n
}

function pageHeaders() {
    return {
        'User-Agent': UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        Referer: BASE + '/',
    }
}

function apiHeaders() {
    return {
        'User-Agent': UA,
        Accept: 'application/json, text/plain, */*',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        'Content-Type': 'application/json',
        Origin: BASE,
        Referer: BASE + '/',
    }
}

function decodeEntities(s) {
    s = String(s || '')
    s = s.replace(/&amp;/g, '&')
    s = s.replace(/&lt;/g, '<')
    s = s.replace(/&gt;/g, '>')
    s = s.replace(/&quot;/g, '"')
    s = s.replace(/&#0?39;/g, "'")
    s = s.replace(/&nbsp;/g, ' ')
    s = s.replace(/&#x([0-9a-fA-F]+);/g, function (m, h) {
        return String.fromCharCode(parseInt(h, 16))
    })
    s = s.replace(/&#(\d+);/g, function (m, d) {
        var n = Number(d)
        return n && n < 65535 ? String.fromCharCode(n) : m
    })
    return s
}

function fmtDur(sec) {
    sec = num(sec, 0)
    if (sec <= 0) return ''
    var m = Math.floor(sec / 60)
    var s = sec % 60
    return m + ':' + (s < 10 ? '0' : '') + s
}

/* ============================ 密码学（纯 JS） ============================ */

var Crypto = (function () {
    /* ---- 字节 / 编码 ---- */
    function utf8Bytes(str) {
        var out = []
        for (var i = 0; i < str.length; i++) {
            var c = str.charCodeAt(i)
            if (c < 0x80) out.push(c)
            else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63))
            else if (c < 0xd800 || c >= 0xe000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63))
            else {
                i++
                var c2 = str.charCodeAt(i)
                var cp = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00)
                out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63))
            }
        }
        return out
    }
    function bytesToUtf8(b) {
        var s = ''
        var i = 0
        while (i < b.length) {
            var c = b[i++]
            if (c < 0x80) s += String.fromCharCode(c)
            else if (c < 0xe0) s += String.fromCharCode(((c & 31) << 6) | (b[i++] & 63))
            else if (c < 0xf0) s += String.fromCharCode(((c & 15) << 12) | ((b[i++] & 63) << 6) | (b[i++] & 63))
            else {
                var cp = ((c & 7) << 18) | ((b[i++] & 63) << 12) | ((b[i++] & 63) << 6) | (b[i++] & 63)
                cp -= 0x10000
                s += String.fromCharCode(0xd800 + (cp >> 10), 0xdc00 + (cp & 1023))
            }
        }
        return s
    }
    var CH = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
    function b64enc(bytes) {
        var out = ''
        for (var i = 0; i < bytes.length; i += 3) {
            var b0 = bytes[i], b1 = bytes[i + 1], b2 = bytes[i + 2]
            out += CH.charAt(b0 >> 2)
            out += CH.charAt(((b0 & 3) << 4) | ((b1 === undefined ? 0 : b1) >> 4))
            if (b1 === undefined) {
                out += '=='
                break
            }
            out += CH.charAt(((b1 & 15) << 2) | ((b2 === undefined ? 0 : b2) >> 6))
            if (b2 === undefined) {
                out += '='
                break
            }
            out += CH.charAt(b2 & 63)
        }
        return out
    }
    function b64dec(str) {
        var s = String(str).replace(/[^A-Za-z0-9+/=]/g, '')
        var out = []
        var i = 0
        while (i < s.length) {
            var c1 = CH.indexOf(s.charAt(i++))
            var c2 = CH.indexOf(s.charAt(i++))
            var c3 = CH.indexOf(s.charAt(i++))
            var c4 = CH.indexOf(s.charAt(i++))
            if (c1 < 0 || c2 < 0) break
            out.push((c1 << 2) | ((c2 & 0x30) >> 4))
            if (c3 >= 0) out.push(((c2 & 0x0f) << 4) | ((c3 & 0x3c) >> 2))
            if (c4 >= 0) out.push(((c3 & 0x03) << 6) | (c4 & 0x3f))
        }
        return out
    }
    function b64uEnc(bytes) {
        return b64enc(bytes)
            .replace(/\+/g, '-')
            .replace(/\//g, '_')
            .replace(/=+$/, '')
    }
    function b64uDec(str) {
        var s = String(str).replace(/-/g, '+').replace(/_/g, '/')
        while (s.length % 4) s += '='
        return b64dec(s)
    }

    /* ---- SHA-256 / HMAC / HKDF ---- */
    var K = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98,
        0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
        0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8,
        0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
        0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819,
        0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
        0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ]
    function ror(x, n) {
        return (x >>> n) | (x << (32 - n))
    }
    function sha256(bytes) {
        var h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]
        var msg = bytes.slice(0)
        var bitLen = bytes.length * 8
        msg.push(0x80)
        while (msg.length % 64 !== 56) msg.push(0)
        var hi = Math.floor(bitLen / 4294967296), lo = bitLen >>> 0
        msg.push((hi >>> 24) & 255, (hi >>> 16) & 255, (hi >>> 8) & 255, hi & 255)
        msg.push((lo >>> 24) & 255, (lo >>> 16) & 255, (lo >>> 8) & 255, lo & 255)
        var w = new Array(64)
        for (var off = 0; off < msg.length; off += 64) {
            for (var i = 0; i < 16; i++) {
                w[i] = (msg[off + i * 4] << 24) | (msg[off + i * 4 + 1] << 16) | (msg[off + i * 4 + 2] << 8) | msg[off + i * 4 + 3]
            }
            for (var i2 = 16; i2 < 64; i2++) {
                var s0 = ror(w[i2 - 15], 7) ^ ror(w[i2 - 15], 18) ^ (w[i2 - 15] >>> 3)
                var s1 = ror(w[i2 - 2], 17) ^ ror(w[i2 - 2], 19) ^ (w[i2 - 2] >>> 10)
                w[i2] = (w[i2 - 16] + s0 + w[i2 - 7] + s1) | 0
            }
            var a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7]
            for (var j = 0; j < 64; j++) {
                var S1 = ror(e, 6) ^ ror(e, 11) ^ ror(e, 25)
                var ch = (e & f) ^ (~e & g)
                var t1 = (hh + S1 + ch + K[j] + w[j]) | 0
                var S0 = ror(a, 2) ^ ror(a, 13) ^ ror(a, 22)
                var mj = (a & b) ^ (a & c) ^ (b & c)
                var t2 = (S0 + mj) | 0
                hh = g
                g = f
                f = e
                e = (d + t1) | 0
                d = c
                c = b
                b = a
                a = (t1 + t2) | 0
            }
            h[0] = (h[0] + a) | 0
            h[1] = (h[1] + b) | 0
            h[2] = (h[2] + c) | 0
            h[3] = (h[3] + d) | 0
            h[4] = (h[4] + e) | 0
            h[5] = (h[5] + f) | 0
            h[6] = (h[6] + g) | 0
            h[7] = (h[7] + hh) | 0
        }
        var out = []
        for (var k = 0; k < 8; k++) out.push((h[k] >>> 24) & 255, (h[k] >>> 16) & 255, (h[k] >>> 8) & 255, h[k] & 255)
        return out
    }
    function hmac(key, msg) {
        if (key.length > 64) key = sha256(key)
        var ipad = [], opad = []
        for (var i = 0; i < 64; i++) {
            var k = key[i] || 0
            ipad.push(k ^ 0x36)
            opad.push(k ^ 0x5c)
        }
        return sha256(opad.concat(sha256(ipad.concat(msg))))
    }
    function hkdf(ikm, salt, info, len) {
        var zero = []
        for (var z = 0; z < 32; z++) zero.push(0)
        var prk = hmac(salt && salt.length ? salt : zero, ikm)
        var out = [], t = [], c = 1
        while (out.length < len) {
            t = hmac(prk, t.concat(info, [c]))
            out = out.concat(t)
            c++
        }
        return out.slice(0, len)
    }

    /* ---- AES-256（仅加密，GCM 需要） ---- */
    var SBOX = null
    var RCON = [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36, 0x6c, 0xd8, 0xab, 0x4d]
    function rotl8(x, s) {
        return ((x << s) | (x >> (8 - s))) & 0xff
    }
    function initSbox() {
        if (SBOX) return
        SBOX = new Array(256)
        var p = 1, q = 1
        do {
            p = p ^ ((p << 1) & 0xff) ^ (p & 0x80 ? 0x1b : 0)
            q ^= q << 1
            q ^= q << 2
            q ^= q << 4
            q &= 0xff
            if (q & 0x80) q ^= 0x09
            var x = q ^ rotl8(q, 1) ^ rotl8(q, 2) ^ rotl8(q, 3) ^ rotl8(q, 4)
            SBOX[p] = (x ^ 0x63) & 0xff
        } while (p !== 1)
        SBOX[0] = 0x63
    }
    function gmul(a, b) {
        var p = 0
        for (var i = 0; i < 8; i++) {
            if (b & 1) p ^= a
            var hi = a & 0x80
            a = (a << 1) & 0xff
            if (hi) a ^= 0x1b
            b >>= 1
        }
        return p
    }
    function expandKey(key) {
        initSbox()
        var w = []
        for (var i = 0; i < 8; i++) w.push([key[i * 4], key[i * 4 + 1], key[i * 4 + 2], key[i * 4 + 3]])
        for (var i2 = 8; i2 < 60; i2++) {
            var t = w[i2 - 1].slice(0)
            if (i2 % 8 === 0) {
                t = [SBOX[t[1]] ^ RCON[i2 / 8 - 1], SBOX[t[2]], SBOX[t[3]], SBOX[t[0]]]
            } else if (i2 % 8 === 4) {
                t = [SBOX[t[0]], SBOX[t[1]], SBOX[t[2]], SBOX[t[3]]]
            }
            w.push([w[i2 - 8][0] ^ t[0], w[i2 - 8][1] ^ t[1], w[i2 - 8][2] ^ t[2], w[i2 - 8][3] ^ t[3]])
        }
        return w
    }
    function addRK(s, w, r) {
        for (var c = 0; c < 4; c++) {
            var word = w[r * 4 + c]
            for (var i = 0; i < 4; i++) s[c * 4 + i] ^= word[i]
        }
    }
    function encBlock(block, w) {
        var s = block.slice(0)
        addRK(s, w, 0)
        for (var r = 1; r <= 13; r++) {
            for (var i = 0; i < 16; i++) s[i] = SBOX[s[i]]
            var t = s.slice(0)
            for (var rr = 1; rr < 4; rr++) for (var c = 0; c < 4; c++) s[c * 4 + rr] = t[((c + rr) % 4) * 4 + rr]
            for (var c2 = 0; c2 < 4; c2++) {
                var a0 = s[c2 * 4], a1 = s[c2 * 4 + 1], a2 = s[c2 * 4 + 2], a3 = s[c2 * 4 + 3]
                s[c2 * 4] = gmul(a0, 2) ^ gmul(a1, 3) ^ a2 ^ a3
                s[c2 * 4 + 1] = a0 ^ gmul(a1, 2) ^ gmul(a2, 3) ^ a3
                s[c2 * 4 + 2] = a0 ^ a1 ^ gmul(a2, 2) ^ gmul(a3, 3)
                s[c2 * 4 + 3] = gmul(a0, 3) ^ a1 ^ a2 ^ gmul(a3, 2)
            }
            addRK(s, w, r)
        }
        for (var i3 = 0; i3 < 16; i3++) s[i3] = SBOX[s[i3]]
        var t2 = s.slice(0)
        for (var rr2 = 1; rr2 < 4; rr2++) for (var c3 = 0; c3 < 4; c3++) s[c3 * 4 + rr2] = t2[((c3 + rr2) % 4) * 4 + rr2]
        addRK(s, w, 14)
        return s
    }

    /* ---- GCM ---- */
    function gfMul(x, y) {
        var z = new Array(16)
        for (var i = 0; i < 16; i++) z[i] = 0
        var v = y.slice(0)
        for (var i2 = 0; i2 < 128; i2++) {
            if ((x[i2 >> 3] >> (7 - (i2 & 7))) & 1) for (var j = 0; j < 16; j++) z[j] ^= v[j]
            var lsb = v[15] & 1
            for (var k = 15; k > 0; k--) v[k] = ((v[k] >> 1) | ((v[k - 1] & 1) << 7)) & 0xff
            v[0] = (v[0] >> 1) & 0xff
            if (lsb) v[0] ^= 0xe1
        }
        return z
    }
    function ghash(h, data) {
        var y = new Array(16)
        for (var i = 0; i < 16; i++) y[i] = 0
        for (var p = 0; p < data.length; p += 16) {
            var blk = data.slice(p, p + 16)
            while (blk.length < 16) blk.push(0)
            for (var j = 0; j < 16; j++) y[j] ^= blk[j]
            y = gfMul(y, h)
        }
        return y
    }
    function inc(block) {
        for (var i = 15; i >= 12; i--) {
            block[i] = (block[i] + 1) & 0xff
            if (block[i] !== 0) break
        }
    }
    function gcmEnc(key, iv, aad, plain) {
        var w = expandKey(key)
        var zeros = []
        for (var z = 0; z < 16; z++) zeros.push(0)
        var h = encBlock(zeros, w)
        var j0 = iv.concat([0, 0, 0, 1])
        var cb = j0.slice(0)
        var out = []
        for (var i = 0; i < plain.length; i += 16) {
            inc(cb)
            var ks = encBlock(cb, w)
            var blk = plain.slice(i, i + 16)
            for (var j = 0; j < blk.length; j++) out.push(blk[j] ^ ks[j])
        }
        var aBits = aad.length * 8, cBits = plain.length * 8
        var lenBlk = [0, 0, 0, 0]
        for (var k = 3; k >= 0; k--) lenBlk.push((aBits >>> (k * 8)) & 255)
        lenBlk.push(0, 0, 0, 0)
        for (var k2 = 3; k2 >= 0; k2--) lenBlk.push((cBits >>> (k2 * 8)) & 255)
        var gd = aad.slice(0)
        while (gd.length % 16) gd.push(0)
        var cp = out.slice(0)
        while (cp.length % 16) cp.push(0)
        var s = ghash(h, gd.concat(cp, lenBlk))
        var mask = encBlock(j0, w)
        for (var t = 0; t < 16; t++) out.push(s[t] ^ mask[t])
        return out
    }
    function gcmDec(key, iv, aad, cipherTag) {
        var w = expandKey(key)
        var zeros = []
        for (var z = 0; z < 16; z++) zeros.push(0)
        var h = encBlock(zeros, w)
        var j0 = iv.concat([0, 0, 0, 1])
        var cipher = cipherTag.slice(0, cipherTag.length - 16)
        var tag = cipherTag.slice(cipherTag.length - 16)
        var aBits = aad.length * 8, cBits = cipher.length * 8
        var lenBlk = [0, 0, 0, 0]
        for (var k = 3; k >= 0; k--) lenBlk.push((aBits >>> (k * 8)) & 255)
        lenBlk.push(0, 0, 0, 0)
        for (var k2 = 3; k2 >= 0; k2--) lenBlk.push((cBits >>> (k2 * 8)) & 255)
        var gd = aad.slice(0)
        while (gd.length % 16) gd.push(0)
        var cp = cipher.slice(0)
        while (cp.length % 16) cp.push(0)
        var s = ghash(h, gd.concat(cp, lenBlk))
        var mask = encBlock(j0, w)
        for (var t = 0; t < 16; t++) if ((s[t] ^ mask[t]) !== tag[t]) throw new Error('响应校验失败')
        var cb = j0.slice(0)
        var out = []
        for (var i = 0; i < cipher.length; i += 16) {
            inc(cb)
            var ks = encBlock(cb, w)
            var blk = cipher.slice(i, i + 16)
            for (var j = 0; j < blk.length; j++) out.push(blk[j] ^ ks[j])
        }
        return out
    }

    /* ---- P-256 ECDH ---- */
    function bi(h) {
        return BigInt('0x' + h)
    }
    var PP = bi('ffffffff00000001000000000000000000000000ffffffffffffffffffffffff')
    var GX = bi('6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296')
    var GY = bi('4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5')
    function mod(x) {
        var r = x % PP
        return r < 0n ? r + PP : r
    }
    function inv(x) {
        var lm = 1n, hm = 0n, low = ((x % PP) + PP) % PP, high = PP
        while (low > 1n) {
            var r = high / low
            var nm = hm - lm * r, nw = high - low * r
            hm = lm
            high = low
            lm = nm
            low = nw
        }
        return ((lm % PP) + PP) % PP
    }
    function jd(P) {
        if (P[1] === 0n) return [0n, 1n, 0n]
        var X = P[0], Y = P[1], Z = P[2]
        var YY = mod(Y * Y)
        var S = mod(4n * X * YY)
        var ZZ = mod(Z * Z)
        var M = mod(3n * X * X - 3n * ZZ * ZZ)
        var X3 = mod(M * M - 2n * S)
        var Y3 = mod(M * (S - X3) - 8n * YY * YY)
        return [X3, Y3, mod(2n * Y * Z)]
    }
    function ja(P, Q) {
        if (P[2] === 0n) return Q
        if (Q[2] === 0n) return P
        var Z1Z1 = mod(P[2] * P[2]), Z2Z2 = mod(Q[2] * Q[2])
        var U1 = mod(P[0] * Z2Z2), U2 = mod(Q[0] * Z1Z1)
        var S1 = mod(P[1] * Q[2] * Z2Z2), S2 = mod(Q[1] * P[2] * Z1Z1)
        if (U1 === U2) return S1 !== S2 ? [0n, 1n, 0n] : jd(P)
        var H = mod(U2 - U1), R = mod(S2 - S1)
        var H2 = mod(H * H), H3 = mod(H2 * H)
        var X3 = mod(R * R - H3 - 2n * U1 * H2)
        return [X3, mod(R * (U1 * H2 - X3) - S1 * H3), mod(H * P[2] * Q[2])]
    }
    function jm(P, k) {
        var R = [0n, 1n, 0n], Q = P, e = k
        while (e > 0n) {
            if (e & 1n) R = ja(R, Q)
            Q = jd(Q)
            e >>= 1n
        }
        return R
    }
    function affine(P) {
        if (P[2] === 0n) return null
        var zi = inv(P[2]), zi2 = mod(zi * zi)
        return [mod(P[0] * zi2), mod(P[1] * zi2 * zi)]
    }
    function b2n(bytes) {
        var h = ''
        for (var i = 0; i < bytes.length; i++) h += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16)
        return BigInt('0x' + (h || '0'))
    }
    function n2b(x) {
        var h = x.toString(16)
        while (h.length < 64) h = '0' + h
        var out = []
        for (var i = 0; i < 32; i++) out.push(parseInt(h.substr(i * 2, 2), 16))
        return out
    }
    function randScalar() {
        var bytes = []
        for (var i = 0; i < 32; i++) bytes.push(Math.floor(Math.random() * 256))
        var d = mod(b2n(bytes))
        return d === 0n ? randScalar() : d
    }

    return {
        utf8: utf8Bytes,
        fromUtf8: bytesToUtf8,
        b64: b64enc,
        unb64: b64dec,
        b64u: b64uEnc,
        unb64u: b64uDec,
        sha256: sha256,
        hkdf: hkdf,
        gcmEnc: gcmEnc,
        gcmDec: gcmDec,
        newKey: function () {
            var d = randScalar()
            var P = affine(jm([GX, GY, 1n], d))
            return { d: d, pub: [4].concat(n2b(P[0]), n2b(P[1])) }
        },
        shared: function (d, pubBytes) {
            var off = pubBytes.length === 65 ? 1 : 0
            var P = jm([b2n(pubBytes.slice(off, off + 32)), b2n(pubBytes.slice(off + 32, off + 64)), 1n], d)
            return n2b(affine(P)[0])
        },
    }
})()

/* ============================ HTTP ============================ */

// XPTV 的 $fetch 兼容多种写法，这里自适应并记住可用的一种
var _postStyle = 0

async function hgPostJson(url, obj) {
    var body = JSON.stringify(obj)
    var h = apiHeaders()
    var styles = [
        function () {
            return $fetch.post(url, obj, { headers: h })
        },
        function () {
            return $fetch.post(url, body, { headers: h })
        },
        function () {
            return $fetch.post(url, { headers: h, body: body })
        },
        function () {
            return $fetch(url, { method: 'POST', headers: h, body: body })
        },
        function () {
            return $fetch(url, { method: 'POST', headers: h, data: body })
        },
        function () {
            return fetch(url, { method: 'POST', headers: h, body: body })
        },
    ]
    var start = _postStyle
    var lastErr = null
    for (var pass = 0; pass < styles.length; pass++) {
        var idx = (start + pass) % styles.length
        var r
        try {
            r = await styles[idx]()
        } catch (e) {
            lastErr = e
            continue
        }
        var txt = bodyOf(r)
        var json = null
        try {
            json = JSON.parse(txt)
        } catch (e2) {
            json = null
        }
        if (json && (json.type || json.sid || json.status !== undefined)) {
            _postStyle = idx
            return json
        }
        if (statusOf(r) >= 400) lastErr = new Error('HTTP ' + statusOf(r))
    }
    throw lastErr || new Error('请求失败')
}

async function hgGet(url, headers) {
    var h = headers || pageHeaders()
    if ($fetch && typeof $fetch.get === 'function') return await $fetch.get(url, { headers: h })
    if (typeof $fetch === 'function') return await $fetch(url, { headers: h })
    return await fetch(url, { headers: h })
}

/* ============================ 播放通道 ============================ */

var PROTO = 'dx150-edge-v1'
var _session = null

async function hgOpen() {
    if (_session && _session.expire > Date.now() / 1000 + 30) return _session
    var kp = Crypto.newKey()
    var hello = await hgPostJson(BASE + '/api/playback/request', {
        v: 1,
        type: 'hello',
        client_pub: Crypto.b64u(kp.pub),
    })
    if (!hello || !hello.salt) throw new Error('握手失败')
    var shared = Crypto.shared(kp.d, Crypto.unb64u(hello.server_pub))
    var salt = Crypto.unb64u(hello.salt)
    var info = [PROTO, 'playback', hello.site, hello.kid, hello.sid].join('\n')
    var reqKey = Crypto.hkdf(shared, salt, Crypto.utf8(info + '\nreq'), 32)
    var resKey = Crypto.hkdf(shared, salt, Crypto.utf8(info + '\nres'), 32)
    var now = Math.floor(Date.now() / 1000)
    _session = {
        kid: hello.kid,
        sid: hello.sid,
        info: info,
        reqKey: reqKey,
        resKey: resKey,
        offset: num(hello.server_time, now) - now,
        seq: 0,
        expire: now + (num(hello.expires_at, now + 300) - num(hello.server_time, now)),
    }
    return _session
}

async function hgCall(path, bodyObj) {
    var s = await hgOpen()
    var seq = ++s.seq
    var ts = Math.floor(Date.now() / 1000) + s.offset
    var iv = [0, 0, 0, 0, 0, 0, 0, 0, (seq >>> 24) & 255, (seq >>> 16) & 255, (seq >>> 8) & 255, seq & 255]
    var reqAad = Crypto.utf8(s.info + '\nreq\n' + seq + '\n' + ts)
    var resAad = Crypto.utf8(s.info + '\nres\n' + seq + '\n' + ts)
    var payload = {
        request: {
            method: 'POST',
            path: path,
            body: Crypto.b64(Crypto.utf8(JSON.stringify(bodyObj || {}))),
            content_type: 'application/json',
            channel_code: '',
        },
    }
    var ct = Crypto.gcmEnc(s.reqKey, iv, reqAad, Crypto.utf8(JSON.stringify(payload)))
    var res = await hgPostJson(BASE + '/api/playback/request', {
        v: 1,
        type: 'call',
        kid: s.kid,
        sid: s.sid,
        seq: seq,
        ts: ts,
        ciphertext: Crypto.b64u(ct),
    })
    if (!res || res.type !== 'result' || res.seq !== seq) throw new Error('通道响应异常')
    var pt = Crypto.gcmDec(s.resKey, iv, resAad, Crypto.unb64u(res.ciphertext))
    var inner = JSON.parse(Crypto.fromUtf8(pt))
    var text = Crypto.fromUtf8(Crypto.unb64(inner.body))
    return { status: num(inner.status, 0), body: JSON.parse(text) }
}

/* ============================ 列表 ============================ */

function makeCard(id, title, pic, remark) {
    return {
        vod_id: String(id),
        vod_name: title,
        vod_pic: pic || '',
        vod_remarks: remark || '',
        ext: { id: String(id) },
    }
}

// 页面顶部有一块隐藏的「猜你喜欢」推荐浮层，需裁掉，只保留正文结果区
function mainRegion(html) {
    var marks = [
        '<section class="hg-list-page"',
        '<div class="hg-search-results"',
        '<div class="hg-search-page__head"',
    ]
    var best = -1
    for (var i = 0; i < marks.length; i++) {
        var at = html.indexOf(marks[i])
        if (at > 0 && (best < 0 || at < best)) best = at
    }
    return best > 0 ? html.substring(best) : html
}

// 榜单页（/ranks/hot 等）用另一套条目结构
function parseRankItems(html) {
    var out = []
    var seen = {}
    var KEY = 'class="hg-rank-item"'
    var idx = html.indexOf(KEY)
    while (idx >= 0) {
        var next = html.indexOf(KEY, idx + KEY.length)
        var chunk = html.substring(idx, next > 0 ? next : idx + 2000)
        var idm = chunk.match(/data-track-id="(\d+)"/)
        if (idm && !seen[idm[1]]) {
            seen[idm[1]] = 1
            var tm = chunk.match(/data-track-title="([^"]*)"/)
            var pm = chunk.match(/data-src="([^"]+)"/)
            var em = chunk.match(/hg-rank-item__ep">([^<]*)</)
            var heat = chunk.match(/hg-rank-item__heat-value">([^<]*)</)
            var rm = (em && em[1].trim()) || (heat ? '热度 ' + heat[1].trim() : '')
            out.push(makeCard(idm[1], decodeEntities(tm ? tm[1] : ''), pm ? pm[1] : '', rm))
        }
        idx = next
    }
    return out
}

function parseCards(html) {
    html = mainRegion(html)
    var ranked = parseRankItems(html)
    if (ranked.length >= 5) return ranked
    var out = []
    var seen = {}
    var KEY = 'hg-drama-card__cover-link'
    var idx = html.indexOf(KEY)
    while (idx >= 0) {
        var next = html.indexOf(KEY, idx + KEY.length)
        var end = next > 0 ? Math.min(next, idx + 1600) : idx + 1600
        var chunk = html.substring(idx, end)
        var idm = chunk.match(/href="\/video\/(\d+)\//)
        if (idm) {
            var id = idm[1]
            if (!seen[id]) {
                seen[id] = 1
                var picm = chunk.match(/data-src="([^"]+)"/)
                var altm = chunk.match(/alt="([^"]*)"/)
                var srm = chunk.match(/《([^》]+)》/)
                var title = decodeEntities((altm && altm[1]) || (srm && srm[1]) || '')
                var epm = chunk.match(/hg-drama-card__episode">([^<]*)</)
                var scm = chunk.match(/hg-drama-card__score">([^<]*)</)
                var remark = (epm && epm[1].trim()) || (scm && scm[1].trim()) || ''
                out.push(makeCard(id, title, picm ? picm[1] : '', remark))
            }
        }
        idx = next
    }
    return out
}

function lastPage(html) {
    var max = 0
    var re = /\/(?:newest|ai-duanju|ai-manju|original|recommend|ranks\/hot)\/(\d+)\//g
    var m
    while ((m = re.exec(html)) !== null) {
        var n = num(m[1], 0)
        if (n > max) max = n
    }
    var jm2 = html.match(/"pageCount"\s*:\s*(\d+)/)
    if (jm2 && num(jm2[1], 0) > max) max = num(jm2[1], 0)
    return max
}

function listUrl(path, pg) {
    path = String(path || '/newest')
    if (/^https?:/.test(path)) return path
    path = path.replace(/\/+$/, '')
    path = path.replace(/\/\d+$/, '')
    if (!path) path = '/newest'
    return BASE + path + (pg > 1 ? '/' + pg + '/' : '/')
}

async function getCards(ext) {
    ext = asJson(ext)
    var path = ext.path || '/newest'
    var pg = num(ext.page, 1)
    if (pg < 1) pg = 1
    var url = listUrl(path, pg)
    try {
        var res = await hgGet(url)
        var html = bodyOf(res)
        if (statusOf(res) >= 400 || !html) {
            return JSON.stringify({ list: [], msg: 'HTTP ' + statusOf(res) + ' ｜ ' + headOf(res) })
        }
        var cards = parseCards(html)
        var pc = lastPage(html)
        if (!cards.length) {
            return JSON.stringify({ list: [], page: pg, pagecount: pg, msg: '该页没有内容' })
        }
        return JSON.stringify({ list: cards, page: pg, pagecount: pc > 0 ? Math.max(pc, pg) : 9999 })
    } catch (e) {
        return JSON.stringify({ list: [], msg: String(e).substring(0, 100) })
    }
}

/* ============================ 详情 / 分集 ============================ */

async function fetchDetail(id) {
    var res = await hgGet(BASE + '/api/videos/' + id, apiHeaders())
    var j = null
    try {
        j = JSON.parse(bodyOf(res))
    } catch (e) {
        j = null
    }
    if (!j || !j.data) throw new Error('详情接口异常')
    return j.data
}

async function getTracks(ext) {
    ext = asJson(ext)
    var id = String(ext.id || '')
    if (!id) return JSON.stringify({ list: [] })
    try {
        var d = await fetchDetail(id)
        var eps = d.episodes || []
        var tracks = []
        if (eps.length) {
            for (var i = 0; i < eps.length; i++) {
                var ep = eps[i]
                var no = num(ep.ep_num, i + 1)
                var dur = fmtDur(ep.duration)
                tracks.push({
                    name: '第' + no + '集' + (dur ? ' · ' + dur : ''),
                    ext: { id: id, ep: no, name: d.title || ext.name || '' },
                })
            }
        } else {
            tracks.push({ name: '正片', ext: { id: id, ep: 1, name: d.title || ext.name || '' } })
        }
        return JSON.stringify({
            list: [{ title: (d.title || '黄果短剧') + ' · 共' + tracks.length + '集', tracks: tracks }],
        })
    } catch (e) {
        return JSON.stringify({
            list: [{ title: '黄果短剧', tracks: [{ name: '第1集', ext: { id: id, ep: 1 } }] }],
        })
    }
}

/* ============================ 播放 ============================ */

async function getPlayinfo(ext) {
    ext = asJson(ext)
    var id = String(ext.id || '')
    var ep = num(ext.ep, 1)
    if (!id) return JSON.stringify({ urls: [], msg: '缺少视频 ID' })
    var headers = {
        'User-Agent': UA,
        Accept: '*/*',
        Referer: BASE + '/',
        Origin: BASE,
    }
    try {
        var r = await hgCall('/api/videos/' + id + '/episodes/' + ep + '/playback', {})
        var d = r.body && r.body.data
        var main = d && d.streams && d.streams.main
        if (!main) throw new Error('未返回播放地址')
        var urls = [main]
        var hevc = d.streams.hevc
        if (hevc && hevc !== main) urls.push(hevc)
        return JSON.stringify({
            urls: urls,
            headers: headers,
            msg: '第' + ep + '集 · HLS',
        })
    } catch (e) {
        // 兜底：明文预览接口（仅第 1 集）
        if (ep === 1) {
            try {
                var pv = await hgPostJson(BASE + '/api/media/playback/previews', { ids: [id] })
                var items = (pv && pv.data && pv.data.items) || []
                if (items.length && items[0].url) {
                    return JSON.stringify({ urls: [items[0].url], headers: headers, msg: '第1集 · 预览线路' })
                }
            } catch (e2) {}
        }
        return JSON.stringify({ urls: [], msg: String(e).substring(0, 110) })
    }
}

/* ============================ 搜索 ============================ */

async function search(ext) {
    ext = asJson(ext)
    var kw = ext.text || ext.wd || ext.keyword || ext.key || ''
    kw = String(kw).trim()
    if (!kw) return JSON.stringify({ list: [] })
    var url = BASE + '/search/video/' + encodeURIComponent(kw) + '/'
    try {
        var res = await hgGet(url)
        var html = bodyOf(res)
        if (statusOf(res) >= 400 || !html) return JSON.stringify({ list: [], msg: 'HTTP ' + statusOf(res) })
        var cards = parseCards(html)
        return JSON.stringify({ list: cards, page: 1, pagecount: 1 })
    } catch (e) {
        return JSON.stringify({ list: [], msg: String(e).substring(0, 100) })
    }
}

/* ============================ 配置 ============================ */

function getConfig() {
    return JSON.stringify({
        ver: 1,
        title: '黄果短剧',
        site: BASE,
        tabs: [
            { name: '最新更新', ext: { path: '/newest' } },
            { name: 'AI短剧', ext: { path: '/ai-duanju' } },
            { name: 'AI漫剧', ext: { path: '/ai-manju' } },
            { name: '原创', ext: { path: '/original' } },
            { name: '推荐', ext: { path: '/recommend' } },
            { name: '热榜', ext: { path: '/ranks/hot' } },
        ],
    })
}
