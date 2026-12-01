// 자동 싱크 정렬기(lyrics-align.js) 오프라인 채점 — whisper를 다시 돌리지 않고, 사용자 PC에 저장된 들은 글자(doneWindows)와
// 사람이 맞춘 싱크 가사(알송·NetEase 등록본 = 정답 시각)를 비교한다.
//   정답 = DB 줄 시각 + 곡별 통째 밀림(맞춘 줄 차이의 중앙값 — MV 전주 길이·등록본 습관 차이)
//   잰 것: 맞춘 줄 비율, 맞춘 줄 오차 ±0.5/±1초, 전체 줄(빈 줄 채움 포함) 오차 ±1초, 맞는 가사의 판정(match/unsure/mismatch),
//          다른 곡 가사(같은 언어 곡끼리 섞음)를 넣었을 때 match로 잘못 판정하는 비율
// 사용: STORE=<사본> LYR_CACHE=<캐시> nice -n 15 node eval-align.js [--module ../../src/lib/lyrics-align.js] [--limit N] [--json out.json]
require('./http-cache');
const fs = require('fs');
const path = require('path');
const arg = (name, def) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : def; };
const STORE = process.env.STORE;
const align = require(path.resolve(arg('--module', path.join(__dirname, '../../src/lib/lyrics-align.js'))));
const ls = require('../../src/lib/lyrics-search');
const { getTokenizer } = require('../../src/lib/pronounce');
const CAL = 250; // main SYNC_CAL_MS
const LIMIT = Number(arg('--limit', 1e9));

async function dbLines(ref) {
  if (ref.source === 'alsong') {
    const c = await ls.resolveLyricCandidate({ source: 'alsong', id: ref.id, title: '', artist: '' });
    return c ? c.lines : null;
  }
  if (ref.source === 'netease') {
    try {
      const r = await fetch(`https://music.163.com/api/song/lyric?id=${ref.id}&lv=1&tv=-1`, { headers: { Referer: 'https://music.163.com/' } });
      const j = await r.json();
      return j && j.lrc && j.lrc.lyric ? ls.parseLrc(j.lrc.lyric) : null;
    } catch { return null; }
  }
  return null;
}

const median = (a) => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0; };
const langOf = (lines) => {
  const t = lines.map((l) => String(l.text).split('\n')[0]).join('');
  if (/[぀-ヿ]/.test(t)) return 'ja';
  if (/[가-힣]/.test(t)) return 'ko';
  return 'en';
};

