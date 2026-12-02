// 가사가 정해질 때(검색·캐시·저장본·직접 선택) 1차 싱크·자동 싱크 등록, 자동 싱크 결과 반영
const L = require('./state');
const { SYNC_CAL_MS, syncMeta, syncEngine, setSyncResultHandler, syncLang, withTimes, prepareLyrics, candidateOf, sameBody } = require('./sync');
const { requestAnalysis, forgetAnalysis, updateCapture } = require('./capture');
const { saveLyricsToStore } = require('./persist');
const { augmentForeignLyrics } = require('./foreign');
const { sendLyricsToWindow } = require('./window');

// 가사가 정해질 때마다(검색 결과·캐시·저장본·직접 선택) — 1차 싱크 적용 + 자동 싱크 대상 등록
function activateLyrics(key, data, opts = {}) {
  const vid = key.startsWith('id:') ? key.slice(3) : '';
  const prepared = prepareLyrics(data, L.state.duration);
  if (!vid || !prepared || prepared.unavailable || !(prepared.lines || []).length) {
    syncEngine.setCurrent(vid, null);
    updateCapture();
    return prepared;
  }
  let meta = syncMeta.get(vid);
  if (!meta || opts.reset) {
    const alt = L.searchAlternatives.get(key) || {};
    const candidates = [candidateOf(prepared)];
    for (const c of alt.alternatives || []) { const cc = candidateOf(c); if (!candidates.some((x) => sameBody(x, cc))) candidates.push(cc); }
    meta = {
      candidates, chosen: 0, userSelected: !!opts.userSelected, extras: alt.extras || null, extrasMerged: !alt.extras,
      doneWindows: (meta && meta.doneWindows) || opts.doneWindows || [], complete: !!opts.complete, fromStore: !!opts.fromStore, lastSaveAt: 0,
    };
    syncMeta.delete(vid);
    syncMeta.set(vid, meta);
    // 오래 틀어 두면 곡마다 쌓이므로 최근 200곡만 (Map은 넣은 순서 — 지금 곡·엔진이 붙잡은 곡은 남긴다)
    for (const old of syncMeta.keys()) {
      if (syncMeta.size <= 200) break;
      if (old !== vid && !syncEngine.videos.has(old)) syncMeta.delete(old);
    }
    if (!opts.fromStore) saveLyricsToStore(vid, prepared, false, true);
  }
  // 설명란 타임라인은 적힌 시각이 곧 싱크 — 소리로 맞추지 않는다(노래 가사가 아니라 맞지도 않고 연산만 든다)
  if (L.settings.autoSync && L.asrReady && !meta.complete && !prepared.timeline) {
    syncEngine.setCurrent(vid, { durationMs: L.state.duration, lang: syncLang(meta.candidates, meta.chosen), candidates: meta.candidates, doneWindows: meta.doneWindows });
    requestAnalysis(vid, 'current');
  } else {
    syncEngine.setCurrent(vid, null);
  }
  updateCapture();
  return prepared;
}

