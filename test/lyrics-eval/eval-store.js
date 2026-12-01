// 가사 검색·싱크 채점 — 정답표 대신 "사용자 PC에 기록된 들은 글자(whisper 결과)"로 판정한다.
// 사용자 프로필의 lyrics-store(읽기 전용 사본)에서 들은 글자가 있는 곡 중 playlists.json에 제목·채널·길이가 있는 곡을 골라
// findLyricsCandidates(앱과 같은 경로: 음악 카드·설명란 포함)를 돌리고, 고른 가사를 들은 글자에 정렬해:
//   OK(연속 일치 ≥ 30%) / WRONG(< 12%, 들은 글자 충분) / UNSURE / MISS(못 찾음)
// 싱크 가사는 DB 시각과 소리로 맞춘 시각의 차이(중앙값 = 통째 밀림, MAD = 줄마다 어긋남)도 잰다.
// 사용: STORE=<사본 경로> LYR_CACHE=<캐시> nice -n 15 node eval-store.js <label> [--step 2] [--from 0] [--to N] [--module path]
// 결과: store-<label>.jsonl (곡마다 한 줄, 이어 하기 가능), 끝에 요약 표.
require('./http-cache');
const fs = require('fs');
const path = require('path');
const DIR = __dirname;
const arg = (name, def) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : def; };
const label = process.argv[2] || 'run';
const STORE = process.env.STORE;
if (!STORE) { console.error('STORE=<lyrics-store 사본 경로> 필요'); process.exit(1); }
const ls = require(path.resolve(arg('--module', path.join(DIR, '../../src/lib/lyrics-search.js'))));
const { alignLyrics, verdict } = require('../../src/lib/lyrics-align');
const { getTokenizer } = require('../../src/lib/pronounce');
const { musicCard } = require('./yt-card');

const OUT = path.join(DIR, `store-${label}.jsonl`);
const step = Number(arg('--step', 2));
const from = Number(arg('--from', 0));
const to = Number(arg('--to', 1e9));

function evalSet() {
  const pl = JSON.parse(fs.readFileSync(path.join(DIR, 'playlists.json'), 'utf8'));
  const out = [];
  const seen = new Set();
  for (const c of pl) {
    if (seen.has(c.id)) continue;
    seen.add(c.id);
    let e = null;
    try { e = JSON.parse(fs.readFileSync(path.join(STORE, `${c.id}.json`), 'utf8')); } catch { continue; }
    if (!e.doneWindows || !e.doneWindows.length) continue;
    out.push({ ...c, store: e });
  }
  return out;
}

const heardOf = (e) => e.doneWindows.slice().sort((a, b) => a.from - b.from).flatMap((w) => w.segs || []);
function heardLang(heard) {
  const t = heard.map((s) => s.text).join('');
  const kana = (t.match(/[぀-ヿ]/g) || []).length;
  const han = (t.match(/[一-鿿]/g) || []).length;
  const hangul = (t.match(/[가-힣]/g) || []).length;
  const latin = (t.match(/[a-z]/gi) || []).length;
  const total = kana + han + hangul + latin / 3;
  if (total < 60) return 'few'; // 연주곡·인식 실패
  if (kana + han >= hangul && kana + han >= latin / 3) return kana > 0 ? 'ja' : 'zh';
  if (hangul >= latin / 3) return 'ko';
  return 'en';
}

// 정렬 판정 + 싱크 가사의 시각 비교(앱 timedFromResult와 같은 계산; SYNC_CAL_MS 250)
function judge(cand, heard, tokenizer, durationMs) {
  const r = alignLyrics(cand.lines || [], heard, tokenizer, { durationMs, heardUntil: durationMs });
  const v = verdict(r.score);
  const out = { verdict: v, precision: Math.round(r.score.precision * 100) / 100, heardChars: r.score.heard };
  if (!cand.plain && v === 'match') {
    const diffs = [];
    r.anchored.forEach((ok, i) => { if (ok && cand.lines[i]) diffs.push(r.times[i] + 250 - cand.lines[i].time); });
    if (diffs.length >= 5) {
      const s = diffs.slice().sort((a, b) => a - b);
      const med = s[s.length >> 1];
      const dev = diffs.map((d) => Math.abs(d - med)).sort((a, b) => a - b);
      out.offsetMs = Math.round(med);
      out.madMs = Math.round(dev[dev.length >> 1]);
      out.within1s = Math.round((diffs.filter((d) => Math.abs(d) <= 1000).length / diffs.length) * 100) / 100;
    }
  }
  return out;
}

