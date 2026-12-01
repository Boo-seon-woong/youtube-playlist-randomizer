// 측정 하네스용 네트워크 디스크 캐시 + 호스트별 예의(동시 4개, iTunes 분당 18회).
// require하면 globalThis.fetch와 http.request(알송 SOAP)를 감싼다 — lyrics-search.js를 require하기 전에 불러야 한다.
// 같은 요청(메서드+URL+본문)은 두 번 보내지 않는다: 같은 곡 묶음을 코드만 바꿔 여러 번 돌려도 새 검색어만 실제로 나간다.
// 캐시 위치: 환경 변수 LYR_CACHE (기본 /tmp/lyr-cache). 429·5xx·네트워크 오류는 캐시하지 않는다.
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { Readable } = require('stream');

const DIR = process.env.LYR_CACHE || '/tmp/lyr-cache';
fs.mkdirSync(DIR, { recursive: true });
const OFFLINE = process.env.LYR_OFFLINE === '1'; // 캐시에 없는 요청은 실패로(네트워크 0)
const stats = { hit: 0, miss: 0, fail: 0, failHosts: {} };

const keyOf = (method, url, body) => crypto.createHash('sha1').update(`${method} ${url}\n${body || ''}`).digest('hex');
const fileOf = (key) => path.join(DIR, key.slice(0, 2), key + '.json');
function load(key) {
  try { return JSON.parse(fs.readFileSync(fileOf(key), 'utf8')); } catch { return null; }
}
function save(key, entry) {
  fs.mkdirSync(path.dirname(fileOf(key)), { recursive: true });
  fs.writeFileSync(fileOf(key), JSON.stringify(entry));
}

// 호스트별 슬롯(동시 4개) + iTunes 간격(분당 20회 제한 — 3.4초 간격)
const slots = new Map();
const lastAt = new Map();
const MIN_GAP = { 'itunes.apple.com': 3400, 'search.yahoo.co.jp': 1500, 'duckduckgo.com': 2000, 'html.duckduckgo.com': 2000, 'www.bing.com': 1500 };
async function withHost(host, task) {
  let s = slots.get(host);
  if (!s) { s = { n: 0, q: [] }; slots.set(host, s); }
  if (s.n >= 4) await new Promise((r) => s.q.push(r));
  s.n += 1;
  try {
    const gap = MIN_GAP[host] || 0;
    if (gap) {
      const wait = (lastAt.get(host) || 0) + gap - Date.now();
      lastAt.set(host, Math.max(Date.now(), (lastAt.get(host) || 0) + gap));
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    }
    return await task();
  } finally {
    s.n -= 1;
    const next = s.q.shift();
    if (next) next();
  }
}

const realFetch = globalThis.fetch;
globalThis.fetch = async function cachedFetch(input, init = {}) {
  const url = typeof input === 'string' ? input : input.url;
  const method = (init.method || 'GET').toUpperCase();
  const body = typeof init.body === 'string' ? init.body : init.body ? String(init.body) : '';
  const key = keyOf(method, url, body);
  const hit = load(key);
  if (hit) {
    stats.hit += 1;
    return new Response(hit.body, { status: hit.status, headers: hit.headers || {} });
  }
  if (OFFLINE) { stats.fail += 1; throw new Error('offline cache miss'); }
  stats.miss += 1;
  const host = new URL(url).host;
  // 호출 쪽 타임아웃 신호는 떼고(호스트 대기열에서 기다리는 동안 끊기지 않게) 실제 전송부터 20초 — 호출 쪽이 먼저 포기해도 끝까지 받아 캐시한다
  const { signal, ...rest } = init;
  const res = await withHost(host, () => realFetch(url, { ...rest, signal: AbortSignal.timeout(20000) })).catch((e) => { stats.fail += 1; stats.failHosts[host] = (stats.failHosts[host] || 0) + 1; throw e; });
  const text = await res.text();
  const headers = {};
  const ct = res.headers.get('content-type');
  if (ct) headers['content-type'] = ct;
  const sc = res.headers.get('set-cookie');
  if (sc) headers['set-cookie'] = sc;
  if (res.status !== 429 && res.status < 500) save(key, { status: res.status, headers, body: text, url });
  return new Response(text, { status: res.status, headers });
};

// http.request — 알송 SOAP(lyrics.alsong.co.kr)만 가로챈다
const realRequest = http.request;
http.request = function cachedRequest(opts, cb) {
  if (!opts || typeof opts !== 'object' || opts.hostname !== 'lyrics.alsong.co.kr') return realRequest.apply(http, arguments);
  const req = new EventEmitter();
  let timeoutMs = 0;
  req.setTimeout = (ms) => { timeoutMs = ms; return req; };
  req.destroy = (err) => { if (err) req.emit('error', err); };
  req.end = (body) => {
    const key = keyOf('SOAP', `${opts.hostname}${opts.path}`, body);
    const reply = (status, text) => {
      const res = Readable.from([Buffer.from(text, 'utf8')]);
      res.statusCode = status;
      res.setEncoding = () => res;
      cb(res);
    };
    const hit = load(key);
    if (hit) { stats.hit += 1; setImmediate(() => reply(hit.status, hit.body)); return; }
    if (OFFLINE) { stats.fail += 1; setImmediate(() => req.emit('error', new Error('offline cache miss'))); return; }
    stats.miss += 1;
    withHost(opts.hostname, () => new Promise((resolve) => {
      const r = realRequest.call(http, opts, (res) => {
        const chunks = [];
        res.setEncoding('utf8');
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = chunks.join('');
          if (res.statusCode === 200) save(key, { status: 200, body: text });
          reply(res.statusCode, text);
          resolve();
        });
      });
      if (timeoutMs) r.setTimeout(Math.max(timeoutMs, 5000), () => r.destroy(new Error('ALSong request timeout')));
      r.on('error', (e) => { stats.fail += 1; req.emit('error', e); resolve(); });
      r.end(body);
    }));
  };
  return req;
};

module.exports = { stats, DIR };