// 한 후보의 정렬 결과 → 표시할 가사(보강 전)
function timedFromResult(cand, result, r) {
  const info = { progress: r.progress, complete: r.complete, verdict: result.verdict, precision: Math.round(result.score.precision * 100) / 100 };
  if (cand.origin === 'text') {
    // 소리와 확실히 안 맞는 텍스트 가사(번역·다른 곡)에 정렬 시각을 입히면 엉터리 싱크가 된다 — 대략 싱크(같은 간격) 그대로 둔다
    if (result.verdict === 'mismatch') return { ...cand, plain: false, origin: 'text', sync: { kind: 'rough', ...info } };
    const times = result.times.map((t) => t + SYNC_CAL_MS);
    return { ...withTimes(cand, times), plain: false, origin: 'text', sync: { kind: r.complete ? 'auto' : 'auto-partial', ...info } };
  }
  const base = { ...cand, plain: false, origin: 'synced' };
  if (result.verdict !== 'match') return { ...base, sync: { kind: 'db', ...info } };
  // 싱크 가사의 시각과 소리로 맞춘 시각의 차이 — 통째로 밀려 있으면(차이가 고르면) 그만큼 옮긴다
  const diffs = [];
  result.anchored.forEach((ok, i) => { if (ok && cand.lines[i]) diffs.push(result.times[i] + SYNC_CAL_MS - cand.lines[i].time); });
  if (diffs.length < 5) return { ...base, sync: { kind: 'db-verified', ...info } };
  const sorted = diffs.slice().sort((a, b) => a - b);
  const med = sorted[sorted.length >> 1];
  const dev = diffs.map((d) => Math.abs(d - med)).sort((a, b) => a - b);
  const mad = dev[dev.length >> 1];
  if (mad > 1500 && diffs.length >= cand.lines.length * 0.4) {
    // 줄마다 제각각 어긋난 싱크(다른 버전·엉터리 등록본) — 소리로 맞춘 시각을 쓴다
    const times = result.times.map((t) => t + SYNC_CAL_MS);
    return { ...withTimes(base, times), sync: { kind: r.complete ? 'auto' : 'auto-partial', ...info, replacedDb: true } };
  }
  if (Math.abs(med) >= 500 && mad <= 700) {
    return { ...withTimes(base, cand.lines.map((l) => l.time + med)), sync: { kind: 'db-shifted', shiftMs: Math.round(med), ...info } };
  }
  return { ...base, sync: { kind: 'db-verified', ...info } };
}

function applySyncResult(vid, r) {
  const meta = syncMeta.get(vid);
  if (!meta || !Array.isArray(r.results) || r.results.length !== meta.candidates.length) return; // 그새 후보가 바뀜
  meta.doneWindows = r.doneWindows;
  meta.complete = r.complete;
  let chosen = meta.chosen;
  const cur = r.results[chosen];
  if (!meta.userSelected) {
    let best = -1;
    let bestP = -1;
    r.results.forEach((x, i) => { if (i !== chosen && x.verdict === 'match' && x.score.precision > bestP) { best = i; bestP = x.score.precision; } });
    if (best >= 0 && (cur.verdict === 'mismatch' || (cur.verdict === 'unsure' && bestP >= cur.score.precision + 0.25))) chosen = best;
  }
  // 지금 가사가 소리와 안 맞으면 느린 출처(utaten·Genius) 후보까지 더해 다시 맞춰 본다
  if (r.results[chosen].verdict === 'mismatch' && !meta.extrasMerged && meta.extras) {
    meta.extrasMerged = true;
    Promise.resolve(typeof meta.extras === 'function' ? meta.extras() : meta.extras).then((list) => {
      const fresh = (list || []).map(candidateOf).filter((c) => !meta.candidates.some((x) => sameBody(x, c)));
      if (fresh.length && syncMeta.get(vid) === meta) { meta.candidates.push(...fresh); syncEngine.setCandidates(vid, meta.candidates); }
    }).catch(() => {});
  }
  const switched = chosen !== meta.chosen;
  meta.chosen = chosen;
  const cand = meta.candidates[chosen];
  const res = r.results[chosen];
  // 소리와 확실히 안 맞고(들은 글자 충분, 연속 일치 5% 미만) 대안도 없으면 틀린 가사를 보여 주지 않는다
  const strongMismatch = res.verdict === 'mismatch' && res.score.heard >= 400 && res.score.precision < 0.05
    && cand.source !== 'desc' && !meta.userSelected && meta.extrasMerged;
  const timed = strongMismatch ? { unavailable: true, mismatch: true, lines: [] } : timedFromResult(cand, res, r);
  const key = `id:${vid}`;
  const cached = L.cache.get(key);
  let display = timed;
  if (!timed.unavailable && !switched && cached && cached.baseLines && cached.baseLines.length === timed.lines.length
    && cached.source === timed.source && String(cached.id) === String(timed.id)) {
    // 발음·번역 줄은 그대로 두고 시각만 바꾼다
    display = { ...cached, sync: timed.sync, origin: timed.origin, plain: false, lines: cached.lines.map((l, i) => ({ ...l, time: timed.lines[i].time })), baseLines: timed.lines };
  }
  if (meta.fromStore) display = { ...display, fromStore: true };
  L.cache.set(key, display);
  if (key === L.key) { L.data = display; sendLyricsToWindow(); }
  if (!display.unavailable && (switched || !display.augmented)) augmentForeignLyrics(key, display);
  saveLyricsToStore(vid, timed, r.complete);
  updateCapture();
}