(async () => {
  const tokenizer = await getTokenizer();
  const all = evalSet();
  const done = new Set(fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).id) : []);
  const todo = all.filter((c, i) => i >= from && i < to && i % step === 0 && !done.has(c.id));
  console.error(`평가 대상 ${all.length}곡 중 이번 ${todo.length}곡`);
  let next = 0;
  await Promise.all([0, 1].map(async () => {
    while (next < todo.length) {
      const c = todo[next++];
      const t0 = Date.now();
      const card = musicCard(c.id);
      let found = null;
      try {
        found = await ls.findLyricsCandidates(c.title, c.channel, c.duration * 1000, {
          musicInfo: card.then((i) => (i && i.title ? i : null)), description: card.then((i) => (i && i.description) || ''), videoId: c.id,
        });
      } catch (err) { found = { best: null, error: String(err && err.message) }; }
      const best = found && found.best;
      const heard = heardOf(c.store);
      const row = {
        id: c.id, title: c.title, channel: c.channel, duration: c.duration, ms: Date.now() - t0, lang: heardLang(heard),
        found: !!best, source: best ? best.source : '', plain: !!(best && best.plain), timeline: !!(best && best.timeline), ko: !!(best && best.hasKorean),
        gotTitle: best ? best.title : '', gotArtist: best ? best.artist : '', lyricDur: best ? best.duration || 0 : 0,
        storeRef: c.store.ref ? `${c.store.ref.source}:${c.store.ref.id}` : (c.store.data && c.store.data.notFound ? 'notFound' : ''),
        storeKind: c.store.ref && c.store.ref.sync ? c.store.ref.sync.kind : '',
        storePrec: c.store.ref && c.store.ref.sync ? c.store.ref.sync.precision : null,
        gotRef: best ? `${best.source}:${best.id}` : '',
        artistScore: best && best.match ? best.match.artist : null,
      };
      if (best && !best.timeline) Object.assign(row, judge(best, heard, tokenizer, c.duration * 1000));
      // 다른 후보 중 소리와 맞는 싱크 가사가 있었는지(텍스트 가사를 골랐는데 싱크가 있었던 경우 등)
      const alts = (found && found.alternatives) || [];
      row.altMatch = alts.filter((a) => !a.timeline).map((a) => ({ s: a.source, plain: !!a.plain, ...judge(a, heard, tokenizer, c.duration * 1000) }))
        .filter((a) => a.verdict === 'match').map((a) => `${a.s}${a.plain ? '(plain)' : ''}:${a.precision}`);
      fs.appendFileSync(OUT, JSON.stringify(row) + '\n');
    }
  }));
  summarize(OUT);
  console.error('cache', JSON.stringify(require('./http-cache').stats));
})();

function summarize(file) {
  const rows = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const groups = { all: rows };
  for (const r of rows) (groups[r.lang] = groups[r.lang] || []).push(r);
  const pct = (a, b) => (b ? `${Math.round((a / b) * 100)}%` : '-');
  console.log(`\n[${label}] lang  n   found  OK  WRONG  UNSURE  MISS  synced plain  timeline | offset≥0.5s  mad>1.5s`);
  for (const [k, g] of Object.entries(groups)) {
    const n = g.length;
    const found = g.filter((r) => r.found).length;
    const ok = g.filter((r) => r.verdict === 'match' || r.timeline).length;
    const wrong = g.filter((r) => r.verdict === 'mismatch').length;
    const unsure = g.filter((r) => r.found && !r.timeline && r.verdict === 'unsure').length;
    const synced = g.filter((r) => r.found && !r.plain).length;
    const plain = g.filter((r) => r.plain).length;
    const tl = g.filter((r) => r.timeline).length;
    const off = g.filter((r) => r.offsetMs != null && Math.abs(r.offsetMs) >= 500).length;
    const mad = g.filter((r) => r.madMs != null && r.madMs > 1500).length;
    console.log(`${k.padEnd(5)} ${String(n).padStart(4)} ${String(found).padStart(5)} ${String(ok).padStart(4)} ${String(wrong).padStart(5)} ${String(unsure).padStart(6)} ${String(n - found).padStart(5)} ${String(synced).padStart(6)} ${String(plain).padStart(5)} ${String(tl).padStart(8)} | ${off}/${g.filter((r) => r.offsetMs != null).length}  ${mad}   (OK ${pct(ok, n)})`);
  }
}
module.exports = { summarize };
