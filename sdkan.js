/**
 * XPTV type=3 自定义源：闪电看（www.sdkan.cc）
 * 纯 SSR 站点（苹果/飞飞 CMS 改版）：
 *   列表  /{cat}/p{n}.html、/select/{cid}-{类型}-----addtime[-{n}].html
 *   搜索  /vod-search-wd-{kw}[-p-{n}].html
 *   分集  详情页内多线路 panel + /{cat}/{id}/{sid}-{nid}.html
 *   播放  播放页 data-source-token -> POST /index.php?s=danmu-source
 *         非 m3u8 再走 /index.php?s=danmu-parse?url=
 * 仅依赖 JSON / $fetch（多形态兼容）/ 全局 fetch，不使用 Buffer/atob/TextDecoder。
 */
var SITE = 'https://www.sdkan.cc';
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
    .replace(/&#(\d+);/g, function (_, n) { try { return String.fromCharCode(parseInt(n, 10)); } catch (e) { return ''; } });
}
function stripTags(s) {
  return decodeHtml(String(s || '').replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
}
function parseExt(ext) {
  if (!ext) return {};
  if (typeof ext === 'string') {
    try { return JSON.parse(ext); } catch (e) {
      /* 兼容 k=v&k2=v2 形态 */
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

/* GET：兼容 $fetch.get(url,{headers}) / $fetch.get(url,headers) / $fetch(url,opts) / 全局 fetch */
async function httpGet(url, referer, ms, tries) {
  ms = ms || 14000; tries = tries || 2;
  var headers = {
    'User-Agent': UA,
    'Accept': 'text/html,application/json,*/*',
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
          var r = await fetch(url, { headers: headers, credentials: 'include' });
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

/* POST JSON：用于播放令牌换地址 */
async function httpPostJson(url, body, referer, ms) {
  ms = ms || 14000;
  var payload = JSON.stringify(body || {});
  var headers = {
    'User-Agent': UA,
    'Accept': 'application/json, text/plain, */*',
    'Content-Type': 'application/json',
    'X-Requested-With': 'XMLHttpRequest',
    'Origin': SITE,
    'Referer': referer || SITE + '/'
  };
  var out = '';
  var job = (async function () {
    try {
      if (typeof $fetch !== 'undefined' && $fetch) {
        try {
          if ($fetch.post) out = toText(await $fetch.post(url, { headers: headers, body: payload }));
        } catch (e) { }
        if (!out) {
          try { out = toText(await $fetch(url, { method: 'POST', headers: headers, body: payload })); } catch (e) { }
        }
        if (!out) {
          try { out = toText(await $fetch(url, { method: 'POST', headers: headers, data: payload })); } catch (e) { }
        }
      }
    } catch (e) { }
    if (!out && typeof fetch !== 'undefined') {
      try {
        var r = await fetch(url, { method: 'POST', headers: headers, body: payload, credentials: 'include' });
        if (r && typeof r.text === 'function') out = await r.text();
        else out = toText(r);
      } catch (e) { }
    }
    return out;
  })();
  return await race(job, ms) || '';
}

/* ---------------- 配置 ---------------- */
function getConfig() {
  return {
    ver: 1,
    title: '闪电看',
    site: SITE,
    tabs: [
      { name: '电影最新', ext: { k: 'py', c: 'dianying' } },
      { name: '动作片', ext: { k: 'sel', cid: 1, g: '动作片' } },
      { name: '喜剧片', ext: { k: 'sel', cid: 1, g: '喜剧片' } },
      { name: '爱情片', ext: { k: 'sel', cid: 1, g: '爱情片' } },
      { name: '科幻片', ext: { k: 'sel', cid: 1, g: '科幻片' } },
      { name: '恐怖片', ext: { k: 'sel', cid: 1, g: '恐怖片' } },
      { name: '剧情片', ext: { k: 'sel', cid: 1, g: '剧情片' } },
      { name: '动画片', ext: { k: 'sel', cid: 1, g: '动画片' } },
      { name: '战争片', ext: { k: 'sel', cid: 1, g: '战争片' } },
      { name: '剧集最新', ext: { k: 'py', c: 'dianshiju' } },
      { name: '国产剧', ext: { k: 'sel', cid: 2, g: '国产剧' } },
      { name: '欧美剧', ext: { k: 'sel', cid: 2, g: '欧美剧' } },
      { name: '韩国剧', ext: { k: 'sel', cid: 2, g: '韩国剧' } },
      { name: '日本剧', ext: { k: 'sel', cid: 2, g: '日本剧' } },
      { name: '动漫', ext: { k: 'py', c: 'dongman' } },
      { name: '综艺', ext: { k: 'py', c: 'zongyi' } }
    ]
  };
}

/* ---------------- 列表 ---------------- */
function listUrl(ext, page) {
  page = page || 1;
  if (ext.k === 'sel') {
    /* /select/{cid}-{类型}-{地区}-{年份}-{语言}-{字母}-addtime[-{page}].html */
    var g = encodeURIComponent(ext.g || '');
    /* 类型后依次为空的 地区/年份/语言/字母 筛选项，共 5 个分隔符 */
    var base = SITE + '/select/' + (ext.cid || 1) + '-' + g + '-----addtime.html';
    if (page > 1) base = base.replace(/\.html$/, '-' + page + '.html');
    return base;
  }
  var c = ext.c || 'dianying';
  if (page <= 1) return SITE + '/' + c + '/p1.html';
  return SITE + '/' + c + '/p' + page + '.html';
}

function parseCards(html) {
  var list = [];
  if (!html) return list;
  var re = /<li class="lu-card"[^>]*data-vod-id="(\d+)"[^>]*>([\s\S]*?)<\/li>/g;
  var m;
  while ((m = re.exec(html))) {
    var id = m[1], body = m[2];
    var hm = body.match(/href="\/(dianying|dianshiju|dongman|zongyi)\/\d+\.html"/);
    var cat = hm ? hm[1] : 'dianying';
    var im = body.match(/<img[^>]+src="([^"]+)"/);
    var pic = im ? decodeHtml(im[1]) : '';
    var nm = body.match(/<h3[^>]*>([\s\S]*?)<\/h3>/);
    var name = nm ? stripTags(nm[1]) : ('影片 ' + id);
    var remark = '';
    var sm = body.match(/<span class="lu-short"[^>]*>([\s\S]*?)<\/span>/);
    if (sm) remark = stripTags(sm[1]);
    if (!remark) {
      var um = body.match(/<div class="lu-cover">[\s\S]*?<span[^>]*>([\s\S]*?)<\/span>/);
      if (um) remark = stripTags(um[1]);
    }
    var score = '';
    var bm = body.match(/<b[^>]*title="豆瓣评分"[^>]*>([\s\S]*?)<\/b>/);
    if (bm) {
      var sv = stripTags(bm[1]);
      if (sv && /^\d/.test(sv)) score = '★' + sv;
    }
    if (score) remark = remark ? remark + ' · ' + score : score;
    list.push({
      vod_id: String(id),
      vod_name: name,
      vod_pic: pic,
      vod_remarks: remark,
      ext: { id: String(id), c: cat, name: name }
    });
  }
  return list;
}

function maxPagerPage(html) {
  if (!html) return 0;
  var block = html;
  var pm = html.match(/<ul class="pagination"[\s\S]*?<\/ul>/);
  if (pm) block = pm[0];
  var max = 0, m;
  var re = /(?:[\/\-p])(\d{1,4})\.html/g;
  while ((m = re.exec(block))) {
    var n = parseInt(m[1], 10);
    if (n >= 1 && n <= 2000 && n > max) max = n;
  }
  return max;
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
  try {
    ext = parseExt(ext);
    var page = parseInt(ext.page || ext.pg || 1, 10) || 1;
    if (page < 1) page = 1;
    var url = listUrl(ext, page);
    var html = await httpGet(url, SITE + '/', 14000, 2);
    if (!html) return failCard('列表请求无响应（网络被拦截？）');
    if (/404 Not Found/i.test(html) && html.length < 2000) {
      if (page > 1) return { list: [] };
      return failCard('列表地址 404');
    }
    var list = parseCards(html);

    /* 首页偶发限流/空壳：退避后整体重试一次 */
    if (!list.length && page === 1 && !/需要登录|会员专享/.test(html)) {
      await sleep(1800);
      html = await httpGet(url, SITE + '/', 14000, 2);
      list = parseCards(html);
    }

    /* 超出站点末页（站点会把超大页码钳制回最后一页） */
    var maxPage = maxPagerPage(html);
    if (maxPage && page > maxPage) return { list: [] };

    if (list.length) return { list: list };
    if (page > 1) return { list: [] };
    if (/需要登录|会员专享/.test(html)) return failCard('该分类需要登录后查看');
    return failCard('列表解析失败（页面结构可能已更新）');
  } catch (e) {
    return failCard('列表异常:' + (e && e.message ? String(e.message).slice(0, 40) : 'unknown'));
  }
}

/* ---------------- 分集 ---------------- */
function absPath(u) {
  if (!u) return '';
  u = decodeHtml(u);
  var hm = String(u).match(/^https?:\/\/[^/]+(\/[^?#]*)?/i);
  if (hm) u = hm[1] || '/';
  if (u.charAt(0) !== '/') u = '/' + u;
  return u;
}

async function getTracks(ext) {
  try { return await tracksInner(ext); }
  catch (e) {
    return {
      list: [{
        title: '提示',
        tracks: [{ name: '分集加载异常:' + (e && e.message ? String(e.message).slice(0, 30) : ''), ext: { fail: 1 } }]
      }]
    };
  }
}

async function tracksInner(ext) {
  ext = parseExt(ext);
  if (ext.fail) return { list: [] };
  var id = String(ext.id || '').replace(/[^0-9]/g, '');
  var cat = ext.c || 'dianying';
  var name = ext.name || '';
  if (!id) return { list: [] };

  var detailUrl = SITE + '/' + cat + '/' + id + '.html';
  var html = await httpGet(detailUrl, SITE + '/', 14000, 2);
  if (!html) {
    return { list: [{ title: '提示', tracks: [{ name: '详情页加载失败，点击重试', ext: { retry: 1, id: id, c: cat, name: name } }] }] };
  }
  if (/需要登录后观看|会员专享/.test(html) && !/data-source-token/.test(html)) {
    return { list: [{ title: '提示', tracks: [{ name: '该片需登录/会员，暂不支持', ext: { fail: 1 } }] }] };
  }

  /* 线路名：data-play-source="sid" -> 文本 */
  var lineNames = {};
  var btnRe = /<button[^>]*data-play-source="(\d+)"[^>]*>([\s\S]*?)<\/button>/g;
  var bm;
  while ((bm = btnRe.exec(html))) lineNames[bm[1]] = stripTags(bm[2]) || ('线路' + bm[1]);

  var groups = [];
  var usedPaths = {};

  /* 按面板起始位置切分，避免嵌套标签导致正则截断 */
  var starts = [];
  var startRe = /data-play-source-panel="(\d+)"/g;
  var sm;
  while ((sm = startRe.exec(html))) starts.push({ sid: sm[1], from: sm.index });

  for (var pi = 0; pi < starts.length; pi++) {
    var sid = starts[pi].sid;
    var from = starts[pi].from;
    var to = pi + 1 < starts.length ? starts[pi + 1].from : html.length;
    var body = html.slice(from, to);
    var tracks = [];
    var epRe = /<a[^>]+href="(\/(?:dianying|dianshiju|dongman|zongyi)\/\d+\/\d+-\d+\.html)"[^>]*>([\s\S]*?)<\/a>/g;
    var em;
    while ((em = epRe.exec(body))) {
      var path = absPath(em[1]);
      if (usedPaths[path]) continue;
      usedPaths[path] = 1;
      var epName = stripTags(em[2]) || ('第' + (tracks.length + 1) + '集');
      var pmId = path.match(/\/(\d+)-(\d+)\.html$/);
      tracks.push({ name: epName, ext: { u: path, id: id, c: cat, name: name, ep: epName, sid: pmId ? pmId[1] : sid, nid: pmId ? pmId[2] : '' } });
    }
    if (tracks.length) {
      groups.push({ title: lineNames[sid] || ('线路' + sid), tracks: tracks });
    }
  }

  /* 兜底：页面任意播放链接（电影通常只有一条） */
  if (!groups.length) {
    var any = [];
    var anyRe = /href="(\/(?:dianying|dianshiju|dongman|zongyi)\/\d+\/\d+-\d+\.html)"[^>]*>([\s\S]*?)<\/a>/g;
    var am;
    while ((am = anyRe.exec(html))) {
      var p = absPath(am[1]);
      if (usedPaths[p]) continue;
      usedPaths[p] = 1;
      var nm2 = p.match(/\/(\d+)-(\d+)\.html$/);
      any.push({ name: stripTags(am[2]) || '正片', ext: { u: p, id: id, c: cat, name: name, sid: nm2 ? nm2[1] : '', nid: nm2 ? nm2[2] : '' } });
    }
    if (any.length) groups.push({ title: '播放', tracks: any });
  }

  if (!groups.length) {
    return { list: [{ title: name || '提示', tracks: [{ name: '未解析到播放地址（可能需登录）', ext: { fail: 1 } }] }] };
  }
  return { list: groups };
}

/* ---------------- 播放 ---------------- */
async function getPlayinfo(ext) {
  try { return await playInner(ext); }
  catch (e) { return { urls: [], labels: [], headers: {} }; }
}

async function resolveOnce(pageUrl) {
  var html = await httpGet(pageUrl, SITE + '/', 14000, 1);
  if (!html) return { url: '', type: '', wall: false };
  if (/需要登录后观看|会员专享/.test(html) && !/data-source-token/.test(html)) {
    return { url: '', type: '', wall: true };
  }

  var token = '';
  var tm = html.match(/data-source-token="([^"]+)"/);
  if (tm) token = decodeHtml(tm[1]);

  var direct = '';
  var um = html.match(/data-url="([^"]*(?:m3u8|mp4)[^"]*)"/i);
  if (um) direct = decodeHtml(um[1]);

  var streamUrl = '';
  var streamType = '';

  if (token) {
    var raw = await httpPostJson(
      SITE + '/index.php?s=danmu-source',
      { token: token },
      pageUrl,
      14000
    );
    var j = jparse(raw);
    if (j && j.data && j.data.url) {
      streamUrl = decodeHtml(j.data.url);
      streamType = j.data.type || '';
    }
  }

  if (!streamUrl && direct) streamUrl = direct;

  /* 非 m3u8 直链时，站点会再走一次解析接口 */
  if (streamUrl && !/\.m3u8(\?|$)/i.test(streamUrl)) {
    var parsed = await httpGet(
      SITE + '/index.php?s=danmu-parse&url=' + encodeURIComponent(streamUrl),
      pageUrl, 14000, 1
    );
    var pj = jparse(parsed);
    if (pj && pj.data && pj.data.url) {
      streamUrl = decodeHtml(pj.data.url);
      streamType = pj.data.type || streamType;
    }
  }
  return { url: streamUrl, type: streamType, wall: false };
}

async function playInner(ext) {
  ext = parseExt(ext);
  if (ext.fail || !ext.u) return { urls: [], labels: [], headers: {} };
  var pagePath = absPath(ext.u);
  var pageUrl = SITE + pagePath;

  var r1 = await resolveOnce(pageUrl);
  var streamUrl = r1.url, streamType = r1.type;
  /* 令牌偶发失效/限流：重新拉播放页再试一次 */
  if ((!streamUrl || !/^https?:\/\//i.test(streamUrl)) && !r1.wall) {
    await sleep(1200);
    var r2 = await resolveOnce(pageUrl);
    streamUrl = r2.url || streamUrl;
    streamType = r2.type || streamType;
  }

  /* 当前线路无源：同集号自动尝试其他线路（最多 4 条） */
  if ((!streamUrl || !/^https?:\/\//i.test(streamUrl)) && ext.id && ext.c && ext.nid) {
    try {
      var detailHtml = await httpGet(SITE + '/' + ext.c + '/' + ext.id + '.html', SITE + '/', 12000, 1);
      var altRe = new RegExp('\/(?:' + ext.c + ')\/' + ext.id + '\/(\\d+)-' + ext.nid + '\\.html', 'g');
      var am2, tried = {}, n = 0;
      tried[pagePath] = 1;
      while ((am2 = altRe.exec(detailHtml)) && n < 4) {
        var ap = absPath(am2[0]);
        if (tried[ap]) continue;
        tried[ap] = 1; n++;
        var ar = await resolveOnce(SITE + ap);
        if (ar.url && /^https?:\/\//i.test(ar.url)) {
          streamUrl = ar.url; streamType = ar.type;
          pageUrl = SITE + ap;
          break;
        }
        await sleep(700);
      }
    } catch (e) { }
  }

  if (!streamUrl || !/^https?:\/\//i.test(streamUrl)) {
    return { urls: [], labels: [], headers: {} };
  }

  var kind = /\.m3u8(\?|$)/i.test(streamUrl) ? 'HLS'
    : /\.mp4(\?|$)/i.test(streamUrl) ? 'MP4'
    : (/\.flv(\?|$)/i.test(streamUrl) ? 'FLV' : (streamType || 'VIDEO'));
  var label = (ext.ep ? ext.ep + ' · ' : '') + kind;

  return {
    urls: [streamUrl],
    labels: [label],
    headers: {
      'User-Agent': UA,
      'Referer': SITE + '/',
      'Origin': SITE
    }
  };
}

/* ---------------- 搜索 ---------------- */
async function search(wd) {
  try { return await searchInner(wd); }
  catch (e) { return { list: [] }; }
}

function searchUrl(kw, page) {
  var base = SITE + '/vod-search-wd-' + encodeURIComponent(kw) + '.html';
  if (page > 1) base = base.replace(/\.html$/, '-p-' + page + '.html');
  return base;
}

async function searchInner(wd) {
  wd = String(wd || '').trim();
  if (!wd) return { list: [] };
  var html = await httpGet(searchUrl(wd, 1), SITE + '/', 14000, 2);
  if (!html) return { list: [] };
  return { list: parseCards(html) };
}
