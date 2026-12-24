// 가사 저장소(lyrics-store) 연결: 저장(연결 정보·싱크) · 저장본으로 바로 띄우기 · 재생목록별 용량/지우기
const { ipcMain } = require('electron');
const { fetchLyricsByRef, LYRIC_SEARCH_VERSION } = require('../../lib/lyrics-search');
const { lineSig } = require('../../lib/lyrics-store');
const { extractDescriptionTimeline } = require('../../lib/lyrics-sources');
const L = require('./state');
const { syncMeta, candidateOf } = require('./sync');
const { baseLyrics } = require('./foreign');
const { sendLyricsToWindow } = require('./window');
const { fetchVideoMusicInfo } = require('../youtube/video');

// 저장용: 표시용 꼬리표 제거
function stripLyricsForStore(d) {
  const { baseLines, augmented, machineTranslated, translatedBy, fallbackNotice, match, fromStore, augmentCache, ...rest } = d;
  return rest;
}

// 로컬 재생목록 곡이면 가사 연결 정보·싱크·들은 글자를 저장한다(20초마다·다 들었을 때·처음 정해졌을 때)
function saveLyricsToStore(vid, data, complete, force = false) {
  if (!L.store || !L.store.isLocalVideo(vid)) return;
  const meta = syncMeta.get(vid);
  const now = Date.now();
  if (!force && !complete && meta && now - (meta.lastSaveAt || 0) < 20000) return;
  if (meta) meta.lastSaveAt = now;
  const base = baseLyrics(data) || data;
  // 본문은 저장하지 않는다 — lyrics-store가 출처·id(연결 정보)와 줄 시각만 남긴다
  L.store.put(vid, {
    data: base.unavailable ? base : stripLyricsForStore(base),
    doneWindows: (meta && meta.doneWindows) || [],
    complete: !!(meta && meta.complete),
    userSelected: !!(meta && meta.userSelected),
  });
}

// 못 찾음(요청 실패가 아닌 진짜 없음)도 저장한다 — 예전엔 메모리에만 두어 앱을 켤 때마다 같은 곡을 처음부터 다시 찾았다
// (느린 출처·웹 검색까지 곡당 수 초, 사용자 지적: "매번 가사를 탐색하는 것 같다"). 7일이 지나면 다시 찾는다(출처 DB가 늘고
// 검색도 고쳐진다). '다시 찾기'는 저장본을 지우고 찾으므로 언제든 바로 다시 찾을 수 있다.
const NOT_FOUND_TTL_MS = 7 * 24 * 3600 * 1000;

function saveNotFound(vid) {
  if (L.store && vid) L.store.put(vid, { data: { unavailable: true, notFound: true, search: LYRIC_SEARCH_VERSION, lines: [] }, doneWindows: [], complete: false });
}

// ── 저장본 → 표시 (검색·인식 없이) ──
// 저장본은 가사 본문이 아니라 연결 정보(출처·id + 줄 시각)다. 그 출처에서 그 가사만 받아(검색 없음, 알송 수십 ms) 시각을 입힌다 —
// 그동안 창에는 '가사 연결 중'(검색 중과 구분). 받은 본문이 저장 때와 다르면(출처에서 고쳐짐·지워짐) 연결 정보를 버리고 새로 찾는다.
// 예전 판(v1)의 본문 통째 저장본·직접 붙여넣은 가사·못 찾음은 받을 것 없이 바로.
const storeConnectFailed = new Set(); // 이번 실행에서 연결에 실패한 key — 같은 곡에서 다시 시도하지 않고 검색으로

