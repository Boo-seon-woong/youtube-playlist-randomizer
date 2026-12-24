// 지금 곡의 가사: 곡 상태 갱신(lyrics:update) → 저장본·캐시·검색으로 가사 정하기 · 미리 찾기 · 다시 찾기 · 직접 선택/붙여넣기 · 설정 변경
const { ipcMain } = require('electron');
const { hasHangul, buildLyricQueries, resolveLyricCandidate, findLyricsCandidates, searchAllLyrics, lyricFailureCount, parseLrc, parsePlainLyrics } = require('../../lib/lyrics-search');
const ctx = require('../context');
const L = require('./state');
const { DEFAULT_LYRICS_SETTINGS, normalizeLyricsSettings, saveLyricsSettings } = require('./settings');
const { syncMeta, syncEngine, prepareLyrics } = require('./sync');
const { activateLyrics, deleteCurrentLyrics, resyncCurrentLyrics, registerSyncTarget } = require('./activate');
const { updateCapture } = require('./capture');
const { saveLyricsToStore, saveNotFound, loadStoredLyrics, connectStoredLyrics, storeConnectFailed } = require('./persist');
const { baseLyrics, augmentForeignLyrics, reapplyForeignMode, ensureAugmented } = require('./foreign');
const {
  LYRICS_TOP_LEVEL, sendLyricsToWindow, sendLyricsSettingsToMain, saveLyricsBounds, pulseLyricsOutline, keepLyricsOnTop,
  applyLyricsClickThrough,
} = require('./window');
const { sendLyricsOffset } = require('./offsets');
const { fetchVideoMusicInfo, fetchOriginalTitle } = require('../youtube/video');

// ── 가사: ALSong 우선, LRCLIB 보조 ──
// YouTube IFrame API는 Spotify/YouTube Music처럼 가사 데이터를 제공하지 않으므로
// 현재 곡의 제목·아티스트로 외부 가사 DB를 조회하고, 재생 시간은 renderer가 전달한다.

let lyricsRequestId = 0;
let lyricsLoadingKey = '';

// 캐시 키는 영상 id 하나로 고정한다. 예전엔 제목까지 넣었는데, 렌더러가 곡 시작 때는 한국어 현지화 제목을,
// 재생 중엔 임베드의 원어 제목을 보내 같은 영상의 키가 둘로 갈렸다 — 다른 제목으로 두 번 찾고 창의 가사가
// '찾음 ↔ 못 찾음'으로 오락가락한 원인. 원어 제목은 altTitle로 받아 검색어에 합친다.
function lyricStateKey(state) {
  if (state.id) return `id:${state.id}`;
  return [state.title, state.artist].join('\u0000').toLowerCase();
}

// 원제(업로더가 적은 제목) — 표시 제목은 유튜브가 번역한 것일 수 있다("キリフィッシュガール" → "킬리피쉬 걸"). 번역 제목으로만
// 찾으면 대부분 못 찾는데, 미리 찾기에는 원제가 없어 '못 찾음'이 7일 동안 저장됐다. 영상 id로 oEmbed에서 받고,
// 못 받으면(2초) 임베드가 알려 준 제목을 쓴다.
async function originalTitles(state) {
  const original = await Promise.race([fetchOriginalTitle(state.id), new Promise((r) => setTimeout(() => r(null), 2000))]);
  const { title, author } = original || { title: state.altTitle, author: state.altArtist };
  return title && title !== state.title ? [{ title, artist: author || state.artist }] : [];
}

// 같은 곡을 두 번 찾지 않도록 진행 중인 검색을 공유한다 (미리 찾기 ↔ 재생 시작이 겹칠 때)
const lyricsInflight = new Map(); // key → Promise<{ data, transient }>