(async () => {
  const tokenizer = await getTokenizer();
  const cacheFile = path.join(process.env.LYR_CACHE || '/tmp/lyr-cache', 'align-set.json');
  let set = null;
  try { set = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); } catch {}
  if (!set) {
    const entries = [];
    for (const f of fs.readdirSync(STORE)) {
      if (f === 'index.json') continue;
      let e; try { e = JSON.parse(fs.readFileSync(path.join(STORE, f), 'utf8')); } catch { continue; }
      if (!e.ref || !['alsong', 'netease'].includes(e.ref.source) || !e.complete || !(e.doneWindows || []).length) continue;
      if (e.ref.plain || !e.ref.sync || /^auto|rough|timeline/.test(e.ref.sync.kind)) continue;
      entries.push({ vid: f.slice(0, -5), ref: e.ref, windows: e.doneWindows });
    }
    set = [];
    let next = 0;
    await Promise.all([0, 1, 2, 3].map(async () => {
      while (next < entries.length) {
        const e = entries[next++];
        const lines = await dbLines(e.ref).catch(() => null);
        if (!lines || lines.length < 8 || lines.every((l) => !l.time)) continue;
        const dur = e.windows.reduce((m, w) => Math.max(m, w.to), 0);
        set.push({ vid: e.vid, src: e.ref.source, title: e.ref.title, lines: lines.map((l) => ({ time: l.time, text: String(l.text).split('\n')[0] })), heard: e.windows.slice().sort((a, b) => a.from - b.from).flatMap((w) => w.segs || []), dur });
      }
    }));
    set.sort((a, b) => a.vid.localeCompare(b.vid));
    fs.writeFileSync(cacheFile, JSON.stringify(set));
  }
  set = set.slice(0, LIMIT);
  const per = [];
  const t0 = Date.now();
  for (const s of set) {
    const r = align.alignLyrics(s.lines, s.heard, tokenizer, { durationMs: s.dur, heardUntil: s.dur });
    const v = align.verdict(r.score);
    const anchoredDiffs = [];
    r.anchored.forEach((ok, i) => { if (ok) anchoredDiffs.push(r.times[i] + CAL - s.lines[i].time); });
    per.push({ s, r, v, lang: langOf(s.lines), anchoredDiffs });
  }
  const alignMs = Date.now() - t0;
  // 정답 시각이 믿을 만한 곡: 맞는 가사로 판정되고 8줄 이상 맞춘 곡 — 통째 밀림은 맞춘 줄 차이의 중앙값
  // (판정은 정렬기 자신이 하므로 정렬기를 바꾸면 곡 묶음도 조금 바뀐다 — 비교는 두 정렬기가 모두 맞춘 곡끼리도 따로 본다)
  const stats = (rows) => {
    let anch = 0, lines = 0, a05 = 0, a1 = 0, all1 = 0, all2 = 0;
    for (const p of rows) {
      const off = median(p.anchoredDiffs);
      p.s.lines.forEach((l, i) => {
        lines += 1;
        const e = Math.abs(p.r.times[i] + CAL - (l.time + off));
        if (e <= 1000) all1 += 1;
        if (e <= 2000) all2 += 1;
        if (p.r.anchored[i]) { anch += 1; if (e <= 500) a05 += 1; if (e <= 1000) a1 += 1; }
      });
    }
    const pc = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);
    return { songs: rows.length, lines, anchored: pc(anch, lines), anchoredWithin05: pc(a05, anch), anchoredWithin1: pc(a1, anch), allWithin1: pc(all1, lines), allWithin2: pc(all2, lines) };
  };
  const good = per.filter((p) => p.v === 'match' && p.anchoredDiffs.length >= 8);
  const out = { alignMs, total: per.length, verdicts: {}, byLang: {}, all: stats(good) };
  for (const p of per) out.verdicts[p.v] = (out.verdicts[p.v] || 0) + 1;
  for (const lang of ['ja', 'ko', 'en']) {
    const g = per.filter((p) => p.lang === lang);
    out.byLang[lang] = { n: g.length, match: g.filter((p) => p.v === 'match').length, unsure: g.filter((p) => p.v === 'unsure').length, mismatch: g.filter((p) => p.v === 'mismatch').length, ...stats(good.filter((p) => p.lang === lang)) };
  }
  // 다른 곡 가사: 같은 언어 안에서 한 칸씩 밀어 짝짓기
  let fm = 0, fu = 0, fn = 0;
  for (const lang of ['ja', 'ko', 'en']) {
    const g = per.filter((p) => p.lang === lang);
    for (let i = 0; i < g.length; i++) {
      const other = g[(i + 7) % g.length];
      if (g.length < 2 || other === g[i]) continue;
      const r = align.alignLyrics(other.s.lines, g[i].s.heard, tokenizer, { durationMs: g[i].s.dur, heardUntil: g[i].s.dur });
      const v = align.verdict(r.score);
      fn += 1; if (v === 'match') fm += 1; if (v === 'unsure') fu += 1;
    }
  }
  out.wrongLyrics = { pairs: fn, falseMatch: fm, unsure: fu };
  if (arg('--json')) fs.writeFileSync(arg('--json'), JSON.stringify(per.map((p) => ({ vid: p.s.vid, v: p.v, prec: Math.round(p.r.score.precision * 100) / 100, anch: p.anchoredDiffs.length, off: median(p.anchoredDiffs) }))));
  console.log(JSON.stringify(out, null, 1));
})();