function peekStoredLyrics(state, key) {
  if (!L.store || !state.id || storeConnectFailed.has(key)) return null;
  const stored = L.store.get(state.id);
  if (!stored) return null;
  const d = stored.data;
  // 오래됐거나 예전 검색 방식으로 못 찾은 것은 다시 찾는다
  if (d && d.notFound && (d.search !== LYRIC_SEARCH_VERSION || !(Date.now() - Date.parse(stored.savedAt || '') < NOT_FOUND_TTL_MS))) return null;
  if (stored.ref) {
    if (Array.isArray(stored.inline)) return { data: storedLines(stored, stored.inline), stored };
    return { stored }; // 출처에서 받아야 한다
  }
  if (!d) return null;
  // 예전 판이 설명란 트랙리스트를 텍스트 가사로 저장한 곡 — 다시 찾아 타임라인으로 바꾼다
  if (d.source === 'desc' && !d.timeline && extractDescriptionTimeline((d.lines || []).map((l) => l.text).join('\n'))) return null;
  return { data: d, stored };
}

function storedLines(stored, texts) {
  return { ...stored.ref, lines: texts.map((text, i) => ({ time: (stored.times && stored.times[i]) || 0, text })) };
}

// 저장본의 싱크 진행 상태(들은 구간·완료·사용자 선택)를 되살린다
function adoptStored(state, data, stored) {
  const out = { ...data, fromStore: true };
  syncMeta.delete(state.id);
  syncMeta.set(state.id, {
    candidates: out.unavailable ? [] : [candidateOf(out)], chosen: 0, userSelected: !!stored.userSelected, extras: null, extrasMerged: true,
    doneWindows: stored.doneWindows || [], complete: !!stored.complete, fromStore: true, lastSaveAt: Date.now(),
  });
  return out;
}

// 받을 것 없이 바로 쓸 수 있는 저장본만(동기)
function loadStoredLyrics(state, key) {
  const p = peekStoredLyrics(state, key);
  return p && p.data ? adoptStored(state, p.data, p.stored) : null;
}

// 저장본으로 연결(필요하면 출처에서 받기). 반환: 가사 또는 null(저장본 없음·연결 실패 → 검색)
function connectStoredLyrics(state, key) {
  if (L.storeConnecting.has(key)) return L.storeConnecting.get(key);
  const p = peekStoredLyrics(state, key);
  if (!p) return Promise.resolve(null);
  if (p.data) return Promise.resolve(adoptStored(state, p.data, p.stored));
  const stored = p.stored;
  const promise = (async () => {
    const description = stored.ref.source === 'desc' ? fetchVideoMusicInfo(state.id).then((i) => (i && i.description) || '') : null;
    const variants = await fetchLyricsByRef(stored.ref, { description });
    const texts = variants.find((v) => v.length === stored.n && lineSig(v) === stored.sig);
    if (texts) return adoptStored(state, storedLines(stored, texts), stored);
    // 받긴 했는데 본문이 다르다 = 출처에서 가사가 바뀌었다 — 연결 정보를 버린다(못 받은 건 네트워크 탓일 수 있어 남긴다)
    if (variants.length && L.store) L.store.remove(state.id);
    return null;
  })().catch(() => null).then((data) => {
    L.storeConnecting.delete(key);
    // 성공하면 부른 쪽이 가사를 띄운다(여기서 보내면 '찾는 중'이 한 순간 끼어든다). 실패면 '연결 중'을 거두고 검색으로
    if (!data) { storeConnectFailed.add(key); if (key === L.key) sendLyricsToWindow(); }
    return data;
  });
  L.storeConnecting.set(key, promise);
  if (key === L.key) sendLyricsToWindow(); // '가사 연결 중'
  return promise;
}

function registerIpc() {
  // 재생목록 세부 정보: 이 재생목록 곡의 가사 저장 용량 / 지우기
  ipcMain.handle('lyrics-storage:usage', (_event, listId) => (L.store ? L.store.listUsage(String(listId || '')) : null));
  ipcMain.handle('lyrics-storage:clear', (_event, listId) => {
    if (!L.store) return null;
    const removed = L.store.clearList(String(listId || ''));
    for (const vid of removed) { if (vid !== L.state.id) syncMeta.delete(vid); } // 지금 곡은 들으며 다시 저장된다
    return { removed: removed.length };
  });
}

module.exports = { saveLyricsToStore, saveNotFound, loadStoredLyrics, connectStoredLyrics, storeConnectFailed, registerIpc };