function searchLyricsShared(state, key) {
  if (lyricsInflight.has(key)) return lyricsInflight.get(key);
  const failuresBefore = lyricFailureCount();
  const promise = (async () => {
    // 유튜브 음악 카드(곡명·아티스트)는 검색과 동시에 받아 넘긴다 — 있으면 검색어 맨 앞에 쓰인다
    const info = fetchVideoMusicInfo(state.id);
    const alt = await originalTitles(state);
    const found = await findLyricsCandidates(state.title, state.artist, state.duration, {
      musicInfo: info.then((i) => (i && i.title ? i : null)),
      description: info.then((i) => (i && i.description) || ''),
      videoId: state.id,
      alt,
    });
    const data = found.best;
    // 소리 검증·후보 교체용 대안 후보들(본문이 다른 것 위주)과 느린 출처의 추가 후보
    L.searchAlternatives.set(key, { alternatives: found.alternatives || [], extras: found.extras });
    // 못 찾았는데 그 사이 요청이 끝내 실패했다면 '없음'이 아니라 '모름'
    return { data, transient: !data && lyricFailureCount() > failuresBefore };
  })().finally(() => lyricsInflight.delete(key));
  lyricsInflight.set(key, promise);
  return promise;
}

// 다음 곡 가사 미리 찾기 — 렌더러가 곡 시작 몇 초 뒤 다음 곡 정보를 보낸다. 곡이 바뀌는 순간 바로 뜨게.
// 결과는 같은 키로 캐시에 넣는다. 실패는 캐시하지 않는다.
async function prefetchLyrics(info) {
  if (!info || !info.id || !info.title || info.title === info.id) return;
  const state = { id: String(info.id), title: String(info.title), artist: String(info.artist || ''), duration: Math.max(0, Number(info.duration) || 0) };
  const key = lyricStateKey(state);
  if (L.cache.has(key) || lyricsInflight.has(key)) return;
  // 저장해 둔 가사(로컬 재생목록 곡)가 있으면 검색하지 않는다 — 저장된 정밀 싱크가 검색 결과에 덮이지 않게
  const stored = await connectStoredLyrics(state, key);
  if (stored) { if (!L.cache.has(key)) L.cache.set(key, stored); return; }
  if (L.cache.has(key)) return;
  try {
    const { data, transient } = await searchLyricsShared(state, key);
    if (!transient && !L.cache.has(key)) {
      L.cache.set(key, data || { unavailable: true, lines: [] });
      if (!data) saveNotFound(state.id);
      // 발음·웹 번역도 미리 붙여 둔다(곡이 시작되면 바로 보이게)
      augmentForeignLyrics(key, data);
      registerSyncTarget(state.id, data, state.duration);
      // 찾은 가사는 바로 저장한다 — 예전엔 미리 찾은 곡은 자동 싱크 결과가 나와야 저장돼, 그 전에 곡을 넘기거나 앱을 끄면
      // 다음 실행에서 또 찾았다(사용자 신고: 봤던 곡인데 가사를 다시 탐색)
      if (data) saveLyricsToStore(state.id, prepareLyrics(data, state.duration), false, true);
    }
  } catch {}
}

// 네트워크 실패로 못 찾은 곡은 15초 간격으로 최대 3번 다시 찾는다 (그동안 창에는 '찾는 중'이 유지된다)
const lyricsRetries = new Map(); // key → 시도 횟수

function scheduleLyricsRetry(state, key) {
  const attempts = (lyricsRetries.get(key) || 0) + 1;
  lyricsRetries.set(key, attempts);
  if (attempts > 3) {
    lyricsRetries.delete(key);
    L.cache.set(key, { unavailable: true, lines: [] });
    if (key === L.key) { L.data = L.cache.get(key); sendLyricsToWindow(); }
    return;
  }
  setTimeout(() => {
    if (key !== L.key || L.cache.has(key)) return; // 곡이 바뀌었으면 그만
    loadLyricsForState(state, key).catch(() => {});
  }, 15000);
}

