/**
 * XPTV type=3 自定义源：Zenix（zenix.website）
 * 站点为 Next.js App Router 纯 SSR + TMDB 数据，播放走独立域 zenix-embed.top。
 *   列表   /movies | /tv-shows | /trending | /genre/{tmdbGenreId} | /tamil-blasters（整页一次性 SSR，无服务端分页）
 *   详情   /movie/{slug}-{tmdbId} | /tv/{slug}-{tmdbId}（剧集详情内直接列出全部季/集）
 *   播放   GET https://zenix-embed.top/api/cinemaos-extract?type=movie|tv&tmdb_id={id}[&season=&episode=]（NDJSON 流）
 *   搜索   /search?q={kw}
 * 仅依赖 JSON / $fetch（多形态兼容）/ 全局 fetch，不依赖任何 Node 专有 API。
 */
var SITE = 'https://zenix.website';
var EMBED = 'https://zenix-embed.top';
var PAGE_SIZE = 36;
var UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/* ---------------- 基础工具 ---------------- */
function toText(r) {
  if (r === null || r === undefined) return '';
  if (typeof r === 'string') return r;
  if (typeof r === 'object') {
    if (r.data !== undefined && r.data !== null) return toText(r.data);
    if (r.body !== undefined && r.body !== null) return toText(r.body);
    if (r.text !== undefined && r.text !== null) return toText(r.text);
    try { return JSON.stringify(r); } catch (e) { return ''; }
  }
  return String(r);
}
function jparse(t) {
  if (!t) return null;
  if (typeof t === 'object') return t;
  try { return JSON.parse(t); } catch (e) { return null; }
}
function race(p, ms) {
  return new Promise(function (res) {
    var done = false;
    var timer = (typeof setTimeout === 'function') ? setTimeout(function () {
      if (!done) { done = true; res(null); }
    }, ms) : null;
    var fin = function (v) {
      if (!done) {
        done = true;
        if (timer && typeof clearTimeout === 'function') clearTimeout(timer);
        res(v);
      }
    };
    try { p.then(fin, function () { fin(null); }); } catch (e) { fin(null); }
  });
}
function sleep(ms) {
  return new Promise(function (r) {
    if (typeof setTimeout === 'function') setTimeout(r, ms); else r();
  });
}
function decodeHtml(s) {
  if (!s) return '';
  return String(s)
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/&#x([0-9a-f]+);/gi, function (_, h) { try { return String.fromCharCode(parseInt(h, 16)); } catch (e) { return ''; } })
    .replace(/&#(\d+);/g, function (_, n) { try { return String.fromCharCode(parseInt(n, 10)); } catch (e) { return ''; } });
}
function stripTags(s) {
  return decodeHtml(String(s || '').replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
}
function parseExt(ext) {
  if (!ext) return {};
  if (typeof ext === 'string') {
    try { return JSON.parse(ext); } catch (e) {
      var o = {}, q = String(ext).replace(/^\?/, '');
      if (q.indexOf('=') >= 0) {
        q.split('&').forEach(function (pair) {
          var kv = pair.split('=');
          if (kv[0]) o[decodeURIComponent(kv[0])] = decodeURIComponent(kv[1] || '');
        });
      }
      return o;
    }
  }
  return ext;
}
function pad2(n) {
  n = String(n);
  return n.length < 2 ? '0' + n : n;
}

/* GET：兼容 $fetch.get(url,{headers}) / $fetch.get(url,headers) / $fetch(url,opts) / 全局 fetch */
async function httpGet(url, referer, ms, tries, accept) {
  ms = ms || 15000; tries = tries || 2;
  var headers = {
    'User-Agent': UA,
    'Accept': accept || 'text/html,application/json,*/*',
    'Accept-Language': 'en-US,en;q=0.9',
    'Referer': referer || SITE + '/'
  };
  for (var i = 0; i < tries; i++) {
    var out = '';
    var job = (async function () {
      try {
        if (typeof $fetch !== 'undefined' && $fetch) {
          try { if ($fetch.get) out = toText(await $fetch.get(url, { headers: headers })); } catch (e) { }
          if (!out) { try { if ($fetch.get) out = toText(await $fetch.get(url, headers)); } catch (e) { } }
          if (!out) { try { out = toText(await $fetch(url, { method: 'GET', headers: headers })); } catch (e) { } }
          if (!out) { try { if ($fetch.get) out = toText(await $fetch.get(url)); } catch (e) { } }
          if (!out) { try { out = toText(await $fetch(url)); } catch (e) { } }
        }
      } catch (e) { }
      if (!out && typeof fetch !== 'undefined') {
        try {
          var r = await fetch(url, { headers: headers, credentials: 'omit' });
          if (r && typeof r.text === 'function') out = await r.text();
          else out = toText(r);
        } catch (e) { }
      }
      return out;
    })();
    var t = await race(job, ms) || '';
    if (t && t.length > 2) return t;
    if (i < tries - 1) await sleep(1200);
  }
  return '';
}

/* ---------------- 配置 ---------------- */
function getConfig() {
  return {
    ver: 1,
    title: 'Zenix',
    site: SITE,
    tabs: [
      { name: '电影', ext: { k: 'list', p: '/movies' } },
      { name: '剧集', ext: { k: 'list', p: '/tv-shows' } },
      { name: '热榜', ext: { k: 'list', p: '/trending' } },
      { name: '动作', ext: { k: 'list', p: '/genre/28' } },
      { name: '科幻', ext: { k: 'list', p: '/genre/878' } },
      { name: '惊悚', ext: { k: 'list', p: '/genre/53' } },
      { name: '恐怖', ext: { k: 'list', p: '/genre/27' } },
      { name: '喜剧', ext: { k: 'list', p: '/genre/35' } },
      { name: '剧情', ext: { k: 'list', p: '/genre/18' } },
      { name: '爱情', ext: { k: 'list', p: '/genre/10749' } }
    ]
  };
}

/* ---------------- 列表解析 ---------------- */
function fixPic(u) {
  if (!u) return '';
  u = decodeHtml(String(u)).trim();
  if (!/^https?:\/\//i.test(u)) return '';
  return u.replace(/\/t\/p\/w\d+\//i, '/t/p/w500/');
}
function pickPic(seg) {
  var sm = seg.match(/srcSet="([^"]+)"/i) || seg.match(/srcset="([^"]+)"/i);
  if (sm) {
    var parts = sm[1].split(',');
    var url = (parts[0] || '').trim().split(/\s+/)[0];
    var p = fixPic(url);
    if (p) return p;
  }
  var im = seg.match(/<img[^>]+src="([^"]+)"/i);
  if (im) return fixPic(im[1]);
  return '';
}

function parseCards(html) {
  var list = [];
  if (!html) return list;
  var seen = {};
  var re = /<a([^>]*class="[^"]*pv-card[^"]*"[^>]*)>/g;
  var m;
  while ((m = re.exec(html))) {
    var tag = m[1];
    var hm = tag.match(/href="(\/(?:movie|tv)\/[^"]+)"/);
    if (!hm) continue;
    var href = decodeHtml(hm[1]);
    var t = href.indexOf('/movie/') === 0 ? 'movie' : 'tv';
    var idm = href.match(/-(\d+)$/) || href.match(/\/(\d+)$/);
    if (!idm) continue;
    var id = idm[1];
    var keyv = t + ':' + id;
    if (seen[keyv]) continue;
    seen[keyv] = 1;

    var nm = tag.match(/aria-label="([^"]*)"/);
    var name = nm ? decodeHtml(nm[1]) : '';
    var seg = html.slice(m.index + m[0].length, m.index + m[0].length + 2800);
    if (!name) {
      var tm = seg.match(/pv-cap-title">([^<]*)</);
      if (tm) name = decodeHtml(tm[1]);
    }
    if (!name) name = (t === 'movie' ? '影片 ' : '剧集 ') + id;

    var ym = seg.match(/pv-cap-year">([^<]*)</);
    var year = ym ? stripTags(ym[1]) : '';

    var pic = pickPic(seg);
    var remarks = [];
    if (year) remarks.push(year);
    remarks.push(t === 'movie' ? '电影' : '剧集');

    list.push({
      vod_id: (t === 'movie' ? 'm' : 't') + id,
      vod_name: name,
      vod_pic: pic,
      vod_remarks: remarks.join(' · '),
      ext: { k: 'det', id: id, t: t, p: href, name: name }
    });
  }
  return list;
}

function failCard(reason, tip) {
  return {
    list: [{
      vod_id: '0',
      vod_name: '⚠ ' + reason,
      vod_pic: '',
      vod_remarks: tip || '请稍后重试',
      ext: { fail: 1 }
    }]
  };
}

async function getCards(ext) {
  try {
    ext = parseExt(ext);
    if (ext.fail) return { list: [] };
    var page = parseInt(ext.page || ext.pg || 1, 10) || 1;
    if (page < 1) page = 1;
    var path = ext.p || '/movies';
    if (path.charAt(0) !== '/') path = '/' + path;

    var html = await httpGet(SITE + path, SITE + '/', 16000, 2);
    if (!html) return failCard('列表页请求失败（网络/被墙）');
    if (html.length < 3000 && /404|not found/i.test(html)) {
      if (page > 1) return { list: [] };
      return failCard('列表页 404：' + path);
    }

    var all = parseCards(html);
    if (!all.length) {
      if (page === 1) {
        await sleep(1500);
        html = await httpGet(SITE + path, SITE + '/', 16000, 1);
        all = parseCards(html);
      }
      if (!all.length) return failCard('页面无卡片（结构变更）', path);
    }

    /* 站点无服务端分页：整页一次性 SSR，这里按 36 条切页 */
    var from = (page - 1) * PAGE_SIZE;
    if (from >= all.length) return { list: [] };
    return { list: all.slice(from, from + PAGE_SIZE) };
  } catch (e) {
    return failCard('列表异常:' + (e && e.message ? String(e.message).slice(0, 36) : 'unknown'));
  }
}

/* ---------------- 分集 ---------------- */
async function getTracks(ext) {
  try { return await tracksInner(ext); }
  catch (e) {
    return { list: [{ title: '提示', tracks: [{ name: '分集异常:' + (e && e.message ? String(e.message).slice(0, 28) : ''), ext: { fail: 1 } }] }] };
  }
}

async function tracksInner(ext) {
  ext = parseExt(ext);
  if (ext.fail) return { list: [] };
  var id = String(ext.id || '').replace(/[^0-9]/g, '');
  var t = ext.t === 'tv' ? 'tv' : 'movie';
  if (!id) return { list: [] };

  if (t === 'movie') {
    return {
      list: [{
        title: '正片',
        tracks: [{ name: '正片', ext: { k: 'play', id: id, t: 'movie', season: '', episode: '' } }]
      }]
    };
  }

  var path = ext.p || '';
  if (!path || path.indexOf('/tv/') !== 0) path = '';
  var html = '';
  if (path) html = await httpGet(SITE + path, SITE + '/', 16000, 2);
  if (!html) html = await httpGet(SITE + '/tv/' + id, SITE + '/', 16000, 1);

  if (!html) {
    return {
      list: [{
        title: '提示',
        tracks: [{ name: '详情页加载失败，点击重试', ext: { k: 'retry', id: id, t: 'tv', p: path, name: ext.name || '' } }]
      }]
    };
  }

  var re = /href="\/watch\/tv\/(\d+)\/(\d+)\/(\d+)"/g;
  var mm;
  var seasons = {};
  var order = [];
  while ((mm = re.exec(html))) {
    var s = parseInt(mm[2], 10), e = parseInt(mm[3], 10);
    if (!(s >= 0) || !(e >= 1)) continue;
    if (!seasons[s]) { seasons[s] = {}; order.push(s); }
    seasons[s][e] = 1;
  }
  order.sort(function (a, b) { return a - b; });

  var groups = [];
  for (var i = 0; i < order.length; i++) {
    var s = order[i];
    var eps = Object.keys(seasons[s]).map(function (x) { return parseInt(x, 10); }).sort(function (a, b) { return a - b; });
    var tracks = [];
    for (var j = 0; j < eps.length; j++) {
      tracks.push({
        name: 'E' + pad2(eps[j]),
        ext: { k: 'play', id: id, t: 'tv', season: String(s), episode: String(eps[j]), p: path, name: ext.name || '' }
      });
    }
    groups.push({ title: '第' + s + '季 · ' + eps.length + '集', tracks: tracks });
  }

  if (groups.length) return { list: groups };

  /* 详情页没解析到分集时，至少给出第一季第一集入口，避免整页空白 */
  return {
    list: [{
      title: '提示',
      tracks: [{
        name: '未解析到分集，试播 S1E1',
        ext: { k: 'play', id: id, t: 'tv', season: '1', episode: '1', p: path, name: ext.name || '' }
      }]
    }]
  };
}

/* ---------------- 播放 ---------------- */
function rankQuality(q) {
  var s = String(q || '').toLowerCase();
  if (/2160|4k|uhd/.test(s)) return 5;
  if (/1080|fhd|full/.test(s)) return 4;
  if (/720|hd/.test(s)) return 3;
  if (/480/.test(s)) return 2;
  if (/360|sd/.test(s)) return 1;
  return 0;
}
function kindOf(url, type) {
  if (/\.m3u8(\?|$)/i.test(url)) return 'HLS';
  if (/\.mp4(\?|$)/i.test(url)) return 'MP4';
  var t = String(type || '').toLowerCase();
  return t ? t.toUpperCase() : 'VIDEO';
}

function parseNdjson(txt) {
  var out = [];
  if (!txt) return out;
  var lines = String(txt).split(/\r?\n/);
  for (var i = 0; i < lines.length; i++) {
    var l = lines[i].trim();
    if (!l || l.charAt(0) !== '{') continue;
    var j = jparse(l);
    if (!j) continue;
    var s = j.source || j;
    if (!s || !s.url) continue;
    out.push(s);
    var mr = s.mirrors;
    if (mr && mr.length) {
      for (var k = 0; k < mr.length; k++) {
        var mu = typeof mr[k] === 'string' ? mr[k] : (mr[k] && mr[k].url);
        if (mu && mu !== s.url) out.push({ url: mu, type: s.type, quality: s.quality, scraperName: s.scraperName, label: s.label, mirror: 1 });
      }
    }
  }
  return out;
}

function buildPlayUrl(ext) {
  var t = ext.t === 'tv' ? 'tv' : 'movie';
  var q = 'type=' + t + '&tmdb_id=' + encodeURIComponent(String(ext.id).replace(/[^0-9]/g, ''));
  if (t === 'tv') {
    q += '&season=' + encodeURIComponent(ext.season || '1') + '&episode=' + encodeURIComponent(ext.episode || '1');
  }
  return EMBED + '/api/cinemaos-extract?' + q;
}

async function fetchSources(ext) {
  var urls = [
    buildPlayUrl(ext),
    EMBED + '/api/stream?type=' + (ext.t === 'tv' ? 'tv' : 'movie') + '&tmdb_id=' + encodeURIComponent(ext.id) +
      (ext.t === 'tv' ? '&season=' + (ext.season || '1') + '&episode=' + (ext.episode || '1') : '') +
      '&key=k_dd6ed463ad5bbd10301e1eec',
    EMBED + '/api/vidrift-extract?type=' + (ext.t === 'tv' ? 'tv' : 'movie') + '&tmdb_id=' + encodeURIComponent(ext.id) + '&mode=client'
  ];
  for (var i = 0; i < urls.length; i++) {
    var txt = await httpGet(urls[i], EMBED + '/', 18000, i === 0 ? 2 : 1, 'application/x-ndjson,application/json,text/plain,*/*');
    if (!txt) continue;
    var srcs = [];
    if (txt.indexOf('{') === 0 && txt.indexOf('\n') < 0) {
      /* 单行 JSON（非 NDJSON）也能兼容 */
      srcs = parseNdjson(txt);
    } else {
      srcs = parseNdjson(txt);
    }
    if (srcs.length) return srcs;
    if (i === 0) await sleep(900);
  }
  return [];
}

async function getPlayinfo(ext) {
  try {
    ext = parseExt(ext);
    if (ext.fail) return { urls: [], labels: [], headers: {} };
    var id = String(ext.id || '').replace(/[^0-9]/g, '');
    if (!id) return { urls: [], labels: [], headers: {} };

    var srcs = await fetchSources(ext);
    if (!srcs.length) {
      await sleep(1400);
      srcs = await fetchSources(ext);
    }
    if (!srcs.length) return { urls: [], labels: [], headers: {} };

    var seen = {};
    var items = [];
    for (var i = 0; i < srcs.length; i++) {
      var s = srcs[i];
      var u = decodeHtml(String(s.url || '')).replace(/\\u0026/g, '&');
      if (!/^https?:\/\//i.test(u)) continue;
      if (seen[u]) continue;
      seen[u] = 1;
      var kind = kindOf(u, s.type);
      var rk = rankQuality(s.quality) + (kind === 'MP4' ? 0.5 : 0);
      var label = (s.quality || kind) + ' · ' + kind + (s.scraperName ? ' · ' + s.scraperName : '') +
        (s.label ? ' · ' + String(s.label).replace(/\s*-\s*/, ' ') : '') + (s.mirror ? ' · 镜像' : '');
      items.push({ u: u, rk: rk, label: label });
    }
    /* 中转 HLS 域当前高频不可达：只要存在 MP4 直链，就不把 HLS 塞给播放器 */
    var hasMp4 = false;
    for (var q = 0; q < items.length; q++) { if (/ · MP4 · /.test(items[q].label)) { hasMp4 = true; break; } }
    if (hasMp4) items = items.filter(function (x) { return !/ · HLS · /.test(x.label); });
    items.sort(function (a, b) { return b.rk - a.rk; });

    var urls = [], labels = [];
    var max = 12;
    for (var j = 0; j < items.length && j < max; j++) {
      urls.push(items[j].u);
      labels.push(items[j].label);
    }
    if (!urls.length) return { urls: [], labels: [], headers: {} };

    return {
      urls: urls,
      labels: labels,
      headers: {
        'User-Agent': UA,
        'Accept': '*/*'
      }
    };
  } catch (e) {
    return { urls: [], labels: [], headers: {} };
  }
}

/* ---------------- 搜索 ---------------- */
async function search(wd) {
  try {
    wd = String(wd || '').trim();
    if (!wd) return { list: [] };
    var urls = [
      SITE + '/search?q=' + encodeURIComponent(wd),
      SITE + '/search?query=' + encodeURIComponent(wd)
    ];
    for (var i = 0; i < urls.length; i++) {
      var html = await httpGet(urls[i], SITE + '/', 16000, i === 0 ? 2 : 1);
      if (!html) continue;
      var list = parseCards(html);
      if (list.length) return { list: list };
    }
    return { list: [] };
  } catch (e) {
    return { list: [] };
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { getConfig: getConfig, getCards: getCards, getTracks: getTracks, getPlayinfo: getPlayinfo, search: search };
}