setSyncResultHandler(applySyncResult);

// 사용자가 "가사 삭제" — 저장본·캐시를 지우고 이번 실행에서는 다시 찾지 않는다(다시 찾기로 찾을 수 있다)
function deleteCurrentLyrics() {
  const vid = L.state.id;
  if (!vid || !L.key) return false;
  if (L.store) L.store.remove(vid);
  syncEngine.drop(vid);
  syncMeta.delete(vid);
  L.searchAlternatives.delete(L.key);
  const data = { unavailable: true, deleted: true, lines: [] };
  L.cache.set(L.key, data);
  L.data = data;
  sendLyricsToWindow();
  updateCapture();
  return true;
}

// 사용자가 "싱크 다시 맞추기" — 가사(지금 보이는 것)는 그대로 두고, 들은 소리·맞춘 시각만 버리고 처음부터 다시 듣는다.
// '다시 찾기'는 가사까지 새로 찾는다. 텍스트 가사는 같은 간격(대략)부터, 싱크 가사는 출처 시각부터 다시 맞춘다.
// 고른 가사로 고정(userSelected) — 다시 맞추는 동안 다른 후보로 바꾸지 않는다.
function resyncCurrentLyrics() {
  const vid = L.state.id;
  const key = L.key;
  const cur = L.data;
  if (!vid || !key || !cur || cur.unavailable || cur.timeline || !(cur.lines || []).length) return { ok: false, reason: 'none' };
  if (!L.settings.autoSync || !L.asrReady) return { ok: false, reason: 'off' };
  const meta = syncMeta.get(vid);
  const base = (meta && meta.candidates[meta.chosen]) || candidateOf(cur);
  const { sync, roughFor, ...rest } = base;
  const data = base.origin === 'text' ? { ...rest, plain: true } : { ...rest, origin: 'synced', sync: { kind: 'db' } };
  syncEngine.drop(vid);
  syncMeta.delete(vid);
  forgetAnalysis(vid);
  const display = activateLyrics(key, data, { reset: true, userSelected: true });
  L.data = display;
  L.cache.set(key, display);
  sendLyricsToWindow();
  augmentForeignLyrics(key, display);
  return { ok: true };
}

// 미리 찾은 다음 곡을 자동 싱크 대상으로 올린다(지금 곡이 되기 전에 미리 듣기로 싱크를 끝내 두게)
function registerSyncTarget(vid, data, durationMs) {
  const key = `id:${vid}`;
  if (!vid || !data || data.unavailable || data.timeline || !(data.lines || []).length || syncMeta.has(vid) || !L.settings.autoSync || !L.asrReady) return;
  const alt = L.searchAlternatives.get(key) || {};
  const prepared = prepareLyrics(data, durationMs);
  const candidates = [candidateOf(prepared)];
  for (const c of alt.alternatives || []) { const cc = candidateOf(c); if (!candidates.some((x) => sameBody(x, cc))) candidates.push(cc); }
  syncMeta.set(vid, { candidates, chosen: 0, userSelected: false, extras: alt.extras || null, extrasMerged: !alt.extras, doneWindows: [], complete: false, fromStore: false, lastSaveAt: 0 });
  syncEngine.ensure(vid, { durationMs, lang: syncLang(candidates, 0), candidates });
  requestAnalysis(vid, 'next');
}

module.exports = { activateLyrics, deleteCurrentLyrics, resyncCurrentLyrics, registerSyncTarget };