async function loadLyricsForState(state, key) {
  if (lyricsLoadingKey === key) return;
  if (L.cache.has(key)) {
    L.data = activateLyrics(key, L.cache.get(key));
    L.cache.set(key, L.data);
    if (L.data.augmented !== L.settings.foreignMode) augmentForeignLyrics(key, L.data); // 발음·번역 (필요할 때만)
    sendLyricsToWindow();
    return;
  }
  lyricsLoadingKey = key;
  const requestId = ++lyricsRequestId;
  try {
    // 로컬 재생목록 곡으로 저장해 둔 가사(연결 정보·싱크)가 있으면 검색하지 않고 그 출처에서 바로
    const stored = await connectStoredLyrics(state, key);
    if (L.cache.has(key)) {
      // 그새 다른 경로(미리 찾기가 같은 연결을 기다리다 먼저 캐시에 넣음)가 채웠다 — 지금 곡이면 여기서 띄운다
      if (key === L.key && !L.data) {
        L.data = activateLyrics(key, L.cache.get(key));
        L.cache.set(key, L.data);
        if (!L.data.unavailable) augmentForeignLyrics(key, L.data);
        sendLyricsToWindow();
      }
      return;
    }
    if (stored) {
      const display = stored.unavailable || key !== L.key ? stored : activateLyrics(key, stored, { fromStore: true });
      L.cache.set(key, display);
      if (!display.unavailable && key === L.key) augmentForeignLyrics(key, display);
      if (key === L.key) { L.data = display; sendLyricsToWindow(); }
      return;
    }
    // 연결에 실패했는데 아직 제목·길이를 모르면 검색은 다음 상태 갱신 때(헛검색이 '없음'으로 남지 않게)
    if (!(state.title && state.title !== state.id && state.duration > 0)) return;
    const { data, transient } = await searchLyricsShared(state, key);
    // 실패로 못 찾은 것은 캐시하지 않고 잠시 뒤 다시 찾는다
    // (예전엔 이걸 '가사 없음'으로 캐시해 같은 곡이 찾아졌다 말았다 했다)
    if (transient) {
      scheduleLyricsRetry(state, key);
      return;
    }
    lyricsRetries.delete(key);
    if (!data) saveNotFound(state.id);
    // 텍스트 가사는 1차(대략) 싱크로 바로 띄우고, 자동 싱크 대상으로 등록한다
    const displayData = data ? (key === L.key ? activateLyrics(key, data, { reset: true }) : prepareLyrics(data, state.duration)) : { unavailable: true, lines: [] };
    if (data && key !== L.key) saveLyricsToStore(state.id, displayData, false, true); // 그새 곡을 넘겼어도 찾은 가사는 저장
    L.cache.set(key, displayData);
    // 한국어 가사를 못 구한 외국어 곡은 한글 발음·웹 번역을 붙인다 (설정 foreignMode)
    augmentForeignLyrics(key, displayData);
    if (requestId !== lyricsRequestId || key !== L.key) return;
    L.data = displayData;
    sendLyricsToWindow();
  } finally {
    if (lyricsLoadingKey === key) lyricsLoadingKey = '';
  }
}

function updateLyricsState(data) {
  if (!data || typeof data !== 'object') return;
  const next = {
    id: String(data.id || ''),
    title: String(data.title || ''),
    artist: String(data.artist || ''),
    // 임베드 플레이어가 아는 원어 제목·채널 (표시 제목이 현지화 제목일 때 검색어로 함께 쓴다)
    altTitle: String(data.altTitle || ''),
    altArtist: String(data.altArtist || ''),
    status: ['playing', 'paused', 'idle'].includes(data.status) ? data.status : 'idle',
    progress: Math.max(0, Number(data.progress) || 0),
    duration: Math.max(0, Number(data.duration) || 0),
    coverUrl: String(data.coverUrl || ''),
    volume: Math.max(0, Math.min(100, Number.isFinite(Number(data.volume)) ? Number(data.volume) : 100)),
  };
  const key = lyricStateKey(next);
  const keyChanged = key !== L.key;
  L.state = next;
  if (keyChanged) {
    L.key = key;
    // 저장된 가사(로컬 재생목록 곡)는 영상 id만으로 바로 — 제목을 아직 못 받았어도 기다리지 않는다.
    // 출처에서 받아야 하는 연결 정보면 지금 연결을 시작한다('가사 연결 중')
    if (!L.cache.has(key) && next.id) {
      const stored = loadStoredLyrics(next, key);
      if (stored) L.cache.set(key, stored);
      else if (L.store && L.store.has(next.id) && !storeConnectFailed.has(key)) loadLyricsForState(next, key).catch(() => {});
    }
    L.data = L.cache.has(key) ? L.cache.get(key) : null;
    // 미리 찾아 둔 곡, 보강이 덜 끝난 곡, 다른 표시 모드로 보강했던 곡 → 지금 모드로 (다시) 붙인다.
    // (캐시에 있는 곡은 loadLyricsForState를 거치지 않아, 미리 찾은 외국어 곡에 발음이 안 붙던 문제가 있었다)
    if (L.data && L.data.augmented !== L.settings.foreignMode) {
      if (L.data.baseLines && String(L.data.augmented).replace('…', '') !== L.settings.foreignMode) {
        L.data = baseLyrics(L.data);
        L.cache.set(key, L.data);
      }
      augmentForeignLyrics(key, L.data);
    }
    // 미리 찾아 둔 곡: 1차 싱크·자동 싱크 등록 / 가사가 없는 곡: 이전 곡의 소리 받기를 멈춘다
    if (L.data) { L.data = activateLyrics(key, L.data); L.cache.set(key, L.data); } else { syncEngine.setCurrent(next.id, null); updateCapture(); }
    sendLyricsToWindow();
    sendLyricsOffset();
  }
  // 곡 길이를 늦게 알게 되면 자동 싱크 엔진에도 알린다(길이를 모르면 소리를 받지 못한다)
  if (next.duration > 0 && syncEngine.videos.has(next.id) && !(syncEngine.videos.get(next.id).durationMs > 0)) {
    syncEngine.ensure(next.id, { durationMs: next.duration });
  }
  if (!keyChanged && L.data && L.data.origin === 'text' && L.data.sync && L.data.sync.kind === 'rough'
    && next.duration > 0 && L.data.roughFor !== next.duration) {
    L.data = prepareLyrics(L.data, next.duration);
    L.cache.set(key, L.data);
  }
  sendLyricsToWindow();
  // 제목을 아직 못 받아 영상 id를 제목 자리에 둔 상태에서는 찾지 않는다 (헛검색이 '없음'으로 남지 않게)
  if (next.status !== 'idle' && next.title && next.title !== next.id && next.duration > 0 && !L.cache.has(key)) {
    loadLyricsForState(next, key).catch(() => {});
  }
  ensureAugmented();
}

