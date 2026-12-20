/**
 * XPTV type=3 自定义源：Nflix（nflixtv.cc）
 * 数据：站点自建 TMDB 代理 /api/tmdb/*；播放：站点 lane 接口 /api/<lane>-direct/api/v1/play
 */
var SITE = 'https://nflixtv.cc';
var IMG = 'https://image.tmdb.org/t/p/w500';
var IMG2 = 'https://image.tmdb.org/t/p/w780';
var UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
var LANES = ['vseeboxv6', 'nflix', 'elite', 'tiktok-cdn'];

/* ---------------- 工具 ---------------- */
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
function race(p, ms) {
  return new Promise(function (res) {
    var done = false;
    var t = (typeof setTimeout === 'function') ? setTimeout(function () { if (!done) { done = true; res(null); } }, ms) : null;
    var fin = function (v) { if (!done) { done = true; if (t && typeof clearTimeout === 'function') clearTimeout(t); res(v); } };
    try { p.then(fin, function () { fin(null); }); } catch (e) { fin(null); }
  });
}
async function req(url, ms, tries) {
  ms = ms || 12000; tries = tries || 2;
  var headers = { 'User-Agent': UA, 'Accept': 'application/json, text/plain, */*', 'Referer': SITE + '/' };
  for (var i = 0; i < tries; i++) {
    var job = (async function () {
      var out = '';
      try {
        if (typeof $fetch !== 'undefined' && $fetch) {
          try { if ($fetch.get) out = toText(await $fetch.get(url, { headers: headers })); } catch (e) { }
          if (!out) { try { if ($fetch.get) out = toText(await $fetch.get(url, headers)); } catch (e) { } }
          if (!out) { try { out = toText(await $fetch(url, { method: 'GET', headers: headers })); } catch (e) { } }
          if (!out) { try { out = toText(await $fetch({ url: url, method: 'GET', headers: headers })); } catch (e) { } }
        }
      } catch (e) { }
      if (!out && typeof fetch !== 'undefined') {
        try {
          var r = await fetch(url, { headers: headers });
          if (r && typeof r.text === 'function') out = await r.text();
          else out = toText(r);
        } catch (e) { }
      }
      return out;
    })();
    var t = await race(job, ms) || '';
    if (t && t.length > 2) return t;
  }
  return '';
}
function sleep(ms) {
  return new Promise(function (r) { if (typeof setTimeout === 'function') setTimeout(r, ms); else r(); });
}
function jparse(t) {
  if (!t) return null;
  var s = String(t).replace(/^\uFEFF/, '').trim();
  try { return JSON.parse(s); } catch (e) { }
  var a = s.search(/[\[{]/);
  if (a >= 0) { for (var i = s.length; i > a; i--) { try { return JSON.parse(s.slice(a, i)); } catch (e) { } } }
  return null;
}
async function jget(url, ms) { return jparse(await req(url, ms, 2)); }

function esc(s) { return String(s === null || s === undefined ? '' : s).replace(/\s+/g, ' ').trim(); }
function parseExt(ext) {
  if (!ext) return {};
  if (typeof ext === 'string') { try { return JSON.parse(ext); } catch (e) { return {}; } }
  return ext;
}
function pic(p) { return p ? (String(p).charAt(0) === '/' ? IMG + p : String(p)) : ''; }
function yearOf(o) { var d = o.release_date || o.first_air_date || o.air_date || ''; return d ? String(d).slice(0, 4) : ''; }
function rateOf(o) { var v = Number(o.vote_average || 0); return v > 0 ? '★' + v.toFixed(1) : ''; }

/* ---------------- 配置 ---------------- */
function getConfig() {
  return {
    ver: 1,
    title: 'Nflix',
    site: SITE,
    tabs: [
      { name: '电影热门', ext: { k: 'mp' } },
      { name: '剧集热门', ext: { k: 'tp' } },
      { name: '本周热榜', ext: { k: 'tr' } },
      { name: '高分电影', ext: { k: 'top' } },
      { name: '动作', ext: { k: 'gm', g: 28 } },
      { name: '喜剧', ext: { k: 'gm', g: 35 } },
      { name: '动画', ext: { k: 'gm', g: 16 } },
      { name: '恐怖', ext: { k: 'gm', g: 27 } },
      { name: '科幻', ext: { k: 'gm', g: 878 } },
      { name: '爱情', ext: { k: 'gm', g: 10749 } },
      { name: '纪录片', ext: { k: 'gm', g: 99 } },
      { name: '剧集·悬疑', ext: { k: 'gt', g: 9648 } }
    ]
  };
}

/* ---------------- 列表 ---------------- */
function listPath(k, g, page) {
  k = k || 'mp';
  if (k === 'mp') return '/api/tmdb/movie/popular?page=' + page;
  if (k === 'tp') return '/api/tmdb/tv/popular?page=' + page;
  if (k === 'tr') return '/api/tmdb/trending/all/week?page=' + page;
  if (k === 'top') return '/api/tmdb/movie/top_rated?page=' + page;
  if (k === 'gt') return '/api/tmdb/discover/tv?with_genres=' + (g || 18) + '&sort_by=popularity.desc&page=' + page;
  return '/api/tmdb/discover/movie?with_genres=' + (g || 28) + '&sort_by=popularity.desc&page=' + page;
}
function typeOf(k, it) {
  if (it && it.media_type === 'tv') return 'tv';
  if (it && it.media_type === 'movie') return 'movie';
  return (String(k || '').charAt(0) === 't' || k === 'gt') ? 'tv' : 'movie';
}
function cardsOf(k, arr) {
  var list = [];
  for (var i = 0; i < arr.length; i++) {
    var it = arr[i]; if (!it || !it.id) continue;
    var type = typeOf(k, it);
    var name = esc(it.title || it.name || it.original_title || it.original_name || ('TMDB ' + it.id));
    var y = yearOf(it), r = rateOf(it);
    var re = [y, r].filter(Boolean).join(' · ');
    if (type === 'tv') re = (re ? re + ' · ' : '') + '剧集';
    list.push({
      vod_id: String(it.id) + '@' + type,
      vod_name: name,
      vod_pic: pic(it.poster_path) || (it.backdrop_path ? IMG2 + it.backdrop_path : ''),
      vod_remarks: re,
      ext: { id: String(it.id), type: type, name: name, year: y }
    });
  }
  return list;
}
function failCard(reason) {
  return {
    list: [{
      vod_id: '0',
      vod_name: '⚠ ' + reason,
      vod_pic: '',
      vod_remarks: '请稍后重试',
      ext: { fail: 1 }
    }]
  };
}

async function getCards(ext) {
  ext = parseExt(ext);
  var page = parseInt(ext.page || ext.pg || 1, 10) || 1;
  if (page < 1) page = 1;
  if (page > 500) return { list: [] }; /* TMDB 上限 */
  var k = ext.k || 'mp', g = ext.g || 0;

  var d = await jget(SITE + listPath(k, g, page), 14000);
  var arr = d && d.results;
  if (Array.isArray(arr) && arr.length) {
    var list = cardsOf(k, arr);
    if (list.length) return { list: list };
  }
  if (Array.isArray(arr) && !arr.length) return { list: [] };
  if (page > 1) return { list: [] };
  return failCard('列表加载失败');
}

/* ---------------- 详情 / 分集 ---------------- */
async function getTracks(ext) {
  ext = parseExt(ext);
  if (ext.fail) return { list: [{ title: '提示', tracks: [{ name: '列表获取失败，请返回重试', ext: { fail: 1 } }] }] };
  var id = String(ext.id || '').replace(/[^0-9]/g, '');
  if (!id) return { list: [] };
  var type = ext.type === 'tv' ? 'tv' : 'movie';
  var title = ext.name || ('TMDB ' + id);

  if (type === 'movie') {
    return {
      list: [{
        title: title,
        tracks: [{ name: '正片', ext: { id: id, type: 'movie', name: title, year: ext.year || '' } }]
      }]
    };
  }

  var d = await jget(SITE + '/api/tmdb/tv/' + id, 14000);
  var seasons = (d && d.seasons) || [];
  var nums = [];
  for (var i = 0; i < seasons.length; i++) {
    var sn = parseInt(seasons[i].season_number, 10);
    if (sn > 0 && seasons[i].episode_count) nums.push(sn);
  }
  nums.sort(function (a, b) { return a - b; });
  if (!nums.length) nums = [1];
  if (nums.length > 8) nums = nums.slice(0, 8);

  var tasks = [];
  for (var j = 0; j < nums.length; j++) {
    (function (sn) {
      tasks.push((async function () {
        var sd = await jget(SITE + '/api/tmdb/tv/' + id + '/season/' + sn, 14000);
        return { sn: sn, eps: (sd && sd.episodes) || [] };
      })());
    })(nums[j]);
  }
  var got = await Promise.all(tasks);
  got.sort(function (a, b) { return a.sn - b.sn; });

  var out = [];
  for (var m = 0; m < got.length; m++) {
    var eps = got[m].eps, tracks = [];
    for (var n = 0; n < eps.length; n++) {
      var ep = eps[n];
      if (!ep || !ep.episode_number) continue;
      var en = parseInt(ep.episode_number, 10);
      tracks.push({
        name: 'S' + got[m].sn + 'E' + en + ' ' + esc(ep.name || ''),
        ext: {
          id: id, type: 'tv', season: String(got[m].sn), episode: String(en),
          name: title, year: ext.year || ''
        }
      });
    }
    if (tracks.length) out.push({ title: '第 ' + got[m].sn + ' 季', tracks: tracks });
  }
  if (!out.length) {
    return {
      list: [{
        title: title,
        tracks: [{ name: '⚠ 分集加载失败，请重试', ext: { fail: 1 } }]
      }]
    };
  }
  return { list: out };
}

/* ---------------- 播放 ---------------- */
async function lease(id) {
  var d = await jget(SITE + '/api/play-lease?id=' + encodeURIComponent(id), 12000);
  return (d && d.token) || '';
}

async function lanePlay(lane, q, tok) {
  var url = SITE + '/api/' + lane + '-direct/api/v1/play?' + q;
  var headers = {
    'User-Agent': UA, 'Accept': 'application/json, text/plain, */*',
    'Origin': SITE, 'Referer': SITE + '/rift-player/player-shell.html',
    'X-Nflix-Play': '1'
  };
  if (tok) headers['X-Nflix-Lease'] = tok;
  var out = '';
  var job = (async function () {
    try {
      if (typeof $fetch !== 'undefined' && $fetch) {
        try { if ($fetch.get) out = toText(await $fetch.get(url, { headers: headers })); } catch (e) { }
        if (!out) { try { out = toText(await $fetch(url, { method: 'GET', headers: headers })); } catch (e) { } }
      }
    } catch (e) { }
    if (!out && typeof fetch !== 'undefined') {
      try {
        var r = await fetch(url, { headers: headers });
        if (r && typeof r.text === 'function') out = await r.text(); else out = toText(r);
      } catch (e) { }
    }
    return out;
  })();
  var t = await race(job, 20000) || '';
  var j = jparse(t);
  if (!j && /busy|rate|limit/i.test(t)) {
    /* 后端限流时退避重试一次 */
    await sleep(1500);
    var t2 = await race((async function () {
      var o2 = '';
      try {
        if (typeof $fetch !== 'undefined' && $fetch && $fetch.get) o2 = toText(await $fetch.get(url, { headers: headers }));
      } catch (e) { }
      if (!o2 && typeof fetch !== 'undefined') {
        try { var r2 = await fetch(url, { headers: headers }); o2 = (r2 && typeof r2.text === 'function') ? await r2.text() : toText(r2); } catch (e) { }
      }
      return o2;
    })(), 20000) || '';
    j = jparse(t2);
  }
  return j;
}

async function getPlayinfo(ext) {
  ext = parseExt(ext);
  if (ext.fail) return { urls: [], headers: {} };
  var id = String(ext.id || '').replace(/[^0-9]/g, '');
  if (!id) return { urls: [], headers: {} };
  var type = ext.type === 'tv' ? 'tv' : 'movie';

  var tok = await lease(id);
  var q = 'id=' + encodeURIComponent(id) + '&type=' + type;
  if (type === 'tv') {
    q += '&season=' + encodeURIComponent(ext.season || '1') + '&episode=' + encodeURIComponent(ext.episode || '1');
  }
  var title = ext.name || '';
  if (title) q += '&title=' + encodeURIComponent(title);
  if (ext.year) q += '&year=' + encodeURIComponent(ext.year);

  function hasUrl(list) {
    for (var z = 0; z < list.length; z++) {
      var dd = list[z];
      if (dd && dd.ok !== false && (dd.url || dd.hlsUrl || dd.directUrl)) return true;
    }
    return false;
  }

  /* 分组尝试：先 HLS 两条，再文件类两条，最后强制刷新重试一次，减少后端限流 */
  var res = await Promise.all([lanePlay('vseeboxv6', q, tok), lanePlay('nflix', q, tok)]);
  if (!hasUrl(res)) {
    var r2 = await Promise.all([lanePlay('elite', q, tok), lanePlay('tiktok-cdn', q, tok)]);
    res = res.concat(r2);
  }
  if (!hasUrl(res)) {
    var r3 = await lanePlay('vseeboxv6', q + '&refresh=1', tok);
    res = res.concat([r3]);
  }

  var urls = [], labels = [], seen = {};
  for (var j = 0; j < res.length; j++) {
    var d = res[j];
    if (!d || d.ok === false) continue;
    var u = d.url || d.hlsUrl || d.directUrl;
    if (!u || !/^https?:\/\//.test(u)) continue;
    if (seen[u]) continue;
    seen[u] = 1;
    var laneName = { vseeboxv6: 'VseeBox', nflix: 'Nflx', elite: 'Elite', 'tiktok-cdn': 'TikTok' }[LANES[j]] || LANES[j];
    var qq = String(d.quality || '').replace(/\s+/g, '');
    var kind = (d.type || d.kind || '').toLowerCase();
    if (kind === 'hls' || /\.m3u8/i.test(u)) kind = 'HLS';
    else if (/\.mpd/i.test(u)) kind = 'DASH';
    else if (/\.mkv/i.test(u)) kind = 'MKV';
    else kind = 'MP4';
    var lab = laneName + (qq ? ' ' + qq : '') + ' · ' + kind;
    urls.push(u); labels.push(lab);
  }
  /* 第一优先 m3u8/mp4，DASH 放最后 */
  var order = [];
  for (var k1 = 0; k1 < urls.length; k1++) order.push(k1);
  order.sort(function (a, b) {
    var s = function (u) { return /\.mpd/i.test(u) ? 2 : (/\.mkv/i.test(u) ? 1 : 0); };
    return s(urls[a]) - s(urls[b]);
  });
  var U = [], L = [];
  for (var k2 = 0; k2 < order.length; k2++) { U.push(urls[order[k2]]); L.push(labels[order[k2]]); }

  var headers = { 'User-Agent': UA, 'Referer': SITE + '/', 'Origin': SITE, 'X-Nflix-Play': '1' };
  if (tok) headers['X-Nflix-Lease'] = tok;
  return { urls: U, labels: L, headers: headers };
}

/* ---------------- 搜索 ---------------- */
async function search(wd) {
  wd = String(wd || '').trim();
  if (!wd) return { list: [] };
  var d = await jget(SITE + '/api/tmdb/search/multi?query=' + encodeURIComponent(wd) + '&page=1', 14000);
  var arr = (d && d.results) || [];
  var list = [];
  for (var i = 0; i < arr.length; i++) {
    var it = arr[i];
    if (!it || !it.id) continue;
    if (it.media_type && it.media_type !== 'movie' && it.media_type !== 'tv') continue;
    var one = cardsOf(it.media_type === 'tv' ? 'tp' : 'mp', [it]);
    if (one.length) list.push(one[0]);
  }
  return { list: list };
}