function updateLyricsSettings(value, persist = true) {
  const before = L.settings;
  L.settings = normalizeLyricsSettings({ ...L.settings, ...(value || {}) });
  if (L.settings.foreignMode !== before.foreignMode) reapplyForeignMode();
  if (L.settings.autoSync !== before.autoSync) {
    // 자동 싱크를 켜면 지금 곡부터 바로, 끄면 소리 받기·인식을 멈춘다(이미 맞춘 싱크는 그대로)
    syncEngine.enabled = L.settings.autoSync;
    if (L.key && L.data && !L.data.unavailable) { L.data = activateLyrics(L.key, L.data); L.cache.set(L.key, L.data); }
    else updateCapture();
    if (L.settings.autoSync) syncEngine.pump();
  }
  if (L.settings.width !== before.width || L.settings.height !== before.height) pulseLyricsOutline();
  if (persist) saveLyricsSettings();
  if (ctx.lyricsWindow && !ctx.lyricsWindow.isDestroyed()) {
    const bounds = ctx.lyricsWindow.getBounds();
    ctx.lyricsWindow.setBounds({ ...bounds, width: L.settings.width, height: L.settings.height });
    ctx.lyricsWindow.setAlwaysOnTop(L.settings.alwaysOnTop, LYRICS_TOP_LEVEL);
    if (L.settings.alwaysOnTop) keepLyricsOnTop();
    applyLyricsClickThrough();
    sendLyricsToWindow();
    saveLyricsBounds();
  }
  sendLyricsSettingsToMain();
  return L.settings;
}

function registerIpc() {
  ipcMain.handle('lyrics:settings:get', () => L.settings);
  ipcMain.handle('lyrics:settings:save', (_event, settings) => updateLyricsSettings(settings));
  ipcMain.handle('lyrics:settings:reset', () => updateLyricsSettings(DEFAULT_LYRICS_SETTINGS));
  ipcMain.on('lyrics:prefetch', (_event, info) => { prefetchLyrics(info).catch(() => {}); });
  ipcMain.on('lyrics:update', (_event, data) => updateLyricsState(data));
  ipcMain.on('lyrics:retry', () => {
    if (!L.key) return;
    // 다시 찾기 = 저장본·자동 싱크 상태도 버리고 처음부터
    if (L.store && L.state.id) L.store.remove(L.state.id);
    syncEngine.drop(L.state.id);
    syncMeta.delete(L.state.id);
    L.searchAlternatives.delete(L.key);
    L.cache.delete(L.key);
    L.data = null;
    sendLyricsToWindow();
    if (L.state.status !== 'idle' && L.state.title) {
      loadLyricsForState(L.state, L.key).catch(() => {});
    }
  });
  // 검색창 기본값: 유튜브 제목을 그대로 넣지 않고 정제한 제목/아티스트를 준다
  ipcMain.handle('lyrics:parse', (_event, params) => {
    const q = buildLyricQueries(String(params && params.title || ''), String(params && params.artist || ''));
    const first = q.pairs[0] || { title: String(params && params.title || ''), artist: '' };
    return { title: first.title, artist: first.artist || (q.artists[0] || '') };
  });
  ipcMain.handle('lyrics:search', (_event, params) => searchAllLyrics(
    String(params && params.title || '').trim(),
    String(params && params.artist || '').trim(),
  ));
  // 사용자가 다른 가사를 고름 = 저장된 가사를 덮어쓴다. 이미 들은 소리가 있으면 그것으로 바로 다시 맞춘다
  // (텍스트 가사도 곧바로 정밀 싱크). 사용자가 고른 가사는 소리 판정으로 다른 후보로 바꾸지 않는다.
  ipcMain.handle('lyrics:select', async (_event, candidate) => {
    const resolved = await resolveLyricCandidate(candidate);
    const data = resolved && candidate && candidate.plain ? { ...resolved, plain: true } : resolved;
    if (data) {
      const display = L.key ? activateLyrics(L.key, data, { reset: true, userSelected: true }) : data;
      L.data = display;
      if (L.key) L.cache.set(L.key, display);
      sendLyricsToWindow();
      if (L.key) augmentForeignLyrics(L.key, display);
    }
    return data;
  });
  // 지금 곡의 가사만 삭제(저장본 포함)
  ipcMain.handle('lyrics:delete', () => deleteCurrentLyrics());
  // 가사는 두고 싱크만 처음부터 다시(소리를 다시 듣는다)
  ipcMain.handle('lyrics:resync', () => resyncCurrentLyrics());
  // 사용자가 붙여넣은 가사 — 본문이면 대략 싱크 → 자동 싱크, "[00:12.34]" 꼴이면 싱크 가사로(그래도 소리로 확인·보정)
  ipcMain.handle('lyrics:paste', (_event, text) => {
    const raw = String(text || '').slice(0, 20000);
    if (!L.key || !raw.trim()) return null;
    const synced = /\[\d{1,3}:\d{2}/.test(raw) ? parseLrc(raw) : [];
    const lines = synced.length >= 3 ? synced : parsePlainLyrics(raw);
    if (lines.length < 2) return null;
    const data = {
      source: 'user', id: `${L.state.id || 'x'}-${Date.now()}`, title: L.state.title, artist: L.state.artist,
      lines, plain: synced.length < 3, hasKorean: lines.some((l) => hasHangul(l.text)),
    };
    const display = activateLyrics(L.key, data, { reset: true, userSelected: true });
    L.data = display;
    L.cache.set(L.key, display);
    sendLyricsToWindow();
    augmentForeignLyrics(L.key, display);
    return { lines: lines.length, plain: data.plain };
  });
  // "싱크 가사 무시하고 텍스트 가사 찾기" — 텍스트 출처만 다시 찾아 자동 싱크로 맞춘다(이미 들은 소리가 있으면 즉시)
  ipcMain.handle('lyrics:text-only', async () => {
    if (!L.key || !L.state.id) return null;
    const state = { ...L.state };
    const key = L.key;
    const info = fetchVideoMusicInfo(state.id);
    const alt = await originalTitles(state);
    let found = null;
    try {
      found = await findLyricsCandidates(state.title, state.artist, state.duration, {
        musicInfo: info.then((i) => (i && i.title ? i : null)), description: info.then((i) => (i && i.description) || ''),
        videoId: state.id, alt, textOnly: true,
      });
    } catch {}
    if (!found || !found.best || key !== L.key) return null;
    L.searchAlternatives.set(key, { alternatives: found.alternatives || [], extras: null });
    const display = activateLyrics(key, found.best, { reset: true });
    L.data = display;
    L.cache.set(key, display);
    sendLyricsToWindow();
    augmentForeignLyrics(key, display);
    return { source: found.best.source, title: found.best.title, lines: found.best.lines.length };
  });
}

module.exports = { updateLyricsSettings, updateLyricsState, registerIpc };
