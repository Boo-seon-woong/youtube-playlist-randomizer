const { app, BrowserWindow, session, ipcMain, screen, globalShortcut, webFrameMain, webContents } = require('electron');
const path = require('path');
const os = require('os');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');
const { ROOT, WEB_DIR, SRC_DIR } = require('../paths');
const { hasHangul, buildLyricQueries, resolveLyricCandidate, findLyricsCandidates, searchAllLyrics, lyricFailureCount, parseLrc, parsePlainLyrics, fetchLyricsByRef } = require('../lib/lyrics-search');
const { LyricsStore, localListIds, addedLists, lineSig } = require('../lib/lyrics-store');
const { SyncEngine } = require('../lib/lyrics-sync');
const asrRunner = require('../lib/asr');
const { evenTimes } = require('../lib/lyrics-align');
const { extractDescriptionTimeline } = require('../lib/lyrics-sources');
const { recommendForPlaylist } = require('../lib/playlist-recs');
const { translateLines: webTranslateLines } = require('../lib/web-translate');
const { attachAdNetPrune } = require('../lib/ad-netprune');

// WSLg의 GPU 합성 버그로 영상이 창 밖에 그려지거나 검게 나오는 문제 방지 (Windows 네이티브에서는 불필요)
if (process.platform === 'linux') app.disableHardwareAcceleration();

// 폴백(워치페이지) 재생 시 사용자 제스처 없이도 자동 재생되도록
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

// 구글 로그인 차단 완화: 자동화 도구 흔적(navigator.webdriver 등)을 노출하지 않도록
app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled');

// 창을 최소화하거나 다른 프로그램에 가려도 재생이 계속되도록 크로미움의 백그라운드 절전 동작을 끈다.
// 숨겨진 페이지는 타이머가 1초 → (5분 뒤) 1분 간격까지 늦춰지는데(Intensive Wake Up Throttling),
// 앱의 곡 종료 감지(1초 폴링)와 워치페이지 광고 스킵(100ms 인터벌)이 여기에 걸리면 곡이 끝나도
// 다음 곡으로 넘어가지 않고 광고도 넘기지 못해 "재생이 멈춘" 것처럼 보인다. 음소거 영상(가사 창의
// 미러 영상)은 아예 일시정지된다. Windows의 가림(occlusion) 판정도 같은 경로라 함께 끈다.
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-features', 'IntensiveWakeUpThrottling,CalculateNativeWinOcclusion');

// 크로미움 오디오 스트림 기록(AOC::·AMB::·장치 오류)을 userData/chromium-audio.log에 남긴다 — 오디오 출력 자동 복구(checkAudioLog)의
// 감지원이자 진단 자료. 장치 스트림을 못 열면 크로미움은 소리 없는 가짜 출력(format: FAKE)으로 바꾸고 영상은 그대로 진행시키는데,
// 그 흔적은 이 기록(VLOG — 릴리스에서도 남는다)에만 있다. 페이지 콘솔(INFO)은 log-level 1로 뺀다.
// 크로미움은 이어 쓰므로 시작할 때 10MB를 넘었으면 .old로 돌린다. 앱 쪽 사건(곡·재생 방식·광고·게이트·복구)은 audio-diag.log.
const AUDIO_LOG_FILE = path.join(app.getPath('userData'), 'chromium-audio.log');
const AUDIO_DIAG_FILE = path.join(app.getPath('userData'), 'audio-diag.log');
for (const file of [AUDIO_LOG_FILE, AUDIO_DIAG_FILE]) {
  try { if (fs.statSync(file).size > 10 * 1024 * 1024) fs.renameSync(file, file + '.old'); } catch {}
}
app.commandLine.appendSwitch('enable-logging', 'file');
app.commandLine.appendSwitch('log-file', AUDIO_LOG_FILE);
app.commandLine.appendSwitch('log-level', '1');
app.commandLine.appendSwitch('vmodule', 'media_stream_manager=1');

const STORE_FILE = () => path.join(app.getPath('userData'), 'playlists.json');
const TITLE_CACHE_FILE = () => path.join(app.getPath('userData'), 'titles.json');
const SETTINGS_FILE = () => path.join(app.getPath('userData'), 'settings.json'); // 디자인 설정 (테마 색)
const LYRICS_BOUNDS_FILE = () => path.join(app.getPath('userData'), 'lyrics-window.json');
const LYRICS_SETTINGS_FILE = () => path.join(app.getPath('userData'), 'lyrics-settings.json');
const LYRICS_OFFSETS_FILE = () => path.join(app.getPath('userData'), 'lyrics-offsets.json'); // 곡별 가사 싱크 보정
const LYRICS_PRESETS_FILE = () => path.join(app.getPath('userData'), 'lyrics-presets.json'); // 플로팅 창 레이아웃 프리셋

// 추적 도메인만 막는다. **광고 송출 도메인(doubleclick·googlesyndication 등)은 더 이상 막지 않는다** —
// 요청 실패는 유튜브의 광고 차단 감지에 그대로 걸려 재생 자체가 막히기 때문이다. 광고는 대신 플레이어 응답에서
// 광고 데이터를 걷어내 없앤다 — 직접 재생은 ad-netprune.js(네트워크 단계), 임베드는 AD_PRUNE_SNIPPET.
const AD_URL_PATTERNS = [
  '*://*.google-analytics.com/*',
  '*://*.googletagmanager.com/*',
  '*://*.moatads.com/*',
];

function loadPlaylists() {
  try {
    return JSON.parse(fs.readFileSync(STORE_FILE(), 'utf8'));
  } catch {
    return [];
  }
}

function savePlaylists(playlists) {
  fs.mkdirSync(path.dirname(STORE_FILE()), { recursive: true });
  fs.writeFileSync(STORE_FILE(), JSON.stringify(playlists, null, 2));
}

// YouTube blocks embeds without an HTTP referer (error 153), so the UI must be
// served over http://127.0.0.1 instead of file://.
const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript' };

function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = req.url === '/' ? '/index.html' : req.url.split('?')[0];
      const filePath = path.join(WEB_DIR, path.normalize(urlPath));
      if (!filePath.startsWith(WEB_DIR + path.sep) || !fs.existsSync(filePath)) {
        res.writeHead(404);
        return res.end();
      }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

// 영상 제목/아티스트 조회: 유튜브 oEmbed(키 불필요) + 디스크 캐시
let titleCache = null;

async function fetchTitle(videoId) {
  try {
    const url = `https://www.youtube.com/oembed?url=${encodeURIComponent('https://www.youtube.com/watch?v=' + videoId)}&format=json`;
    const res = await fetch(url);
    if (!res.ok) return null;
    const data = await res.json();
    return data.title ? { title: data.title, author: data.author_name || '' } : null;
  } catch {
    return null;
  }
}

async function fetchTitles(ids) {
  if (!titleCache) {
    try {
      titleCache = JSON.parse(fs.readFileSync(TITLE_CACHE_FILE(), 'utf8'));
    } catch {
      titleCache = {};
    }
  }
  const result = {};
  const toFetch = [];
  for (const id of ids) {
    if (titleCache[id]) result[id] = titleCache[id];
    else toFetch.push(id);
  }
  await Promise.all(toFetch.map(async (id) => {
    const title = await fetchTitle(id);
    result[id] = title;
    if (title) titleCache[id] = title;
  }));
  if (toFetch.length > 0) {
    fs.mkdirSync(path.dirname(TITLE_CACHE_FILE()), { recursive: true });
    fs.writeFileSync(TITLE_CACHE_FILE(), JSON.stringify(titleCache));
  }
  return result;
}

// ── 가사: ALSong 우선, LRCLIB 보조 ──
// YouTube IFrame API는 Spotify/YouTube Music처럼 가사 데이터를 제공하지 않으므로
// 현재 곡의 제목·아티스트로 외부 가사 DB를 조회하고, 재생 시간은 renderer가 전달한다.

const DEFAULT_LYRICS_SETTINGS = {
  width: 760,
  height: 240,
  backgroundOpacity: 94,
  uiOpacity: 100, // 가사 칩을 제외한 인터페이스(앨범/영상·곡 정보·재생바·컨트롤·상태 문구) 불투명도
  fontSize: 16,
  showProgressBar: true,
  showPlaybackControls: true,
  showPreviousButton: true,
  showPauseButton: true,
  showNextButton: true,
  showVolumeButton: true,
  showLyrics: true, // 오른쪽 가사 영역 (끄면 왼쪽 사각형만 남는다)
  machineTranslate: true, // (구버전 키 — foreignMode로 대체)
  // 한국어 가사가 없는 외국어 가사의 보조 줄: 'pron'(원어+한글 발음) | 'pron+web'·'web'(+웹 번역) | 'pron+tr'·'tr'(+내장 모델 번역) | 'off'(원어만)
  // 발음은 일본어만(사전 기반, 즉시). 웹 번역은 Bing/구글 무료 번역(web-translate.js, 곡당 3~6초), 내장 모델은 오프라인이지만
  // 무겁고(RAM 1.2GB) 느리다. 기본은 발음만. 영어는 발음·번역 모두 하지 않는다.
  foreignMode: 'pron+web',
  foreignModeV: 2, // 기본값을 pron → pron+web으로 바꾼 버전 표시(예전 기본값 그대로 저장된 설정만 1회 옮긴다)
  // 자동 싱크: 싱크 없는 텍스트 가사를 재생되는 소리(음성 인식)에 맞추고, 싱크 가사도 소리로 곡이 맞는지·어긋남을 확인한다
  autoSync: true,
  // 자동 싱크 음성 인식을 외장 그래픽카드(Vulkan)로 — 30초 구간 CPU 7~9초 → 1초 남짓(실측). 게임이 끊기면 끈다
  asrGpu: true,
  showTrackInfo: true,
  // 왼쪽 사각형: 'none' | 'video'(영상 작게 — 음소거 미러 임베드). 앨범 이미지 모드('art')는 없앴다(사용자 지시, 2026-10-13):
  // 임베드로 틀 수 있으면 늘 미니 영상, 임베드가 막힌 곡만 썸네일로 대신한다
  coverMode: 'video',
  videoFit: 'cover', // 영상 맞춤: 'cover'(상하 기준으로 채우고 좌우는 잘림) | 'contain'(전체가 보이도록)
  fontFamily: 'default', // 가사 글꼴 (LYRIC_FONTS 키)
  showStatus: true,
  alwaysOnTop: true,
  clickThrough: false, // 잠금 모드: 창을 눌러도 아래 프로그램(게임 등)으로 클릭이 지나간다
};
const COVER_MODES = ['none', 'video'];
const FOREIGN_MODES = ['pron', 'pron+web', 'web', 'pron+tr', 'tr', 'off'];
const VIDEO_FITS = ['cover', 'contain'];
// 가사 글꼴 후보 — 웹폰트(Google Fonts)라 오프라인이면 시스템 글꼴로 대체된다
const LYRIC_FONTS = ['default', 'noto-sans', 'noto-serif', 'nanum-myeongjo', 'gowun-batang', 'gowun-dodum', 'ibm-plex'];

let lyricsSettings = { ...DEFAULT_LYRICS_SETTINGS };

// 플로팅 가사 창 크기 범위 — 정규화·테두리 리사이즈가 같이 쓴다(설정 슬라이더 min/max도 이 값과 맞춘다)
const LYRICS_MIN_W = 120, LYRICS_MAX_W = 3840, LYRICS_MIN_H = 60, LYRICS_MAX_H = 2160;

function normalizeLyricsSettings(value) {
  const source = value && typeof value === 'object' ? value : {};
  const number = (key, min, max) => {
    const parsed = Number(source[key]);
    return Number.isFinite(parsed) ? Math.min(max, Math.max(min, Math.round(parsed))) : DEFAULT_LYRICS_SETTINGS[key];
  };
  const boolean = (key) => source[key] == null ? DEFAULT_LYRICS_SETTINGS[key] : !!source[key];
  // 구버전 설정의 showAlbumArt(true/false) → coverMode, 없앤 'art'(앨범 이미지)는 'video'로
  const coverMode = COVER_MODES.includes(source.coverMode) ? source.coverMode
    : source.coverMode === 'art' ? 'video'
      : source.showAlbumArt === false ? 'none' : DEFAULT_LYRICS_SETTINGS.coverMode;
  return {
    width: number('width', LYRICS_MIN_W, LYRICS_MAX_W),
    height: number('height', LYRICS_MIN_H, LYRICS_MAX_H),
    backgroundOpacity: number('backgroundOpacity', 0, 100),
    uiOpacity: number('uiOpacity', 0, 100),
    fontSize: number('fontSize', 10, 48),
    showProgressBar: boolean('showProgressBar'),
    showPlaybackControls: boolean('showPlaybackControls'),
    showPreviousButton: boolean('showPreviousButton'),
    showPauseButton: boolean('showPauseButton'),
    showNextButton: boolean('showNextButton'),
    showVolumeButton: boolean('showVolumeButton'),
    showLyrics: boolean('showLyrics'),
    machineTranslate: boolean('machineTranslate'),
    // 사용자가 웹 번역 품질을 확인하고 "번역 없는 가사에는 웹 번역을 더한다"로 정했다(2026-10-04) — 예전 기본값 'pron'을
    // 그대로 갖고 있던 설정은 한 번 pron+web으로 옮긴다(직접 고른 다른 값은 그대로)
    foreignMode: source.foreignModeV !== 2 && (source.foreignMode == null || source.foreignMode === 'pron') ? 'pron+web'
      : FOREIGN_MODES.includes(source.foreignMode) ? source.foreignMode : DEFAULT_LYRICS_SETTINGS.foreignMode,
    foreignModeV: 2,
    autoSync: boolean('autoSync'),
    asrGpu: boolean('asrGpu'),
    showTrackInfo: boolean('showTrackInfo'),
    coverMode,
    videoFit: VIDEO_FITS.includes(source.videoFit) ? source.videoFit : DEFAULT_LYRICS_SETTINGS.videoFit,
    fontFamily: LYRIC_FONTS.includes(source.fontFamily) ? source.fontFamily : DEFAULT_LYRICS_SETTINGS.fontFamily,
    showStatus: boolean('showStatus'),
    alwaysOnTop: boolean('alwaysOnTop'),
    clickThrough: boolean('clickThrough'),
  };
}

function loadLyricsSettings() {
  try {
    return normalizeLyricsSettings(JSON.parse(fs.readFileSync(LYRICS_SETTINGS_FILE(), 'utf8')));
  } catch {
    return { ...DEFAULT_LYRICS_SETTINGS };
  }
}

// 크기 슬라이더를 드래그하면 값이 초당 수십 번 바뀌므로 디스크 쓰기는 묶어서 한 번만 한다
let lyricsSettingsWriteTimer = null;

function writeLyricsSettings() {
  clearTimeout(lyricsSettingsWriteTimer);
  lyricsSettingsWriteTimer = null;
  fs.mkdirSync(path.dirname(LYRICS_SETTINGS_FILE()), { recursive: true });
  fs.writeFileSync(LYRICS_SETTINGS_FILE(), JSON.stringify(lyricsSettings, null, 2));
}

function saveLyricsSettings() {
  clearTimeout(lyricsSettingsWriteTimer);
  lyricsSettingsWriteTimer = setTimeout(writeLyricsSettings, 250);
}

let lyricsWindow = null;
let lyricsSettingsWindow = null; // 플로팅 창의 톱니로 여는 별도 설정 팝업 (플로팅 창과 같은 분위기)
let lyricsServerPort = null;
// 창을 드래그하는 동안에만 히트박스 테두리를 보여주기 위한 상태 — 창이 투명해서 어디를 잡고 있는지
// 알기 어렵다. 드래그는 -webkit-app-region이 OS로 넘기므로 렌더러가 알 수 없고, 메인의 'move'로만 안다.
let lyricsDragging = false;
let lyricsDragTimer = null;
// Windows에서 setAlwaysOnTop의 기본 level('floating')은 창을 작업 표시줄 뒤에 두려고 z-order를 다시
// 끼워 넣는데, 이때 TOPMOST가 풀려 플로팅 창이 메인 창 뒤로 숨는다(Electron 41 실측 — isAlwaysOnTop()=false).
// 'screen-saver' level은 그 경로를 타지 않아 최상위가 유지된다. macOS/Linux에서는 level이 z-order에 영향 없음.
const LYRICS_TOP_LEVEL = process.platform === 'win32' ? 'screen-saver' : 'floating';
let lyricsState = { id: '', title: '', artist: '', status: 'idle', progress: 0, duration: 0, coverUrl: '', volume: 100 };
let lyricsData = null;
let lyricsKey = '';
let lyricsRequestId = 0;
let lyricsLoadingKey = '';
const lyricsCache = new Map();
let lyricsDataSentToMain; // 메인 창(가사 보기 오버레이)에 마지막으로 보낸 가사 객체 — 바뀔 때만 전송

// 창에 보낼 가사: 저장해 둔 연결 정보로 받는 중이면 '가사 연결 중' 자리표시(검색 중과 구분 — 사용자 명세)
let connectingShown = null; // { key, data } — 같은 곡 동안 같은 객체(참조 비교로 다시 보내지 않게)
function shownLyricsData() {
  if (lyricsData || !lyricsKey || !storeConnecting.has(lyricsKey)) return lyricsData;
  if (!connectingShown || connectingShown.key !== lyricsKey) connectingShown = { key: lyricsKey, data: { connecting: true, lines: [] } };
  return connectingShown.data;
}

function sendLyricsToMain() {
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isLoading()) return;
  const data = shownLyricsData();
  if (lyricsDataSentToMain === data) return;
  lyricsDataSentToMain = data;
  mainWindow.webContents.send('lyrics:data', data);
}

// 재생 상태(진행 위치)는 250ms마다 오지만 가사·설정은 바뀔 때만 보낸다. 예전엔 셋을 매번 보내 플로팅 창이
// 초당 4번 설정 전체를 다시 적용(문서 전체 스타일 재계산)하고 가사 줄 DOM을 새로 만들었다 — 게임 프레임 저하 원인.
// 가사·설정은 바뀔 때 늘 새 객체로 교체되므로(제자리 수정 없음) 참조 비교로 충분하다.
// 창은 곡(id·제목·아티스트)이 바뀐 상태를 받으면 가사를 비우므로 그때는 가사를 다시 보낸다.
function sendLyricsToWindow() {
  sendLyricsToMain();
  if (!lyricsWindow || lyricsWindow.isDestroyed() || lyricsWindow.webContents.isLoading()) return;
  if (appTheme && !lyricsWindow.__themeSent) { lyricsWindow.__themeSent = true; lyricsWindow.webContents.send('lyrics:theme', appTheme); }
  const sent = lyricsWindow.__sent || (lyricsWindow.__sent = {});
  const trackKey = `${lyricsState.id}\u0000${lyricsState.title}\u0000${lyricsState.artist}`;
  lyricsWindow.webContents.send('lyrics:state', lyricsState);
  const data = shownLyricsData();
  if (sent.data !== data || sent.trackKey !== trackKey) {
    sent.data = data;
    sent.trackKey = trackKey;
    lyricsWindow.webContents.send('lyrics:data', data);
  }
  if (sent.settings !== lyricsSettings) {
    sent.settings = lyricsSettings;
    lyricsWindow.webContents.send('lyrics:settings', lyricsSettings);
  }
}

// 메인 앱 테마(포인트·배경·패널 색)를 가사 창과 설정 팝업에도 뿌린다 — 재생바·슬라이더·카드 배경이 따라간다
let appTheme = null;

function sendThemeToLyricsWindows() {
  if (!appTheme) return;
  for (const win of [lyricsWindow, lyricsSettingsWindow]) {
    if (!win || win.isDestroyed()) continue;
    win.webContents.send('lyrics:theme', appTheme);
  }
}

// 플로팅 창 설정 UI는 메인 창의 디자인 설정 패널과 별도 설정 팝업 두 곳 — 양쪽에 같은 값을 뿌린다
function sendLyricsSettingsToMain() {
  for (const win of [mainWindow, lyricsSettingsWindow]) {
    if (!win || win.isDestroyed() || win.webContents.isLoading()) continue;
    win.webContents.send('lyrics:settings', lyricsSettings);
  }
}

// 캐시 키는 영상 id 하나로 고정한다. 예전엔 제목까지 넣었는데, 렌더러가 곡 시작 때는 한국어 현지화 제목을,
// 재생 중엔 임베드의 원어 제목을 보내 같은 영상의 키가 둘로 갈렸다 — 다른 제목으로 두 번 찾고 창의 가사가
// '찾음 ↔ 못 찾음'으로 오락가락한 원인. 원어 제목은 altTitle로 받아 검색어에 합친다.
function lyricStateKey(state) {
  if (state.id) return `id:${state.id}`;
  return [state.title, state.artist].join('\u0000').toLowerCase();
}

// 유튜브가 영상에 등록한 저작권 음악 정보(설명란의 '음악' 카드: 곡명·아티스트·앨범). 영상 제목으로 못 찾을 때
// 마지막 수단으로 이 곡명/아티스트로 다시 검색한다. next 응답의 videoAttributeViewModel에 실려 있다.
const videoMusicCache = new Map();

// 같은 응답에서 영상 설명란도 함께 받는다 — 설명란에 적힌 가사는 "그 곡의 가사"일 가능성이 가장 높은 텍스트 가사다.
// 반환: { title, artist, description } (음악 카드가 없으면 title·artist는 빈 문자열)
async function fetchVideoMusicInfo(videoId) {
  if (!videoId) return null;
  if (videoMusicCache.has(videoId)) return videoMusicCache.get(videoId);
  let info = null;
  try {
    const data = await innertube('next', { videoId });
    const text = (x) => (x && (x.content || x.simpleText || (x.runs || []).map((r) => r.text).join(''))) || '';
    info = { title: '', artist: '', description: '' };
    (function walk(node) {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) return node.forEach(walk);
      if (node.attributedDescription && !info.description) info.description = text(node.attributedDescription);
      const vm = node.videoAttributeViewModel;
      if (vm && vm.title && !info.title) {
        info.title = text(vm.title) || String(vm.title);
        info.artist = text(vm.subtitle) || String(vm.subtitle || '');
      }
      for (const value of Object.values(node)) walk(value);
    })(data);
  } catch {}
  videoMusicCache.set(videoId, info);
  return info;
}

// ── 내장 기계 번역 (한국어 가사가 없는 곡 전용 폴백) ──
// 동봉된 M2M100-418M(양자화, models/)을 별도 유틸리티 프로세스(mt-worker.js)에서 돌린다.
// 메인 프로세스에서 돌리면 우선순위를 BELOW_NORMAL까지밖에 못 내려(UI·오디오 공유) 게임 프레임이
// 30%+ 떨어졌다 — 워커는 IDLE 우선순위 + 1스레드라 전면 앱이 항상 CPU를 먼저 가져간다.
// 줄당 수 초 걸리므로 백그라운드로 진행하며 4줄마다 화면을 갱신하고, 곡별 결과는 userData/mt-cache에 저장한다.
let mtWorker = null;
let mtWorkerIdleTimer = null;
let mtJobSeq = 0;
const mtJobs = new Map(); // id → { onLine(index, ko), resolve, reject }

function getMtWorker() {
  clearTimeout(mtWorkerIdleTimer);
  if (!mtWorker) {
    const { utilityProcess } = require('electron');
    mtWorker = utilityProcess.fork(path.join(SRC_DIR, 'worker', 'lyrics-worker.js'), [], { serviceName: 'lyrics-mt' });
    mtWorker.on('message', (msg) => {
      const job = msg && mtJobs.get(msg.id);
      if (!job) return;
      if (msg.type === 'line') job.onLine(msg.index, msg.ko);
      else if (msg.type === 'done') {
        mtJobs.delete(msg.id);
        if (msg.error) job.reject(new Error(msg.error)); else job.resolve(msg.result);
      }
    });
    mtWorker.on('exit', () => {
      mtWorker = null;
      for (const job of mtJobs.values()) job.reject(new Error('mt worker exited'));
      mtJobs.clear();
    });
  }
  return mtWorker;
}

// 워커가 살아 있는 동안 모델이 600MB+ RAM을 점유하므로, 마지막 번역 후 5분 유휴가 지나면 프로세스째 내린다
function scheduleMtWorkerStop() {
  clearTimeout(mtWorkerIdleTimer);
  mtWorkerIdleTimer = setTimeout(() => {
    if (augmentInFlight.size > 0 || !mtWorker || syncEngine.busy || captureTimer) return;
    try { mtWorker.kill(); } catch {}
    mtWorker = null;
  }, 5 * 60 * 1000);
}

// lines: 줄별 번역 원문(빈 문자열 = 생략), 줄마다 onLine(index, ko) 호출, 전체 완료 시 resolve
function runMtJob(lines, src, onLine, onStart, order) {
  return new Promise((resolve, reject) => {
    const id = ++mtJobSeq;
    if (onStart) onStart(id);
    mtJobs.set(id, { onLine, resolve, reject });
    try { getMtWorker().postMessage({ id, lines, src, order }); } catch (err) { mtJobs.delete(id); reject(err); }
  });
}

// 일본어 원문 줄들 → 한글 발음 줄들 (워커에서 kuromoji 사전으로, 곡당 수 밀리초)
function runPronJob(lines) {
  return new Promise((resolve, reject) => {
    const id = ++mtJobSeq;
    mtJobs.set(id, { onLine: () => {}, resolve, reject });
    try { getMtWorker().postMessage({ id, type: 'pron', lines }); } catch (err) { mtJobs.delete(id); reject(err); }
  });
}

// 가사 전체에서 원어를 추정한다 (m2m100의 src_lang)
function detectSourceLang(lines) {
  const text = lines.map((line) => line.text).join(' ');
  if (/[ぁ-んァ-ン]/.test(text)) return 'ja';
  if (/[\u4e00-\u9fff]/.test(text)) return 'zh';
  if (/[а-яА-Я]/.test(text)) return 'ru';
  return 'en';
}

// 캐시: 곡(출처-id)별 {pron: [...], ko: [...](내장 모델), web: [...](웹 번역)}. v1(mt-cache)은 루프에 빠진 번역
// ("나 나 나 …"), v2는 번역 잡 두 개가 한 생성 시퀀스를 같이 써 뒤섞인 번역(v1.32.0)이 섞여 있어 버린다.
function mtCachePath(data) {
  const dir = path.join(app.getPath('userData'), 'mt-cache-v3');
  return { dir, file: path.join(dir, `${data.source || 'x'}-${String(data.id || 'x').replace(/[^\w-]/g, '_')}.json`) };
}

// 의성어·추임새 줄("ラララ", "Na na na", "oh oh")은 번역하지 않는다 — 작은 모델이 루프에 빠지는 주범이고 뜻도 없다
function isVocalization(text) {
  const core = String(text || '').toLowerCase().replace(/[\s\p{P}\p{S}ー〜~]/gu, '');
  if (!core) return true;
  return new Set(core).size <= 3 || /^(?:la|na|oh|ah|uh|yeah|wow|woo|hey|ooh|la-|ラ|ナ|ア|オ|ウ|ラン)+$/i.test(core);
}

// 보강 전 원본 가사 (모드를 바꿔 다시 붙일 때 쓴다). 이전 보강 표시(augmented)도 지운다 — 남겨 두면 '원어만'으로
// 돌린 곡이 예전 모드 이름을 달고 있어, 그 모드로 다시 돌아왔을 때 보강이 끝난 것으로 보고 건너뛴다
function baseLyrics(data) {
  if (!data || !data.baseLines) return data;
  const { baseLines, augmented, ...rest } = data;
  return { ...rest, lines: baseLines };
}

// ── 외국어 가사 보강: 한국어가 없는 가사에 원문 아래 줄로 한글 발음(일본어)·기계 번역을 붙인다 ──
// 설정 foreignMode: pron(원어+발음, 기본) | pron+web | web | pron+tr | tr | off. 영어(라틴 문자) 가사는 둘 다 하지 않는다.
// 발음은 사전 기반이라 즉시 붙는다. 웹 번역은 묶음(약 400자)마다, 내장 모델 번역은 한 줄씩(줄당 1~2초) 채워진다.
const augmentInFlight = new Set();
let mtCacheWrites = 0;
// 곡마다 세대 번호 — 표시 모드를 바꾸면 세대가 올라가 이전 작업은 화면을 건드리지 못하고, 진행 중 번역은 취소한다
const augmentGen = new Map(); // key → number
const mtJobOfKey = new Map(); // key → 진행 중인 번역 잡 id

function cancelForeignWork(key) {
  augmentGen.set(key, (augmentGen.get(key) || 0) + 1);
  const jobId = mtJobOfKey.get(key);
  if (jobId && mtWorker) { try { mtWorker.postMessage({ type: 'cancel', id: jobId }); } catch {} }
  mtJobOfKey.delete(key);
  for (const k of [...augmentInFlight]) if (k.startsWith(`${key}|`)) augmentInFlight.delete(k);
}

function foreignPlan(data) {
  const mode = lyricsSettings.foreignMode;
  if (!data || data.unavailable || data.hasKorean || !(data.lines || []).length || mode === 'off') return null;
  const lang = detectSourceLang(data.lines);
  if (lang === 'en') return null;
  const parts = mode.split('+');
  const plan = { mode, lang, pron: parts.includes('pron') && lang === 'ja', tr: parts.includes('tr'), web: parts.includes('web') };
  return plan.pron || plan.tr || plan.web ? plan : null;
}

async function augmentForeignLyrics(key, data) {
  const base = baseLyrics(data);
  const plan = foreignPlan(base);
  if (!plan) return;
  const jobKey = `${key}|${plan.mode}`;
  if (augmentInFlight.has(jobKey)) return;
  augmentInFlight.add(jobKey);
  const gen = augmentGen.get(key) || 0;
  const n = base.lines.length;
  const originals = base.lines.map((line) => String(line.text || '').split('\n')[0].trim());
  try {
    const { dir, file } = mtCachePath(base);
    let cache = { ...(base.augmentCache || {}) }; // 가사 저장본에 함께 저장된 발음·번역
    try { cache = { ...cache, ...(JSON.parse(fs.readFileSync(file, 'utf8')) || {}) }; } catch {}
    const saveCache = () => {
      try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, JSON.stringify(cache)); } catch {}
      if (++mtCacheWrites % 50 === 0) pruneMtCache();
    };
    let pron = plan.pron && Array.isArray(cache.pron) && cache.pron.length === n ? cache.pron : null;
    const field = plan.web ? 'web' : 'ko'; // 웹 번역과 내장 모델 번역은 따로 캐시한다
    const translating = plan.tr || plan.web;
    const koDone = translating && Array.isArray(cache[field]) && cache[field].length === n;
    const ko = translating ? (koDone ? cache[field] : new Array(n).fill('')) : null;
    let webFailed = false;
    // final: 이 모드의 보강이 끝났다는 표시(augmented = 모드). 덜 된 결과(곡이 바뀌어 취소된 번역, 실패한 웹 번역)는
    // 표시만 하고 끝났다고 적지 않는다 — 그래야 그 곡을 다시 틀 때 이어서 번역한다(예전엔 반쯤 된 번역이 그대로 남았다)
    const publish = (final) => {
      // 그새 모드를 바꿨으면(세대가 올라감) 이 작업은 화면을 건드리지 않는다 — 끈 번역이 다시 나타나지 않게
      if ((augmentGen.get(key) || 0) !== gen || lyricsSettings.foreignMode !== plan.mode) return;
      // 그새 자동 싱크가 시각을 바꿨으면 그 시각을 쓴다(보강이 끝날 때 옛 시각으로 되돌리지 않게)
      const latest = lyricsCache.get(key);
      const fresh = latest && !latest.unavailable && latest.lines && latest.lines.length === n && latest.source === base.source
        && String(latest.id) === String(base.id) ? latest : null;
      const baseLines = fresh ? (fresh.baseLines || fresh.lines).map((l, i) => ({ ...base.lines[i], time: l.time })) : base.lines;
      const lines = baseLines.map((line, i) => {
        const parts = [line.text];
        if (pron && pron[i] && pron[i] !== originals[i]) parts.push(pron[i]);
        if (ko && ko[i]) parts.push(ko[i]);
        return { ...line, text: parts.join('\n') };
      });
      const next = {
        ...base, ...(fresh ? { sync: fresh.sync, origin: fresh.origin, fromStore: fresh.fromStore, plain: fresh.plain, roughFor: fresh.roughFor } : {}),
        lines, baseLines, augmented: final ? plan.mode : `${plan.mode}…`,
        // 한글 줄이 찾은 가사가 아니라 번역이면 가사 창·가사 보기에서 제목 옆에 '번역 결과'로 표시한다
        machineTranslated: !!(ko && ko.some(Boolean)),
        translatedBy: plan.web ? 'web' : 'model',
        fallbackNotice: webFailed ? '한글 가사 없음 · 웹 번역 실패' : plan.web ? '한글 가사 없음 · 웹 번역'
          : plan.tr ? '한글 가사 없음 · 기계 번역' : '한글 가사 없음 · 발음 표기',
      };
      lyricsCache.set(key, next);
      if (key === lyricsKey) { lyricsData = next; sendLyricsToWindow(); }
    };
    if (plan.pron && !pron) {
      try { pron = await runPronJob(originals); } catch { pron = null; }
      if (pron && pron.length === n) { cache.pron = pron; saveCache(); } else pron = null;
    }
    publish(!translating || koDone);
    const sources = originals.map((t) => (t && !hasHangul(t) && !isVocalization(t) ? t : ''));
    if (plan.web && !koDone) {
      // 네트워크 작업이라 CPU를 거의 안 쓰고 다른 곡의 작업과 겹쳐도 된다 (미리 찾기에서도 돌린다)
      const { ko: out, complete } = await webTranslateLines(sources, (partial) => {
        partial.forEach((text, i) => { if (text) ko[i] = text; });
        publish(false);
      });
      if ((augmentGen.get(key) || 0) !== gen) return;
      out.forEach((text, i) => { if (text) ko[i] = text; });
      webFailed = !complete && !ko.some(Boolean);
      if (complete) { cache.web = ko; saveCache(); }
      publish(complete);
    }
    if (plan.tr && !koDone) {
      // 다른 곡의 번역이 아직 돌고 있으면 취소한다 — 번역기는 한 번에 한 줄만 처리하므로 지금 곡이 밀리지 않게
      // (이전 곡은 다시 틀 때 처음부터 다시 번역한다; 완성된 곡만 캐시된다)
      for (const otherKey of [...mtJobOfKey.keys()]) if (otherKey !== key) cancelForeignWork(otherKey);
      // 지금 재생 중인 줄부터 번역한다(줄당 1~2초라 처음부터 하면 곡 중간에 켰을 때 한참 기다린다)
      let start = 0;
      if (!base.plain && key === lyricsKey) {
        const now = (lyricsState.progress || 0) + 1500;
        base.lines.forEach((line, i) => { if (line.time <= now) start = i; });
      }
      const order = [...Array(n).keys()].slice(start).concat([...Array(start).keys()]);
      await runMtJob(sources, plan.lang, (i, text) => {
        ko[i] = text;
        if (text && key === lyricsKey) publish(false); // 한 줄 될 때마다 바로 보인다 (곡이 바뀌었으면 캐시만 채운다)
      }, (jobId) => mtJobOfKey.set(key, jobId), order);
      if ((augmentGen.get(key) || 0) !== gen) return; // 도중에 취소됨 — 덜 된 번역은 캐시하지 않는다
      mtJobOfKey.delete(key);
      cache.ko = ko;
      saveCache();
      publish(true);
    }
  } catch {} finally {
    augmentInFlight.delete(jobKey);
    if (augmentInFlight.size === 0 && mtWorker) scheduleMtWorkerStop();
  }
}

// 표시 모드를 바꾸면 지금 곡에 바로 다시 적용한다 (원어만으로 돌아가는 경우 포함)
function reapplyForeignMode() {
  if (!lyricsKey || !lyricsData || lyricsData.unavailable) return;
  cancelForeignWork(lyricsKey); // 진행 중 번역 취소 + 이전 작업의 화면 갱신 차단
  const base = baseLyrics(lyricsData);
  if (base !== lyricsData) {
    lyricsData = base;
    lyricsCache.set(lyricsKey, base);
    sendLyricsToWindow();
  }
  augmentForeignLyrics(lyricsKey, base);
}

// ── 텍스트 가사 · 자동 싱크 · 가사 저장소 ──
// 흐름: 가사가 정해지면 activateLyrics() — 텍스트 가사(싱크 없음)는 곡 전체 길이에 같은 간격으로 놓은 1차(대략) 싱크로
// 바로 띄우고, 자동 싱크가 켜져 있으면 그 곡을 SyncEngine(lyrics-sync.js)에 올린다. 임베드·직접 재생 웹뷰 안의 오디오
// 가드(audio-guard.js)가 재생되는 소리를 16kHz로 쌓아 두면 pollCapture()가 2초마다 가져와 엔진에 넣고, 30초 창마다
// 음성 인식(whisper, 가사 워커) → 가사 후보 정렬(lyrics-align.js) 결과가 applySyncResult()로 온다.
// - 텍스트 가사: 들은 구간까지 정밀 싱크로 바뀌고(나머지는 대략), 다 들으면 'auto'.
// - 싱크 가사(DB): 소리로 곡이 맞는지 확인하고, 시각이 통째로 밀려 있으면(뮤비 인트로 등) 그만큼 옮긴다.
// - 후보가 여럿이면 소리와 맞는 쪽으로 바꾼다(다른 곡 가사는 연속 일치율 0~6%, 맞는 가사 30~85% — 실측).
// - 게스트 로컬 재생목록 곡이면 결과(가사 연결 정보·싱크)를 lyrics-store에 저장 → 다음엔 검색·인식 없이 바로.
// 음성 인식 스레드: 코어가 넉넉하면 4(IDLE 우선순위라 게임 등 전면 앱이 먼저 CPU를 가져간다) — 4스레드 창당 약 5초,
// 2스레드 약 8초(실측, 같은 PC의 Windows는 1.4배 느림)
const ASR_THREADS = os.cpus().length >= 16 ? 6 : os.cpus().length >= 12 ? 4 : os.cpus().length >= 8 ? 3 : 2;
const SYNC_CAL_MS = 250; // 정렬 시각 보정: 실측에서 정답보다 0.38초 이르게 나온다(화면은 225ms 앞서 고르므로 조금만 늦춘다)
let lyricsStore = null;
let asrReady = false;
// videoId → { candidates: [보강 전 가사], chosen, userSelected, extras, extrasMerged, doneWindows, complete, fromStore, lastSaveAt }
const syncMeta = new Map();

function runWorkerJob(payload) {
  return new Promise((resolve, reject) => {
    const id = ++mtJobSeq;
    mtJobs.set(id, { onLine: () => {}, resolve, reject });
    try { getMtWorker().postMessage({ ...payload, id }); } catch (err) { mtJobs.delete(id); reject(err); }
  }).finally(() => scheduleMtWorkerStop());
}

// ── 다른 프로그램(게임 등)을 쓰는 동안 양보 ──
// 우리 창이 하나도 포커스를 갖고 있지 않으면(= 다른 프로그램이 앞에 있음) 자동 싱크 계산을 조용히 돌린다: 음성 인식은
// 그래픽카드 대신 CPU 2스레드(IDLE), 미리 듣기는 약 3배속. 실측(RTX 4060 노트북, DJMAX 실행 중): 그래픽카드 판은 30초 창마다
// VRAM을 +817MB 올렸다 내리고 GPU 사용률 50→70%·전력 35→49W가 1초쯤 치솟는다(곡당 8~9번) — 게임 프레임이 끊기는 형태다.
// CPU 2스레드는 창당 12.5초(CPU 23초)로 느리지만 우선순위가 가장 낮아 게임이 먼저 가져가고 순간 치솟음이 없다(28초 소리를
// 12.5초에 — 재생보다는 빠르다). 화면 모드(전체 화면 여부)로 판정하지 않는다: 플로팅 가사를 게임 위에 띄우려면 게임이
// '전체 화면 창 모드'여야 하고(독점 전체 화면 위에는 다른 창이 못 뜬다) 사용자는 늘 그 모드로 한다 — 전체 화면 판정은 그
// 모드를 놓칠 수 있다(사용자 지적, v1.40.0). 앞에 있는 게 우리 창인지만 보면 어떤 모드든 맞는다. 플로팅 창은 클릭 통과·
// showInactive라 포커스를 가져가지 않는다. 대가: 앱을 뒤에 두고 다른 일을 할 때도 계산이 느려진다(그래도 재생보다는 빠르다).
function othersInFront() {
  return !BrowserWindow.getFocusedWindow();
}

const syncEngine = new SyncEngine({
  runAsr: (job) => {
    const quiet = othersInFront();
    return runWorkerJob({ type: 'asr', pcm: job.pcm, lang: job.lang, offsetMs: job.offsetMs, prompt: job.prompt, durationMs: job.durationMs, threads: quiet ? 2 : ASR_THREADS, gpu: lyricsSettings.asrGpu && !quiet });
  },
  runAlign: (job) => runWorkerJob({ type: 'align', candidates: job.candidates.map((c) => ({ lines: c.lines })), heard: job.heard, durationMs: job.durationMs, heardUntil: job.heardUntil }),
  onResult: (vid, r) => applySyncResult(vid, r),
});

// 가사의 노래 언어(원문 줄 기준) — 음성 인식 언어 지정
function lyricsLang(data) {
  const text = (data.lines || []).map((l) => String(l.text || '').split('\n')[0]).join(' ');
  if (/[぀-ヿ]/.test(text)) return 'ja';
  if (/[가-힣]/.test(text)) return 'ko';
  if (/[一-鿿]/.test(text)) return 'zh';
  return /[a-z]/i.test(text) ? 'en' : 'auto';
}

// 줄 시각만 바꾼다(보강된 가사면 원본 줄도 같이)
function withTimes(data, times) {
  const set = (lines) => lines.map((l, i) => ({ ...l, time: times[i] != null ? Math.max(0, Math.round(times[i])) : l.time }));
  const out = { ...data, lines: set(data.lines) };
  if (data.baseLines && data.baseLines.length === data.lines.length) out.baseLines = set(data.baseLines);
  return out;
}

// 1차(대략) 싱크: 텍스트 가사를 곡 전체 시간에 같은 간격으로 놓는다(소리 연산 없음). 곡 길이를 알게 되면 다시 놓는다.
function prepareLyrics(data, durationMs) {
  if (!data || data.unavailable || !(data.lines || []).length) return data;
  if (data.plain || (data.origin === 'text' && data.sync && data.sync.kind === 'rough')) {
    const dur = durationMs > 0 ? durationMs : data.lines.length * 4000;
    if (!data.plain && data.roughFor === dur) return data;
    return { ...withTimes(data, evenTimes(data.lines.length, 0, dur)), plain: false, origin: 'text', roughFor: dur, sync: { kind: 'rough', progress: 0 } };
  }
  if (!data.origin) return { ...data, origin: 'synced', sync: data.sync || { kind: 'db' } };
  return data;
}

// 검색 후보 → 정렬 후보(보강 전, 표시용 꼬리표 제거)
function candidateOf(c) {
  const base = baseLyrics(c) || c;
  const { match, augmented, machineTranslated, translatedBy, fallbackNotice, augmentCache, ...rest } = base;
  return { ...rest, origin: rest.origin || (rest.plain ? 'text' : 'synced') };
}

function sameBody(a, b) {
  const fp = (x) => (x.lines || []).map((l) => String(l.text || '').split('\n')[0]).join('\n');
  return a.source === b.source && String(a.id) === String(b.id) ? true : fp(a) === fp(b);
}

// 가사가 정해질 때마다(검색 결과·캐시·저장본·직접 선택) — 1차 싱크 적용 + 자동 싱크 대상 등록
function activateLyrics(key, data, opts = {}) {
  const vid = key.startsWith('id:') ? key.slice(3) : '';
  const prepared = prepareLyrics(data, lyricsState.duration);
  if (!vid || !prepared || prepared.unavailable || !(prepared.lines || []).length) {
    syncEngine.setCurrent(vid, null);
    updateCapture();
    return prepared;
  }
  let meta = syncMeta.get(vid);
  if (!meta || opts.reset) {
    const alt = searchAlternatives.get(key) || {};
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
  if (lyricsSettings.autoSync && asrReady && !meta.complete && !prepared.timeline) {
    syncEngine.setCurrent(vid, { durationMs: lyricsState.duration, lang: lyricsLang(meta.candidates[meta.chosen]), candidates: meta.candidates, doneWindows: meta.doneWindows });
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
  const cached = lyricsCache.get(key);
  let display = timed;
  if (!timed.unavailable && !switched && cached && cached.baseLines && cached.baseLines.length === timed.lines.length
    && cached.source === timed.source && String(cached.id) === String(timed.id)) {
    // 발음·번역 줄은 그대로 두고 시각만 바꾼다
    display = { ...cached, sync: timed.sync, origin: timed.origin, plain: false, lines: cached.lines.map((l, i) => ({ ...l, time: timed.lines[i].time })), baseLines: timed.lines };
  }
  if (meta.fromStore) display = { ...display, fromStore: true };
  lyricsCache.set(key, display);
  if (key === lyricsKey) { lyricsData = display; sendLyricsToWindow(); }
  const planNow = !display.unavailable && foreignPlan(baseLyrics(display));
  if (!display.unavailable && (switched || !display.augmented) && (key === lyricsKey || !(planNow && planNow.tr))) augmentForeignLyrics(key, display);
  saveLyricsToStore(vid, timed, r.complete);
  updateCapture();
}

// 저장용: 표시용 꼬리표 제거
function stripLyricsForStore(d) {
  const { baseLines, augmented, machineTranslated, translatedBy, fallbackNotice, match, fromStore, augmentCache, ...rest } = d;
  return rest;
}

// 로컬 재생목록 곡이면 가사 연결 정보·싱크·들은 글자를 저장한다(20초마다·다 들었을 때·처음 정해졌을 때)
function saveLyricsToStore(vid, data, complete, force = false) {
  if (!lyricsStore || !lyricsStore.isLocalVideo(vid)) return;
  const meta = syncMeta.get(vid);
  const now = Date.now();
  if (!force && !complete && meta && now - (meta.lastSaveAt || 0) < 20000) return;
  if (meta) meta.lastSaveAt = now;
  const base = baseLyrics(data) || data;
  // 본문은 저장하지 않는다 — lyrics-store가 출처·id(연결 정보)와 줄 시각만 남긴다
  lyricsStore.put(vid, {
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
  if (lyricsStore && vid) lyricsStore.put(vid, { data: { unavailable: true, notFound: true, lines: [] }, doneWindows: [], complete: false });
}

// ── 저장본 → 표시 (검색·인식 없이) ──
// 저장본은 가사 본문이 아니라 연결 정보(출처·id + 줄 시각)다. 그 출처에서 그 가사만 받아(검색 없음, 알송 수십 ms) 시각을 입힌다 —
// 그동안 창에는 '가사 연결 중'(검색 중과 구분). 받은 본문이 저장 때와 다르면(출처에서 고쳐짐·지워짐) 연결 정보를 버리고 새로 찾는다.
// 예전 판(v1)의 본문 통째 저장본·직접 붙여넣은 가사·못 찾음은 받을 것 없이 바로.
const storeConnecting = new Map(); // key → Promise<가사|null>
const storeConnectFailed = new Set(); // 이번 실행에서 연결에 실패한 key — 같은 곡에서 다시 시도하지 않고 검색으로

function peekStoredLyrics(state, key) {
  if (!lyricsStore || !state.id || storeConnectFailed.has(key)) return null;
  const stored = lyricsStore.get(state.id);
  if (!stored) return null;
  const d = stored.data;
  if (d && d.notFound && !(Date.now() - Date.parse(stored.savedAt || '') < NOT_FOUND_TTL_MS)) return null;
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
  if (storeConnecting.has(key)) return storeConnecting.get(key);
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
    if (variants.length && lyricsStore) lyricsStore.remove(state.id);
    return null;
  })().catch(() => null).then((data) => {
    storeConnecting.delete(key);
    // 성공하면 부른 쪽이 가사를 띄운다(여기서 보내면 '찾는 중'이 한 순간 끼어든다). 실패면 '연결 중'을 거두고 검색으로
    if (!data) { storeConnectFailed.add(key); if (key === lyricsKey) sendLyricsToWindow(); }
    return data;
  });
  storeConnecting.set(key, promise);
  if (key === lyricsKey) sendLyricsToWindow(); // '가사 연결 중'
  return promise;
}

// 사용자가 "가사 삭제" — 저장본·캐시를 지우고 이번 실행에서는 다시 찾지 않는다(다시 찾기로 찾을 수 있다)
function deleteCurrentLyrics() {
  const vid = lyricsState.id;
  if (!vid || !lyricsKey) return false;
  if (lyricsStore) lyricsStore.remove(vid);
  syncEngine.drop(vid);
  syncMeta.delete(vid);
  searchAlternatives.delete(lyricsKey);
  const data = { unavailable: true, deleted: true, lines: [] };
  lyricsCache.set(lyricsKey, data);
  lyricsData = data;
  sendLyricsToWindow();
  updateCapture();
  return true;
}

// ── 미리 듣기(분석 관리자) ──
// 숨은 임베드(미리 듣기 전용 숨은 창 analysisWindow의 analysis.html, URL에 ymp=analysis)로 곡을 약 5.5~6배속으로 재생하며
// 소리를 받는다(analysis-capture.js — 음높이 보존 끔 → 원래 시간축 16kHz). 지금 곡(싱크 미완)을 먼저, 그다음 미리 찾은 다음 곡.
// 곡 길이의 약 1/5에 소리를 다 받으므로, 지금 곡은 재생보다 훨씬 앞서 정밀 싱크가 끝나고 다음 곡은 시작 전에 끝난다.
// 임베드가 막힌 곡(오류 150 등)은 실패로 표시하고 예전처럼 재생 중 실시간 받기로 한다.
const ANALYSIS_CODE = fs.readFileSync(path.join(SRC_DIR, 'inject', 'analysis-capture.js'), 'utf8');
const analysis = { vid: '', startedAt: 0, lastProgressAt: 0, lastT: 0, injected: false, timer: null, queue: [], done: new Set(), failed: new Set() };

function analysisEligible(vid) {
  const meta = vid && syncMeta.get(vid);
  return !!(meta && !meta.complete && meta.candidates.length && syncEngine.videos.has(vid)
    && !analysis.done.has(vid) && !analysis.failed.has(vid) && lyricsSettings.autoSync && asrReady);
}

// 이 곡의 소리를 미리 듣기가 맡고 있다(실시간 받기는 끈다 — 두 방식의 시각이 0.2초쯤 달라 섞으면 안 된다)
function analysisCovers(vid) {
  return analysis.vid === vid || analysis.done.has(vid);
}

function requestAnalysis(vid, priority) {
  if (!vid) return;
  analysis.queue = analysis.queue.filter((v) => v !== vid);
  if (priority === 'current') analysis.queue.unshift(vid); else analysis.queue.push(vid);
  startNextAnalysis();
}

// 미리 듣기 전용 숨은 창 — 만들자마자 창 단위로 음소거(setAudioMuted)한다. 분석 임베드는 뜨자마자 유튜브 자체 음량(앱 볼륨
// 무시)으로 1배속 자동 재생을 시작하고, 소리 받기 코드(analysis-capture.js)를 심기 전까지 그 소리가 스피커로 나갔다 —
// "볼륨과 무관하게 소리가 100으로 튄다"(사용자 신고, 2026-10-11; 실측: 주입 전 paused=false·muted=false·volume 0.496).
// 창 단위 음소거는 페이지가 무엇을 하든 스피커 출력만 막고, Web Audio로 받는 소리는 그대로다(실측: 음소거 중 5초에 53조각).
let analysisWindow = null;

function loadAnalysisFrame(vid, startSec) {
  if (!vid) {
    if (analysisWindow && !analysisWindow.isDestroyed()) analysisWindow.destroy();
    analysisWindow = null;
    return;
  }
  if (!analysisWindow || analysisWindow.isDestroyed()) {
    analysisWindow = new BrowserWindow({
      show: false, width: 320, height: 180, skipTaskbar: true, focusable: false,
      webPreferences: { backgroundThrottling: false },
    });
    analysisWindow.webContents.setAudioMuted(true); // 첫 탐색 전에 — 이후 탐색에도 유지된다
    const win = analysisWindow;
    win.on('closed', () => { if (analysisWindow === win) analysisWindow = null; });
  }
  analysisWindow.loadURL(`http://127.0.0.1:${lyricsServerPort}/analysis.html?v=${encodeURIComponent(vid)}&start=${Math.max(0, Math.floor(startSec) || 0)}`).catch(() => {});
}

function findAnalysisFrame(vid) {
  if (!analysisWindow || analysisWindow.isDestroyed()) return null;
  try {
    return analysisWindow.webContents.mainFrame.framesInSubtree.find((f) => typeof f.url === 'string' && f.url.includes('ymp=analysis') && f.url.includes(`/embed/${vid}`)) || null;
  } catch { return null; }
}

function startNextAnalysis() {
  if (analysis.vid || !mainWindow || mainWindow.isDestroyed()) return;
  // 지금 곡이 아직이면 그것부터 — 아니면 대기열 순서
  const cur = lyricsState.id;
  const vid = analysisEligible(cur) ? cur : analysis.queue.find(analysisEligible);
  analysis.queue = analysis.queue.filter((v) => v !== vid && analysisEligible(v));
  if (!vid) return;
  Object.assign(analysis, { vid, startedAt: Date.now(), lastProgressAt: Date.now(), lastT: 0, injected: false });
  // 이미 들은 데까지(저장본의 확정 지점) 건너뛰어 받는다 — 예전엔 끝 몇 초만 남은 곡도 처음부터 다시 받았다
  const ev = syncEngine.videos.get(vid);
  const startSec = ev && ev.at > 5000 ? Math.floor(ev.at / 1000) - 2 : 0;
  loadAnalysisFrame(vid, startSec);
  clearInterval(analysis.timer);
  analysis.timer = setInterval(pollAnalysis, 1000);
  updateCapture();
}

function finishAnalysis(ok) {
  const vid = analysis.vid;
  clearInterval(analysis.timer);
  analysis.timer = null;
  if (vid) (ok ? analysis.done : analysis.failed).add(vid);
  analysis.vid = '';
  loadAnalysisFrame(null);
  updateCapture();
  setTimeout(startNextAnalysis, 500);
}

let analysisPolling = false;
async function pollAnalysis() {
  const vid = analysis.vid;
  if (!vid || analysisPolling) return;
  analysisPolling = true;
  try {
    const now = Date.now();
    // 곡 싱크가 이미 끝났거나(저장본·실시간으로) 대상에서 빠졌으면 그만
    const meta = syncMeta.get(vid);
    if (!meta || meta.complete || !syncEngine.videos.has(vid)) { finishAnalysis(true); return; }
    const frame = findAnalysisFrame(vid);
    if (!frame) { if (now - analysis.startedAt > 15000) finishAnalysis(false); return; }
    if (!analysis.injected) {
      // 소리만 받으면 되므로 영상은 최저 화질(144p) — 5.5배속 디코딩 부담을 줄인다
      capEmbedQuality(frame, 'tiny');
      const slow = othersInFront();
      try {
        await frame.executeJavaScript(`window.__ympAnalysisSlow = ${slow};\n${ANALYSIS_CODE}`);
        analysis.injected = true;
        analysis.slow = slow;
      } catch {}
      return;
    }
    // 다른 프로그램이 앞에 오거나 빠지면 배속도 따라 바꾼다(그동안 약 3배속 — 음성 인식이 CPU라 그보다 빨리 받아도 쓰지 못한다)
    const slow = othersInFront();
    if (analysis.slow !== slow) {
      analysis.slow = slow;
      frame.executeJavaScript(`window.__ympAnalysisSetSlow && window.__ympAnalysisSetSlow(${slow})`).catch(() => {});
    }
    let r = null;
    try { r = await frame.executeJavaScript('window.__ympAnalysisTake ? window.__ympAnalysisTake() : null'); } catch {}
    if (!r) return;
    const v = syncEngine.videos.get(vid);
    if (r.duration > 0 && v && !(v.durationMs > 0)) syncEngine.ensure(vid, { durationMs: r.duration * 1000 });
    for (const c of r.chunks || []) {
      if (typeof c.b64 !== 'string') continue;
      const buf = Buffer.from(c.b64, 'base64');
      const ab = new ArrayBuffer(buf.length - (buf.length % 2));
      new Uint8Array(ab).set(buf.subarray(0, ab.byteLength));
      const pcm = new Int16Array(ab);
      syncEngine.feed(vid, Number(c.t) - pcm.length / 16000, pcm);
      if (Number(c.t) > analysis.lastT) { analysis.lastT = Number(c.t); analysis.lastProgressAt = now; }
    }
    const durMs = v ? v.durationMs : 0;
    if (r.done || (durMs > 0 && analysis.lastT * 1000 >= durMs - 1500)) { finishAnalysis(true); return; }
    if (r.error && !analysis.lastT) { finishAnalysis(false); return; }
    if (now - analysis.lastProgressAt > 15000) finishAnalysis(analysis.lastT > 0);
  } finally {
    analysisPolling = false;
  }
}

// 미리 찾은 다음 곡을 자동 싱크 대상으로 올린다(지금 곡이 되기 전에 미리 듣기로 싱크를 끝내 두게)
function registerSyncTarget(vid, data, durationMs) {
  const key = `id:${vid}`;
  if (!vid || !data || data.unavailable || data.timeline || !(data.lines || []).length || syncMeta.has(vid) || !lyricsSettings.autoSync || !asrReady) return;
  const alt = searchAlternatives.get(key) || {};
  const prepared = prepareLyrics(data, durationMs);
  const candidates = [candidateOf(prepared)];
  for (const c of alt.alternatives || []) { const cc = candidateOf(c); if (!candidates.some((x) => sameBody(x, cc))) candidates.push(cc); }
  syncMeta.set(vid, { candidates, chosen: 0, userSelected: false, extras: alt.extras || null, extrasMerged: !alt.extras, doneWindows: [], complete: false, fromStore: false, lastSaveAt: 0 });
  syncEngine.ensure(vid, { durationMs, lang: lyricsLang(candidates[0]), candidates });
  requestAnalysis(vid, 'next');
}

// ── 소리 받기(오디오 가드 → 엔진) ──
let captureTimer = null;

function wantCapture() {
  const vid = lyricsState.id;
  const meta = vid && syncMeta.get(vid);
  return !!(lyricsSettings.autoSync && asrReady && meta && !meta.complete && meta.candidates.length && syncEngine.videos.has(vid) && !analysisCovers(vid));
}

function updateCapture() {
  const want = wantCapture();
  if (!!audioState.capture !== want) {
    audioState = { ...audioState, capture: want };
    pushAudioState();
  }
  if (want && !captureTimer) captureTimer = setInterval(pollCapture, 2000);
  else if (!want && captureTimer) { clearInterval(captureTimer); captureTimer = null; }
}

async function pollCapture() {
  for (const f of audioFrames()) {
    let r = null;
    try { r = await f.executeJavaScript('window.__ympCapTake ? window.__ympCapTake() : null'); } catch {}
    if (!r || !Array.isArray(r.chunks)) continue;
    for (const c of r.chunks) {
      const vid = c.vid || lyricsState.id;
      if (!syncEngine.videos.has(vid) || typeof c.b64 !== 'string') continue;
      const buf = Buffer.from(c.b64, 'base64');
      const ab = new ArrayBuffer(buf.length - (buf.length % 2));
      new Uint8Array(ab).set(buf.subarray(0, ab.byteLength));
      const pcm = new Int16Array(ab);
      syncEngine.feed(vid, Number(c.t) - pcm.length / (r.rate || 16000), pcm);
    }
  }
}

// 번역 캐시(mt-cache-v3)는 곡마다 파일이 하나씩 쌓인다 — 오래된 것부터 400개만 남긴다(용량이 계속 늘지 않게)
function pruneMtCache() {
  try {
    const dir = path.join(app.getPath('userData'), 'mt-cache-v3');
    const files = fs.readdirSync(dir).map((name) => {
      const file = path.join(dir, name);
      return { file, mtime: fs.statSync(file).mtimeMs };
    }).sort((a, b) => b.mtime - a.mtime);
    for (const f of files.slice(400)) { try { fs.unlinkSync(f.file); } catch {} }
  } catch {}
}

// 같은 곡을 두 번 찾지 않도록 진행 중인 검색을 공유한다 (미리 찾기 ↔ 재생 시작이 겹칠 때)
const lyricsInflight = new Map(); // key → Promise<{ data, transient }>
const searchAlternatives = new Map(); // key → { alternatives: [후보], extras: Promise<[후보]> }

function searchLyricsShared(state, key) {
  if (lyricsInflight.has(key)) return lyricsInflight.get(key);
  const failuresBefore = lyricFailureCount();
  const promise = (async () => {
    // 유튜브 음악 카드(곡명·아티스트)는 검색과 동시에 받아 넘긴다 — 있으면 검색어 맨 앞에 쓰인다
    const alt = state.altTitle && state.altTitle !== state.title ? [{ title: state.altTitle, artist: state.altArtist || state.artist }] : [];
    const info = fetchVideoMusicInfo(state.id);
    const found = await findLyricsCandidates(state.title, state.artist, state.duration, {
      musicInfo: info.then((i) => (i && i.title ? i : null)),
      description: info.then((i) => (i && i.description) || ''),
      videoId: state.id,
      alt,
    });
    const data = found.best;
    // 소리 검증·후보 교체용 대안 후보들(본문이 다른 것 위주)과 느린 출처의 추가 후보
    searchAlternatives.set(key, { alternatives: found.alternatives || [], extras: found.extras });
    // 못 찾았는데 그 사이 요청이 끝내 실패했다면 '없음'이 아니라 '모름'
    return { data, transient: !data && lyricFailureCount() > failuresBefore };
  })().finally(() => lyricsInflight.delete(key));
  lyricsInflight.set(key, promise);
  return promise;
}

// 다음 곡 가사 미리 찾기 — 렌더러가 곡 시작 몇 초 뒤 다음 곡 정보를 보낸다. 곡이 바뀌는 순간 바로 뜨게.
// 결과는 같은 키로 캐시에 넣는다(기계 번역은 실제로 재생될 때 시작). 실패는 캐시하지 않는다.
async function prefetchLyrics(info) {
  if (!info || !info.id || !info.title || info.title === info.id) return;
  const state = { id: String(info.id), title: String(info.title), artist: String(info.artist || ''), duration: Math.max(0, Number(info.duration) || 0) };
  const key = lyricStateKey(state);
  if (lyricsCache.has(key) || lyricsInflight.has(key)) return;
  // 저장해 둔 가사(로컬 재생목록 곡)가 있으면 검색하지 않는다 — 저장된 정밀 싱크가 검색 결과에 덮이지 않게
  const stored = await connectStoredLyrics(state, key);
  if (stored) { if (!lyricsCache.has(key)) lyricsCache.set(key, stored); return; }
  if (lyricsCache.has(key)) return;
  try {
    const { data, transient } = await searchLyricsShared(state, key);
    if (!transient && !lyricsCache.has(key)) {
      lyricsCache.set(key, data || { unavailable: true, lines: [] });
      if (!data) saveNotFound(state.id);
      // 발음·웹 번역도 미리 붙여 둔다(곡이 시작되면 바로 보이게). 내장 모델 번역은 지금 곡의 번역을 취소시키므로 미리 하지 않는다
      const plan = foreignPlan(data);
      if (plan && !plan.tr) augmentForeignLyrics(key, data);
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
    lyricsCache.set(key, { unavailable: true, lines: [] });
    if (key === lyricsKey) { lyricsData = lyricsCache.get(key); sendLyricsToWindow(); }
    return;
  }
  setTimeout(() => {
    if (key !== lyricsKey || lyricsCache.has(key)) return; // 곡이 바뀌었으면 그만
    loadLyricsForState(state, key).catch(() => {});
  }, 15000);
}

async function loadLyricsForState(state, key) {
  if (lyricsLoadingKey === key) return;
  if (lyricsCache.has(key)) {
    lyricsData = activateLyrics(key, lyricsCache.get(key));
    lyricsCache.set(key, lyricsData);
    if (lyricsData.augmented !== lyricsSettings.foreignMode) augmentForeignLyrics(key, lyricsData); // 발음·번역 (필요할 때만)
    sendLyricsToWindow();
    return;
  }
  lyricsLoadingKey = key;
  const requestId = ++lyricsRequestId;
  try {
    // 로컬 재생목록 곡으로 저장해 둔 가사(연결 정보·싱크)가 있으면 검색하지 않고 그 출처에서 바로
    const stored = await connectStoredLyrics(state, key);
    if (lyricsCache.has(key)) {
      // 그새 다른 경로(미리 찾기가 같은 연결을 기다리다 먼저 캐시에 넣음)가 채웠다 — 지금 곡이면 여기서 띄운다
      if (key === lyricsKey && !lyricsData) {
        lyricsData = activateLyrics(key, lyricsCache.get(key));
        lyricsCache.set(key, lyricsData);
        if (!lyricsData.unavailable) augmentForeignLyrics(key, lyricsData);
        sendLyricsToWindow();
      }
      return;
    }
    if (stored) {
      const display = stored.unavailable || key !== lyricsKey ? stored : activateLyrics(key, stored, { fromStore: true });
      lyricsCache.set(key, display);
      if (!display.unavailable && key === lyricsKey) augmentForeignLyrics(key, display);
      if (key === lyricsKey) { lyricsData = display; sendLyricsToWindow(); }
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
    const displayData = data ? (key === lyricsKey ? activateLyrics(key, data, { reset: true }) : prepareLyrics(data, state.duration)) : { unavailable: true, lines: [] };
    if (data && key !== lyricsKey) saveLyricsToStore(state.id, displayData, false, true); // 그새 곡을 넘겼어도 찾은 가사는 저장
    lyricsCache.set(key, displayData);
    // 한국어 가사를 못 구한 외국어 곡은 한글 발음·기계 번역을 붙인다 (설정 foreignMode)
    augmentForeignLyrics(key, displayData);
    if (requestId !== lyricsRequestId || key !== lyricsKey) return;
    lyricsData = displayData;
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
  if (pendingVolumeFlash && next.volume !== lyricsState.volume) {
    pendingVolumeFlash = false;
    // 0은 음소거 표시로 — "볼륨 0"보다 상태가 분명하다 (Alt+' 토글)
    sendLyricsFlash(next.volume === 0 ? '🔇 음소거' : `🔊 볼륨 ${Math.round(next.volume)}`);
  }
  const key = lyricStateKey(next);
  const keyChanged = key !== lyricsKey;
  lyricsState = next;
  if (keyChanged) {
    lyricsKey = key;
    // 저장된 가사(로컬 재생목록 곡)는 영상 id만으로 바로 — 제목을 아직 못 받았어도 기다리지 않는다.
    // 출처에서 받아야 하는 연결 정보면 지금 연결을 시작한다('가사 연결 중')
    if (!lyricsCache.has(key) && next.id) {
      const stored = loadStoredLyrics(next, key);
      if (stored) lyricsCache.set(key, stored);
      else if (lyricsStore && lyricsStore.has(next.id) && !storeConnectFailed.has(key)) loadLyricsForState(next, key).catch(() => {});
    }
    lyricsData = lyricsCache.has(key) ? lyricsCache.get(key) : null;
    // 미리 찾아 둔 곡, 보강이 덜 끝난 곡, 다른 표시 모드로 보강했던 곡 → 지금 모드로 (다시) 붙인다.
    // (캐시에 있는 곡은 loadLyricsForState를 거치지 않아, 미리 찾은 외국어 곡에 발음이 안 붙던 문제가 있었다)
    if (lyricsData && lyricsData.augmented !== lyricsSettings.foreignMode) {
      if (lyricsData.baseLines && String(lyricsData.augmented).replace('…', '') !== lyricsSettings.foreignMode) {
        lyricsData = baseLyrics(lyricsData);
        lyricsCache.set(key, lyricsData);
      }
      augmentForeignLyrics(key, lyricsData);
    }
    // 미리 찾아 둔 곡: 1차 싱크·자동 싱크 등록 / 가사가 없는 곡: 이전 곡의 소리 받기를 멈춘다
    if (lyricsData) { lyricsData = activateLyrics(key, lyricsData); lyricsCache.set(key, lyricsData); } else { syncEngine.setCurrent(next.id, null); updateCapture(); }
    sendLyricsToWindow();
    sendLyricsOffset();
  }
  // 곡 길이를 늦게 알게 되면 자동 싱크 엔진에도 알린다(길이를 모르면 소리를 받지 못한다)
  if (next.duration > 0 && syncEngine.videos.has(next.id) && !(syncEngine.videos.get(next.id).durationMs > 0)) {
    syncEngine.ensure(next.id, { durationMs: next.duration });
  }
  if (!keyChanged && lyricsData && lyricsData.origin === 'text' && lyricsData.sync && lyricsData.sync.kind === 'rough'
    && next.duration > 0 && lyricsData.roughFor !== next.duration) {
    lyricsData = prepareLyrics(lyricsData, next.duration);
    lyricsCache.set(key, lyricsData);
  }
  sendLyricsToWindow();
  // 제목을 아직 못 받아 영상 id를 제목 자리에 둔 상태에서는 찾지 않는다 (헛검색이 '없음'으로 남지 않게)
  if (next.status !== 'idle' && next.title && next.title !== next.id && next.duration > 0 && !lyricsCache.has(key)) {
    loadLyricsForState(next, key).catch(() => {});
  }
  ensureAugmented();
}

// 지금 곡의 발음·번역이 덜 붙어 있으면(웹 번역이 일시 실패·일부만 됨, 다른 경로가 보강 전 가사로 바꿔 놓음) 스스로 다시 붙인다.
// 예전엔 그 곡을 떠났다 돌아와야 다시 시도돼, "번역이 끝났는데 원어만 뜬다 → 다른 곡 갔다 오면 붙는다"(사용자 보고)였다.
// 진행 중인 보강이 있으면 기다리고, 실패가 반복되면 8초 → 20초 → 60초 간격으로 최대 4번까지만(오프라인에서 계속 두드리지 않게).
const augmentRetry = new Map(); // key → { at, tries }
const AUGMENT_RETRY_GAPS = [8000, 20000, 60000, 60000];

function ensureAugmented() {
  if (!lyricsKey || !lyricsData || lyricsData.unavailable) return;
  const mode = lyricsSettings.foreignMode;
  if (lyricsData.augmented === mode) { augmentRetry.delete(lyricsKey); return; }
  if (augmentInFlight.has(`${lyricsKey}|${mode}`) || !foreignPlan(baseLyrics(lyricsData))) return;
  const now = Date.now();
  const st = augmentRetry.get(lyricsKey) || { at: now + 3000, tries: 0 }; // 처음 본 순간엔 3초 여유(막 시작한 보강이 곧 붙는다)
  if (!augmentRetry.has(lyricsKey)) augmentRetry.set(lyricsKey, st);
  if (now < st.at || st.tries >= AUGMENT_RETRY_GAPS.length) return;
  st.at = now + AUGMENT_RETRY_GAPS[st.tries];
  st.tries += 1;
  augmentForeignLyrics(lyricsKey, lyricsData);
}

function loadLyricsBounds() {
  try {
    const bounds = JSON.parse(fs.readFileSync(LYRICS_BOUNDS_FILE(), 'utf8'));
    if ([bounds.x, bounds.y].every(Number.isFinite)) {
      return { x: Math.round(bounds.x), y: Math.round(bounds.y), width: lyricsSettings.width, height: lyricsSettings.height };
    }
  } catch {}
  const area = screen.getPrimaryDisplay().workArea;
  return {
    x: Math.round(area.x + (area.width - lyricsSettings.width) / 2),
    y: Math.round(area.y + area.height - lyricsSettings.height - 30),
    width: lyricsSettings.width,
    height: lyricsSettings.height,
  };
}

// 창 이동('moved')과 크기 슬라이더는 연속으로 발생하므로 마찬가지로 묶어서 쓴다
let lyricsBoundsWriteTimer = null;

function writeLyricsBounds() {
  clearTimeout(lyricsBoundsWriteTimer);
  lyricsBoundsWriteTimer = null;
  if (!lyricsWindow || lyricsWindow.isDestroyed()) return;
  fs.mkdirSync(path.dirname(LYRICS_BOUNDS_FILE()), { recursive: true });
  fs.writeFileSync(LYRICS_BOUNDS_FILE(), JSON.stringify(lyricsWindow.getBounds()));
}

function saveLyricsBounds() {
  clearTimeout(lyricsBoundsWriteTimer);
  lyricsBoundsWriteTimer = setTimeout(writeLyricsBounds, 250);
}

let lyricsOutlineTimer = null;

// 디자인 설정의 크기 슬라이더로 창 크기를 바꿀 때도 드래그할 때처럼 테두리를 잠깐 보여준다
function pulseLyricsOutline() {
  setLyricsDragging(true);
  clearTimeout(lyricsOutlineTimer);
  lyricsOutlineTimer = setTimeout(() => setLyricsDragging(false), 700);
}

function updateLyricsSettings(value, persist = true) {
  const before = lyricsSettings;
  lyricsSettings = normalizeLyricsSettings({ ...lyricsSettings, ...(value || {}) });
  if (lyricsSettings.foreignMode !== before.foreignMode) reapplyForeignMode();
  if (lyricsSettings.autoSync !== before.autoSync) {
    // 자동 싱크를 켜면 지금 곡부터 바로, 끄면 소리 받기·인식을 멈춘다(이미 맞춘 싱크는 그대로)
    syncEngine.enabled = lyricsSettings.autoSync;
    if (lyricsKey && lyricsData && !lyricsData.unavailable) { lyricsData = activateLyrics(lyricsKey, lyricsData); lyricsCache.set(lyricsKey, lyricsData); }
    else updateCapture();
    if (lyricsSettings.autoSync) syncEngine.pump();
  }
  if (lyricsSettings.width !== before.width || lyricsSettings.height !== before.height) pulseLyricsOutline();
  if (persist) saveLyricsSettings();
  if (lyricsWindow && !lyricsWindow.isDestroyed()) {
    const bounds = lyricsWindow.getBounds();
    lyricsWindow.setBounds({ ...bounds, width: lyricsSettings.width, height: lyricsSettings.height });
    lyricsWindow.setAlwaysOnTop(lyricsSettings.alwaysOnTop, LYRICS_TOP_LEVEL);
    if (lyricsSettings.alwaysOnTop) keepLyricsOnTop();
    applyLyricsClickThrough();
    sendLyricsToWindow();
    saveLyricsBounds();
  }
  sendLyricsSettingsToMain();
  return lyricsSettings;
}

// Windows 작업 표시줄·알림 플라이아웃도 topmost라, 같은 밴드 안에서 z-order가 밀리면 가사 창을
// 덮어버린다(실측: 작업 표시줄이 가사 창 위로 올라옴). 폴링으로 계속 감시하지 않고 **창을 보이게
// 할 때와 Alt+5를 눌렀을 때만** 최상위를 다시 못박는다(다른 단축키는 이 동작을 하지 않는다). SetWindowPos는 SWP_NOACTIVATE라 포커스를 건드리지 않으므로 게임 중에도 안전하다.
function keepLyricsOnTop() {
  if (!lyricsWindow || lyricsWindow.isDestroyed() || !lyricsWindow.isVisible()) return;
  if (!lyricsSettings.alwaysOnTop) return;
  if (!lyricsWindow.isAlwaysOnTop()) lyricsWindow.setAlwaysOnTop(true, LYRICS_TOP_LEVEL);
  lyricsWindow.moveTop();
}

// 마우스: 클릭 활성화 상태면 창 전체가 마우스를 받는다(가사·빈 곳 포함). 예전의 '상호작용 요소 위에서만 받기'(lyrics:hit)는
// 사용자 요청으로 되돌렸다(2026-10-13) — 대신 커서가 창 위에 있으면 창 경계 테두리를 보여 준다(lyrics.js).
// 잠금(clickThrough) 모드는 forward 없이 통째로 무시한다 — 마우스 이동까지 받으면 눌리지도 않는 버튼이 hover로 떠서 혼란스럽다.
function applyLyricsClickThrough() {
  if (!lyricsWindow || lyricsWindow.isDestroyed()) return;
  lyricsWindow.setIgnoreMouseEvents(!!lyricsSettings.clickThrough);
}

function showLyricsSettingsWindow() {
  if (lyricsSettingsWindow && !lyricsSettingsWindow.isDestroyed()) {
    lyricsSettingsWindow.show();
    lyricsSettingsWindow.focus();
    return;
  }
  // 톱니를 눌러 열린 팝업을 닫은 경우: 그 클릭으로 팝업이 포커스를 잃어 막 닫혔다 — 다시 열지 않는다(톱니 = 열기/닫기)
  if (Date.now() - lyricsSettingsClosedByBlurAt < 400) return;
  // 플로팅 창 옆에 띄운다 (화면 밖으로 나가면 작업 영역 안으로 당긴다)
  const area = screen.getPrimaryDisplay().workArea;
  const width = 440;
  const height = Math.min(820, area.height); // 레이아웃 프리셋 섹션 추가분 — 작은 화면에선 작업 영역에 맞추고 카드가 스크롤된다
  let x = area.x + Math.round((area.width - width) / 2);
  let y = area.y + Math.round((area.height - height) / 2);
  if (lyricsWindow && !lyricsWindow.isDestroyed()) {
    const b = lyricsWindow.getBounds();
    x = b.x + b.width + 12;
    y = b.y - Math.round((height - b.height) / 2);
  }
  x = Math.max(area.x, Math.min(area.x + area.width - width, x));
  y = Math.max(area.y, Math.min(area.y + area.height - height, y));
  lyricsSettingsWindow = new BrowserWindow({
    x, y, width, height,
    title: '가사 창 설정',
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    webPreferences: { preload: path.join(SRC_DIR, 'preload.js') },
  });
  lyricsSettingsWindow.setAlwaysOnTop(true, LYRICS_TOP_LEVEL);
  lyricsSettingsWindow.on('closed', () => { lyricsSettingsWindow = null; });
  // 팝업 밖(다른 창·다른 프로그램·플로팅 창)을 누르면 닫는다(사용자 요청) — 포커스를 잃는 것이 곧 '밖을 눌렀다'
  const popup = lyricsSettingsWindow;
  popup.on('blur', () => {
    if (popup.isDestroyed() || !popup.isVisible()) return;
    lyricsSettingsClosedByBlurAt = Date.now();
    popup.close();
  });
  lyricsSettingsWindow.webContents.on('did-finish-load', () => { sendLyricsSettingsToMain(); sendThemeToLyricsWindows(); });
  lyricsSettingsWindow.once('ready-to-show', () => { lyricsSettingsWindow.show(); lyricsSettingsWindow.focus(); });
  lyricsSettingsWindow.loadURL(`http://127.0.0.1:${lyricsServerPort}/lyrics-settings.html`);
}

let lyricsSettingsClosedByBlurAt = 0;

function toggleLyricsWindow() {
  if (!lyricsWindow || lyricsWindow.isDestroyed() || !lyricsWindow.isVisible()) showLyricsWindow();
  else lyricsWindow.hide();
}

// 전역 단축키(Alt+1~5): 창 전환 없이 볼륨·가사 창을 조작한다.
// globalShortcut은 OS 핫키(RegisterHotKey)라 우리 창을 활성화하지 않으며, showInactive/hide와
// setIgnoreMouseEvents 모두 포커스를 옮기지 않는다. 다른 앱이 이미 쓰는 조합이면 등록에 실패한다.
// Alt+4(잠금 토글)는 조작 주체까지 함께 옮긴다. 전체화면 게임은 마우스 커서를 잡고 있어서,
// 잠금만 풀어도 포커스가 게임에 있는 한 커서가 보이지 않아 가사 창을 누를 수 없기 때문이다.
//  - 잠금 해제 → 가사 창을 focus (게임이 커서를 놓아준다)
//  - 다시 잠금 → blur 해서 원래 쓰던 창(게임)으로 돌려준다
// Alt+3(창 표시/숨김)은 요청대로 포커스를 건드리지 않는다(showInactive).
function toggleLyricsClickThrough() {
  const next = !lyricsSettings.clickThrough;
  updateLyricsSettings({ clickThrough: next });
  if (!lyricsWindow || lyricsWindow.isDestroyed()) return;
  if (next) {
    lyricsWindow.blur(); // 게임으로 조작 주체를 돌려준다
    return;
  }
  if (!lyricsWindow.isVisible()) lyricsWindow.show();
  lyricsWindow.focus();
}

// 볼륨은 렌더러가 소유하므로(임베드/직접 재생 양쪽에 적용) 단계 변경을 요청하고,
// 새 값이 상태로 돌아오면 가사 창에 띄운다 — 게임 중에는 앱의 볼륨 슬라이더가 보이지 않기 때문.
let pendingVolumeFlash = false;

function toggleMuteHotkey() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  pendingVolumeFlash = true; // 새 볼륨(0 또는 복원값)을 가사 창에 잠깐 띄운다
  mainWindow.webContents.send('lyrics:control', 'mute-toggle');
}

// Alt+1/2를 꾹 누르면 자동 반복 콜백마다 호출된다 — 반복 중에는 걸음을 키워 볼륨이 빠르게 슬라이드되게 한다
// (첫 입력 ±1, 반복 ±4, 1.5초 이상 누르면 ±8). 발동 시점은 그대로: 첫 콜백부터 즉시 반응.
let volStepLast = 0;
let volStepHoldStart = 0;

function stepMasterVolume(delta) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const now = Date.now();
  const repeating = now - volStepLast < 250;
  if (!repeating) volStepHoldStart = now;
  volStepLast = now;
  const step = !repeating ? 1 : now - volStepHoldStart > 1500 ? 8 : 4;
  pendingVolumeFlash = true;
  mainWindow.webContents.send('lyrics:control', 'volume-step', delta * step);
}

function sendLyricsFlash(text) {
  if (!lyricsWindow || lyricsWindow.isDestroyed() || lyricsWindow.webContents.isLoading()) return;
  lyricsWindow.webContents.send('lyrics:flash', text);
}

// ── 가사 싱크 보정: 곡(영상 id)마다 따로 저장. Alt+D = 가사를 빠르게(+), Alt+A = 늦게(−) ──
const LYRICS_OFFSET_STEP = 250;
let lyricsOffsets = {};
let lyricsOffsetsWriteTimer = null;

function loadLyricsOffsets() {
  try {
    const raw = JSON.parse(fs.readFileSync(LYRICS_OFFSETS_FILE(), 'utf8'));
    lyricsOffsets = raw && typeof raw === 'object' ? raw : {};
  } catch { lyricsOffsets = {}; }
}

function currentLyricsOffset() {
  const ms = Number(lyricsOffsets[lyricsState.id]);
  return Number.isFinite(ms) ? ms : 0;
}

function sendLyricsOffset() {
  const ms = currentLyricsOffset();
  for (const win of [lyricsWindow, mainWindow]) {
    if (win && !win.isDestroyed() && !win.webContents.isLoading()) win.webContents.send('lyrics:offset', ms);
  }
}

// delta = null 이면 원래 싱크(0)로 되돌린다 (Alt+S). 보정 폭에는 제한을 두지 않는다(사용자 요청 — 10초 상한 제거)
function adjustLyricsOffset(delta) {
  if (!lyricsState.id) { sendLyricsFlash('재생 중인 곡이 없습니다'); return; }
  const next = delta === null ? 0 : currentLyricsOffset() + delta;
  if (next === 0) delete lyricsOffsets[lyricsState.id];
  else lyricsOffsets[lyricsState.id] = next;
  clearTimeout(lyricsOffsetsWriteTimer);
  lyricsOffsetsWriteTimer = setTimeout(() => {
    try {
      fs.mkdirSync(path.dirname(LYRICS_OFFSETS_FILE()), { recursive: true });
      fs.writeFileSync(LYRICS_OFFSETS_FILE(), JSON.stringify(lyricsOffsets));
    } catch {}
  }, 500);
  sendLyricsOffset();
  const sec = (Math.abs(next) / 1000).toFixed(2).replace(/\.?0+$/, '');
  sendLyricsFlash(next === 0 ? '🎵 가사 싱크 원래대로'
    : next > 0 ? `⏩ 가사 ${sec}초 빠르게` : `⏪ 가사 ${sec}초 늦게`);
}

function sendLyricsScroll(delta) {
  if (!lyricsWindow || lyricsWindow.isDestroyed() || lyricsWindow.webContents.isLoading()) return;
  lyricsWindow.webContents.send('lyrics:scroll', delta);
}

// ── 플로팅 창 레이아웃 프리셋: 크기·모양·표시 항목만 저장한다 (항상 위·클릭 비활성화 같은 동작 설정은 제외) ──
const LYRICS_PRESET_KEYS = [
  'width', 'height', 'backgroundOpacity', 'uiOpacity', 'fontSize', 'fontFamily', 'coverMode', 'videoFit',
  'showLyrics', 'showTrackInfo', 'showProgressBar', 'showPlaybackControls',
  'showPreviousButton', 'showPauseButton', 'showNextButton', 'showVolumeButton',
];
const LYRICS_PRESET_MAX = 10;
let lyricsPresets = [];

function loadLyricsPresets() {
  try {
    const raw = JSON.parse(fs.readFileSync(LYRICS_PRESETS_FILE(), 'utf8'));
    lyricsPresets = Array.isArray(raw) ? raw.filter((p) => p && typeof p.name === 'string' && p.settings).slice(0, LYRICS_PRESET_MAX) : [];
  } catch { lyricsPresets = []; }
}

function writeLyricsPresets() {
  try {
    fs.mkdirSync(path.dirname(LYRICS_PRESETS_FILE()), { recursive: true });
    fs.writeFileSync(LYRICS_PRESETS_FILE(), JSON.stringify(lyricsPresets, null, 2));
  } catch {}
}

const presetNames = () => lyricsPresets.map((p) => p.name);

function saveLyricsPreset(name) {
  const clean = String(name || '').trim().slice(0, 30);
  if (!clean) return { ok: false, error: '이름을 입력하세요', names: presetNames() };
  const settings = {};
  for (const key of LYRICS_PRESET_KEYS) settings[key] = lyricsSettings[key];
  const i = lyricsPresets.findIndex((p) => p.name === clean);
  if (i >= 0) lyricsPresets[i] = { name: clean, settings }; // 같은 이름은 덮어쓴다
  else if (lyricsPresets.length >= LYRICS_PRESET_MAX) return { ok: false, error: `프리셋은 최대 ${LYRICS_PRESET_MAX}개까지 저장됩니다`, names: presetNames() };
  else lyricsPresets.push({ name: clean, settings });
  writeLyricsPresets();
  return { ok: true, names: presetNames() };
}

function applyLyricsPreset(name) {
  const preset = lyricsPresets.find((p) => p.name === name);
  if (!preset) return null;
  const patch = {};
  for (const key of LYRICS_PRESET_KEYS) if (preset.settings[key] != null) patch[key] = preset.settings[key];
  return updateLyricsSettings(patch);
}

function deleteLyricsPreset(name) {
  lyricsPresets = lyricsPresets.filter((p) => p.name !== name);
  writeLyricsPresets();
  return presetNames();
}

const LYRICS_SHORTCUTS = [
  { accelerator: 'Alt+`', label: '음소거 토글', run: () => toggleMuteHotkey() },
  { accelerator: 'Alt+1', label: '볼륨 1 감소', run: () => stepMasterVolume(-1) },
  { accelerator: 'Alt+2', label: '볼륨 1 증가', run: () => stepMasterVolume(1) },
  { accelerator: 'Alt+3', label: '가사 창 표시/숨기기', run: () => toggleLyricsWindow() },
  { accelerator: 'Alt+4', label: '가사 창 클릭 활성화/비활성화', run: toggleLyricsClickThrough },
  { accelerator: 'Alt+5', label: '가사 창 다시 맨 위로(가리기 해제)', run: () => keepLyricsOnTop() },
  { accelerator: 'Alt+Q', label: '이전 곡 (Alt+W 누른 채 Q 꾹: 되감기)', run: () => trackOrScrub('Alt+Q', -1) },
  { accelerator: 'Alt+W', label: '재생/일시정지', run: () => playToggleOrChord() },
  { accelerator: 'Alt+E', label: '다음 곡 (Alt+W 누른 채 E 꾹: 빨리 감기)', run: () => trackOrScrub('Alt+E', 1) },
  // 사용자 요청으로 방향을 맞바꿨다 — Alt+A = 늦게(왼쪽=뒤로 미룸), Alt+D = 빠르게
  { accelerator: 'Alt+A', label: '가사 싱크 늦게 (0.25초)', run: () => adjustLyricsOffset(-LYRICS_OFFSET_STEP) },
  { accelerator: 'Alt+D', label: '가사 싱크 빠르게 (0.25초)', run: () => adjustLyricsOffset(LYRICS_OFFSET_STEP) },
  { accelerator: 'Alt+S', label: '가사 싱크 원래대로', run: () => adjustLyricsOffset(null) },
  // 싱크 없는 가사(본문만)일 때 플로팅 창에서 줄 넘기기 — 게임 중엔 마우스 휠을 쓸 수 없으므로 단축키로
  { accelerator: 'Alt+Z', label: '싱크 없는 가사 위로 넘기기', run: () => sendLyricsScroll(-2) },
  { accelerator: 'Alt+X', label: '싱크 없는 가사 아래로 넘기기', run: () => sendLyricsScroll(2) },
];

// Alt+Q/E는 즉시 이전/다음 곡(판정 대기 없음). 되감기/빨리 감기는 Alt+W를 누른 채 Q/E를 꾹 누르는 코드.
// 전역 단축키는 키를 뗀 순간을 모르지만, 누르고 있으면 OS 자동 반복으로 콜백이 계속 오는 성질을 쓴다:
//  - Alt+W 콜백이 최근(350ms 안)에 왔으면 W를 누르고 있는 것 → 그때 오는 Alt+Q/E는 슬라이드
//  - 슬라이드가 시작되면 Q/E의 자동 반복(마지막 누른 키만 반복된다)이 250ms 안에 이어지는 동안 계속 슬라이드
//  - Alt+W 자체의 재생/일시정지는 250ms 뒤에 확정 — 그 안에 Q/E가 따라오면(코드) 토글하지 않는다
let wLastAt = 0;
let wTimer = null;
let wChorded = false;
const W_HELD_WINDOW = 1000; // W 콜백 후 이 시간 안에 오는 Q/E는 코드로 본다 (키 반복 지연 최대 1초를 덮는다)
const scrubState = new Map(); // key → { lastAt, lastSeek, timer }

function playToggleOrChord() {
  const now = Date.now();
  const repeat = now - wLastAt < W_HELD_WINDOW;
  wLastAt = now;
  if (repeat) return; // W를 누르고 있는 동안의 자동 반복 — 코드 창만 연장
  wChorded = false;
  clearTimeout(wTimer);
  wTimer = setTimeout(() => { if (!wChorded) sendControl('toggle-play'); }, 250);
}

// W를 '누르고 있는 중'으로 보는 창: W의 첫 반복은 키 반복 지연(기본 500ms, 최대 1초) 뒤에야 오므로
// 마지막 W 콜백 후 1초까지는 눌린 것으로 본다(그 사이 Q/E가 오면 코드). W 반복이 이어지면 창이 계속 연장된다.
function trackOrScrub(key, direction) {
  const now = Date.now();
  const st = scrubState.get(key) || { lastAt: 0, lastSeek: 0, scrubbing: false, timer: null };
  const repeat = now - st.lastAt < 250; // Q/E를 계속 누르고 있어 자동 반복으로 들어온 콜백
  st.lastAt = now;
  clearTimeout(st.timer);
  st.timer = setTimeout(() => { st.lastAt = 0; st.scrubbing = false; }, 250);
  scrubState.set(key, st);
  if (repeat && !st.scrubbing) return; // 코드가 아닌데 Q/E를 붙잡고 있는 경우: 곡을 연달아 넘기지 않는다
  const chord = st.scrubbing || now - wLastAt < W_HELD_WINDOW;
  if (!chord) {
    sendControl(direction < 0 ? 'previous' : 'next'); // 단발: 즉시
    return;
  }
  st.scrubbing = true;
  wChorded = true;
  clearTimeout(wTimer);
  if (now - st.lastSeek >= 100) { // 자동 반복은 초당 30회 안팎 — 100ms마다 2초씩 = 초당 20초
    st.lastSeek = now;
    sendControl('seek-by', direction * 2);
  }
}

function sendControl(action, value) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('lyrics:control', action, value);
}

let lyricsShortcutStatus = []; // 설정 패널이 등록 성공 여부를 보여준다 (실패는 조용히 넘기면 안 된다)

function registerLyricsShortcuts() {
  lyricsShortcutStatus = LYRICS_SHORTCUTS.map(({ accelerator, label, run }) => {
    let ok = false;
    try { ok = globalShortcut.register(accelerator, run); } catch { ok = false; }
    return { accelerator, label, ok };
  });
}

// 창 이동: -webkit-app-region 드래그는 setIgnoreMouseEvents(forward) 상태와 같이 쓰면 먹지 않는다(실측 신고).
// 대신 렌더러가 앨범/영상 박스에서 pointerdown/up을 알리면 main이 커서 위치를 폴링해 창을 옮긴다.
let lyricsDragTimer2 = null;
let lyricsDragOffset = null;

function beginLyricsDrag() {
  if (!lyricsWindow || lyricsWindow.isDestroyed()) return;
  const cursor = screen.getCursorScreenPoint();
  const bounds = lyricsWindow.getBounds();
  lyricsDragOffset = { x: cursor.x - bounds.x, y: cursor.y - bounds.y };
  clearInterval(lyricsDragTimer2);
  setLyricsDragging(true);
  lyricsDragTimer2 = setInterval(() => {
    if (!lyricsWindow || lyricsWindow.isDestroyed() || !lyricsDragOffset) return endLyricsDrag();
    const c = screen.getCursorScreenPoint();
    // setPosition만 쓰면 Windows의 DPI 배율(125% 등)에서 프레임 없는 투명 창의 크기가 조금씩 커진다(실측 신고)
    // → 매번 폭·높이를 설정값으로 못박아 크기를 고정한다
    lyricsWindow.setBounds({
      x: Math.round(c.x - lyricsDragOffset.x),
      y: Math.round(c.y - lyricsDragOffset.y),
      width: lyricsSettings.width,
      height: lyricsSettings.height,
    });
  }, 16);
}

function endLyricsDrag() {
  clearInterval(lyricsDragTimer2);
  lyricsDragTimer2 = null;
  lyricsDragOffset = null;
  setLyricsDragging(false);
  if (lyricsWindow && !lyricsWindow.isDestroyed()) {
    const b = lyricsWindow.getBounds();
    lyricsWindow.setBounds({ ...b, width: lyricsSettings.width, height: lyricsSettings.height });
  }
  saveLyricsBounds();
}

// 창 크기 조절: 렌더러가 테두리 손잡이에서 pointerdown/up을 알리면(lyrics:resize 'n'·'se' 등 / '') 커서를 따라 크기를 바꾼다.
// 크기 범위는 디자인 설정의 크기 슬라이더와 같고, 끝나면 설정(width·height)에 저장해 슬라이더도 따라온다.
let lyricsResizeTimer = null;

function beginLyricsResize(edge) {
  if (!lyricsWindow || lyricsWindow.isDestroyed() || !/^(?:n|s|e|w|ne|nw|se|sw)$/.test(edge)) return;
  const start = screen.getCursorScreenPoint();
  const b0 = lyricsWindow.getBounds();
  clearInterval(lyricsResizeTimer);
  setLyricsDragging(true);
  const clamp = (v, min, max) => Math.min(max, Math.max(min, Math.round(v)));
  lyricsResizeTimer = setInterval(() => {
    if (!lyricsWindow || lyricsWindow.isDestroyed()) return endLyricsResize();
    const c = screen.getCursorScreenPoint();
    const dx = c.x - start.x;
    const dy = c.y - start.y;
    const b = { ...b0 };
    if (edge.includes('e')) b.width = clamp(b0.width + dx, LYRICS_MIN_W, LYRICS_MAX_W);
    if (edge.includes('w')) { b.width = clamp(b0.width - dx, LYRICS_MIN_W, LYRICS_MAX_W); b.x = b0.x + b0.width - b.width; }
    if (edge.includes('s')) b.height = clamp(b0.height + dy, LYRICS_MIN_H, LYRICS_MAX_H);
    if (edge.includes('n')) { b.height = clamp(b0.height - dy, LYRICS_MIN_H, LYRICS_MAX_H); b.y = b0.y + b0.height - b.height; }
    lyricsWindow.setBounds(b);
  }, 16);
}

function endLyricsResize() {
  if (!lyricsResizeTimer) return;
  clearInterval(lyricsResizeTimer);
  lyricsResizeTimer = null;
  setLyricsDragging(false);
  if (lyricsWindow && !lyricsWindow.isDestroyed()) {
    const b = lyricsWindow.getBounds();
    updateLyricsSettings({ width: b.width, height: b.height }); // 저장 + 슬라이더 갱신(창 크기도 이 값으로 못박는다)
  }
}

function setLyricsDragging(flag) {
  if (lyricsDragging === flag) return; // 'move'는 초당 수십 번 오므로 상태가 바뀔 때만 알린다
  lyricsDragging = flag;
  if (lyricsWindow && !lyricsWindow.isDestroyed() && !lyricsWindow.webContents.isLoading()) {
    lyricsWindow.webContents.send('lyrics:dragging', flag);
  }
}

function showLyricsWindow() {
  if (!lyricsWindow || lyricsWindow.isDestroyed()) {
    const bounds = loadLyricsBounds();
    lyricsWindow = new BrowserWindow({
      ...bounds,
      title: 'Lyrics',
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      skipTaskbar: true,
      alwaysOnTop: lyricsSettings.alwaysOnTop,
      show: false,
      // 가려져 있어도 가사 줄 이동과 미러 영상 동기화가 멈추지 않도록
      webPreferences: { preload: path.join(SRC_DIR, 'preload.js'), backgroundThrottling: false },
    });
    lyricsWindow.setAlwaysOnTop(lyricsSettings.alwaysOnTop, LYRICS_TOP_LEVEL);
    // 가사 창은 소리를 낼 일이 없다 — 미러 영상(coverMode 'video')은 유튜브 API의 mute()에만 기대고 볼륨 가드도 없으므로
    // 창 단위로 막아 둔다(유튜브가 곡 전환 때 음소거를 풀어도 스피커로 나가지 않게)
    lyricsWindow.webContents.setAudioMuted(true);
    lyricsWindow.on('move', () => {
      setLyricsDragging(true);
      clearTimeout(lyricsDragTimer);
      lyricsDragTimer = setTimeout(() => setLyricsDragging(false), 260); // 움직임이 멎으면 테두리도 사라진다
    });
    lyricsWindow.on('moved', () => {
      clearTimeout(lyricsDragTimer);
      lyricsDragTimer = setTimeout(() => setLyricsDragging(false), 120);
      saveLyricsBounds();
    });
    lyricsWindow.on('closed', () => { lyricsWindow = null; });
    // 숨겨도(Alt+3) 백그라운드 절전을 꺼 둬 미러 영상이 계속 디코딩·합성된다 — 창에 알려 멈추게 한다
    const win = lyricsWindow;
    const sendVisible = (flag) => { if (!win.isDestroyed()) win.webContents.send('lyrics:visible', flag); };
    win.on('show', () => sendVisible(true));
    win.on('hide', () => sendVisible(false));
    lyricsWindow.webContents.on('did-finish-load', () => {
      // 새로 뜬 페이지는 아무것도 받지 않은 상태 — 바뀔 때만 보내기 기록을 지운다
      if (lyricsWindow && !lyricsWindow.isDestroyed()) lyricsWindow.__sent = null;
      sendLyricsToWindow();
    });
    // '영상 작게 표시'의 미러 임베드도 메인 창과 똑같이 유튜브 자체 UI를 지운다(+ 작은 칸이라 240p로)
    lyricsWindow.webContents.on('did-frame-finish-load', (_event, isMainFrame, frameProcessId, frameRoutingId) => {
      if (isMainFrame) return;
      try {
        const frame = webFrameMain.fromId(frameProcessId, frameRoutingId);
        hideEmbedChrome(frame);
        capEmbedQuality(frame, 'small');
      } catch {}
    });
    lyricsWindow.loadURL(`http://127.0.0.1:${lyricsServerPort}/lyrics.html`);
  }
  applyLyricsClickThrough();
  lyricsWindow.showInactive();
  keepLyricsOnTop(); // 작업 표시줄 등 다른 topmost 창에 밀려 있었다면 다시 위로
  sendLyricsToWindow();
}

// 재생목록 전체 곡 목록 수집: iframe 플레이어의 getPlaylist()는 200곡까지만 노출하므로
// 재생목록 페이지의 ytInitialData를 파싱하고 continuation API를 따라가 전곡을 가져온다.
// 첫 페이지와 continuation을 별도 IPC로 나눠, 렌더러가 첫 ~100곡으로 즉시 재생을 시작하고
// 나머지는 백그라운드로 스트리밍한다. 신형 lockupViewModel / 구형 playlistVideoRenderer 모두 지원.
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

function lockupToItem(vm) {
  if (!vm.contentId || (vm.contentType && vm.contentType !== 'LOCKUP_CONTENT_TYPE_VIDEO')) return null;
  const meta = vm.metadata && vm.metadata.lockupMetadataViewModel;
  const title = meta && meta.title && meta.title.content;
  let author = '';
  try {
    author = meta.metadata.contentMetadataViewModel.metadataRows[0].metadataParts[0].text.content || '';
  } catch {}
  // 길이는 썸네일 배지("3:45")에 있다 — 다음 곡 가사를 미리 찾을 때 재생시간 비교에 쓴다
  let seconds = 0;
  try {
    const m = JSON.stringify(vm.contentImage || '').match(/"text":"((?:\d+:)?\d{1,2}:\d{2})"/);
    if (m) seconds = m[1].split(':').reduce((acc, part) => acc * 60 + Number(part), 0);
  } catch {}
  return { id: vm.contentId, title: title || '', author, seconds };
}

function rendererToItem(r) {
  if (!r.videoId || r.isPlayable === false) return null;
  const title = r.title && r.title.runs && r.title.runs[0] && r.title.runs[0].text;
  const author = r.shortBylineText && r.shortBylineText.runs && r.shortBylineText.runs[0] && r.shortBylineText.runs[0].text;
  return { id: r.videoId, title: title || '', author: author || '', seconds: Number(r.lengthSeconds) || 0 };
}

function findToken(node) {
  if (!node || typeof node !== 'object') return null;
  if (node.continuationCommand && typeof node.continuationCommand.token === 'string') {
    return node.continuationCommand.token;
  }
  for (const value of Object.values(node)) {
    const token = findToken(value);
    if (token) return token;
  }
  return null;
}

// 재생목록 응답에는 곡 목록 말고도 "맞춤 동영상" 같은 섹션이 함께 실려 있고, 섹션마다 자기
// continuation 토큰을 갖는다. 트리 전체를 훑으면 두 가지가 어긋난다(실측):
//   1) 섹션의 추천 영상이 재생목록 곡으로 딸려 들어온다 → 실제보다 곡이 많아짐
//   2) 100곡 이하 재생목록은 곡 목록 토큰이 아예 없어서, 처음 발견된 섹션 토큰을 다음 페이지로
//      오인해 따라간다(50곡·25곡짜리 목록에서 확인) → 추천 곡이 뒤에 붙고, 반대로 토큰 순서가
//      바뀌면 남은 곡을 못 받아 실제보다 곡이 적어짐
// 그래서 "영상 항목이 들어 있는 첫 배열"만 재생목록 본문으로 보고, 그 배열 안의 continuation만
// 다음 페이지로 삼는다. 배열 단위 규칙이라 lockupViewModel/playlistVideoRenderer 어느 쪽이든,
// 노드 경로가 바뀌어도 동작한다.
function playlistItemFrom(child) {
  if (!child || typeof child !== 'object') return null;
  if (child.lockupViewModel) return lockupToItem(child.lockupViewModel);
  if (child.playlistVideoRenderer) return rendererToItem(child.playlistVideoRenderer);
  return null;
}

function isVideoNode(child) {
  return !!(child && typeof child === 'object' && (child.lockupViewModel || child.playlistVideoRenderer));
}

function isContinuationNode(child) {
  return !!(child && typeof child === 'object' && (child.continuationItemViewModel || child.continuationItemRenderer));
}

function collectPlaylistNodes(node, out) {
  if (!node || typeof node !== 'object' || out.done) return;
  if (Array.isArray(node)) {
    const items = [];
    let token = null;
    let videoArray = false;
    for (const child of node) {
      if (isVideoNode(child)) {
        videoArray = true;
        const item = playlistItemFrom(child);
        if (item) items.push(item); // 비공개·삭제된 곡(재생 불가)은 여기서 걸러진다
        continue;
      }
      if (isContinuationNode(child)) {
        if (!token) token = findToken(child.continuationItemViewModel || child.continuationItemRenderer);
        continue;
      }
      collectPlaylistNodes(child, out);
      if (out.done) return;
    }
    if (videoArray) {
      out.items.push(...items);
      out.continuation = token;
      out.done = true; // 첫 영상 배열이 재생목록 본문 — 뒤따르는 추천 섹션은 보지 않는다
    }
    return;
  }
  for (const value of Object.values(node)) {
    collectPlaylistNodes(value, out);
    if (out.done) return;
  }
}

// ── 구글 계정 연동: 로그인 창에서 만들어진 세션 쿠키로 유튜브 웹과 동일하게 인증한다 ──
// OAuth/API 키 없이, 웹 클라이언트의 SAPISIDHASH 서명(SHA1(ts + SAPISID + origin))을 그대로 사용.
// 쿠키는 Electron 기본 세션에 저장되어 앱을 재시작해도 로그인이 유지된다.
const YT_ORIGIN = 'https://www.youtube.com';

async function getSessionCookies() {
  try {
    return await session.defaultSession.cookies.get({ url: YT_ORIGIN });
  } catch {
    return [];
  }
}

// 로그인 상태면 인증 헤더(Cookie + SAPISIDHASH), 아니면 빈 객체.
// 재생목록/검색 요청에 항상 섞어 보내므로 로그인하면 비공개 재생목록(WL/LL 포함)도 열린다.
async function authHeaders() {
  const cookies = await getSessionCookies();
  const sapisid = cookies.find((c) => c.name === 'SAPISID') || cookies.find((c) => c.name === '__Secure-3PAPISID');
  if (!sapisid) return {};
  const ts = Math.floor(Date.now() / 1000);
  const hash = crypto.createHash('sha1').update(`${ts} ${sapisid.value} ${YT_ORIGIN}`).digest('hex');
  return {
    Cookie: cookies.map((c) => `${c.name}=${c.value}`).join('; '),
    Authorization: `SAPISIDHASH ${ts}_${hash}`,
    'X-Origin': YT_ORIGIN,
    Origin: YT_ORIGIN,
    'X-Goog-AuthUser': '0',
  };
}

// InnerTube API 키/클라이언트 버전: 홈 페이지에서 1회 추출 후 캐시 (페이지에 공개 포함된 값)
let innertubeCfg = null;

async function getInnertubeCfg() {
  if (innertubeCfg) return innertubeCfg;
  const res = await fetch(`${YT_ORIGIN}/?hl=ko`, {
    headers: { 'User-Agent': UA, 'Accept-Language': 'ko,en;q=0.8', ...(await authHeaders()) },
  });
  const html = await res.text();
  const key = html.match(/"INNERTUBE_API_KEY":"([^"]+)"/);
  const ver = html.match(/"INNERTUBE_CONTEXT_CLIENT_VERSION":"([^"]+)"/);
  if (!key) throw new Error('innertube config parse failed');
  innertubeCfg = { key: key[1], clientVersion: ver ? ver[1] : '2.20240701.00.00' };
  return innertubeCfg;
}

async function innertube(endpoint, body, opts) {
  const cfg = await getInnertubeCfg();
  const res = await fetch(`${YT_ORIGIN}/youtubei/v1/${endpoint}?key=${cfg.key}&prettyPrint=false`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': UA,
      ...(opts && opts.anonymous ? {} : await authHeaders()),
    },
    body: JSON.stringify({
      context: { client: { clientName: 'WEB', clientVersion: cfg.clientVersion, hl: 'ko' } },
      ...body,
    }),
  });
  if (!res.ok) throw new Error(endpoint + ' HTTP ' + res.status);
  return res.json();
}

// ytInitialData류 트리에서 특정 키를 깊이 우선으로 찾는다 (중첩 경로가 자주 바뀌므로 경로 하드코딩 금지)
function findKey(node, key) {
  if (!node || typeof node !== 'object') return null;
  if (node[key]) return node[key];
  for (const value of Object.values(node)) {
    const found = findKey(value, key);
    if (found) return found;
  }
  return null;
}

async function fetchAccountStatus() {
  const auth = await authHeaders();
  if (!auth.Cookie) return { loggedIn: false };
  try {
    const data = await innertube('account/account_menu', {});
    const hdr = findKey(data, 'activeAccountHeaderRenderer');
    if (hdr) {
      const name = (hdr.accountName && (hdr.accountName.simpleText || (hdr.accountName.runs || []).map((r) => r.text).join(''))) || '';
      let photo = '';
      try { photo = hdr.accountPhoto.thumbnails[0].url; } catch {}
      return { loggedIn: true, name, photo };
    }
  } catch {}
  // SAPISID 쿠키는 로그인 상태에서만 존재 — 메뉴 구조 파싱이 실패해도 로그인으로 취급
  return { loggedIn: true, name: '', photo: '' };
}

// 계정 재생목록 파싱: 신형 lockupViewModel(LOCKUP_CONTENT_TYPE_PLAYLIST/ALBUM)과
// 구형 gridPlaylistRenderer 모두 지원. 썸네일/곡 수는 노드 JSON 문자열에서 패턴으로 추출.
function lockupToPlaylist(vm) {
  if (!vm.contentId) return null;
  if (vm.contentType && !/PLAYLIST|ALBUM|PODCAST/.test(vm.contentType)) return null;
  const meta = vm.metadata && vm.metadata.lockupMetadataViewModel;
  const name = (meta && meta.title && meta.title.content) || '';
  const json = JSON.stringify(vm);
  const thumbMatch = json.match(/\/vi\/([\w-]{11})\//);
  let count = null;
  const cm = json.match(/동영상\s*([\d,]+)개/) || json.match(/([\d,]+)개의?\s*동영상/) || json.match(/([\d,]+)\s*videos?/);
  if (cm) count = parseInt(cm[1].replace(/,/g, ''), 10);
  return { listId: vm.contentId.replace(/^VL/, ''), name, thumb: thumbMatch ? thumbMatch[1] : null, count };
}

function gridToPlaylist(r) {
  if (!r.playlistId) return null;
  const name = (r.title && (r.title.simpleText || (r.title.runs && r.title.runs[0] && r.title.runs[0].text))) || '';
  let thumb = null;
  try {
    const m = JSON.stringify(r.thumbnail || r.thumbnails || '').match(/\/vi\/([\w-]{11})\//);
    if (m) thumb = m[1];
  } catch {}
  let count = null;
  try {
    const m = (r.videoCountShortText.simpleText || '').match(/[\d,]+/);
    if (m) count = parseInt(m[0].replace(/,/g, ''), 10);
  } catch {}
  return { listId: r.playlistId.replace(/^VL/, ''), name, thumb, count };
}

function collectAccountPlaylistNodes(node, out) {
  if (!node || typeof node !== 'object') return;
  if (node.lockupViewModel) {
    const item = lockupToPlaylist(node.lockupViewModel);
    if (item) out.items.push(item);
    return;
  }
  if (node.gridPlaylistRenderer || node.playlistRenderer) {
    const item = gridToPlaylist(node.gridPlaylistRenderer || node.playlistRenderer);
    if (item) out.items.push(item);
    return;
  }
  if (node.continuationItemViewModel || node.continuationItemRenderer) {
    const token = findToken(node.continuationItemViewModel || node.continuationItemRenderer);
    if (token && !out.continuation) out.continuation = token;
    return;
  }
  for (const value of Object.values(node)) collectAccountPlaylistNodes(value, out);
}

// 로그인한 계정의 재생목록 전체 (feed/playlists 페이지 + continuation)
async function fetchAccountPlaylists() {
  const auth = await authHeaders();
  if (!auth.Cookie) return [];
  const res = await fetch(`${YT_ORIGIN}/feed/playlists?hl=ko`, {
    headers: { 'User-Agent': UA, 'Accept-Language': 'ko,en;q=0.8', ...auth },
  });
  if (!res.ok) throw new Error('feed/playlists HTTP ' + res.status);
  const html = await res.text();
  const dataMatch = html.match(/ytInitialData\s*=\s*(\{.+?\})\s*;\s*<\/script>/s);
  if (!dataMatch) return [];
  const out = { items: [], continuation: null };
  collectAccountPlaylistNodes(JSON.parse(dataMatch[1]), out);
  let guard = 20;
  while (out.continuation && guard-- > 0) {
    const token = out.continuation;
    out.continuation = null;
    try {
      collectAccountPlaylistNodes(await innertube('browse', { continuation: token }), out);
    } catch {
      break;
    }
  }
  const seen = new Set();
  return out.items.filter((p) => p.listId && !seen.has(p.listId) && seen.add(p.listId));
}

// 유튜브 동영상 검색 (비로그인도 동작, params는 동영상 필터)
function collectSearchVideos(node, out) {
  if (!node || typeof node !== 'object') return;
  if (node.videoRenderer) {
    const r = node.videoRenderer;
    if (r.videoId) {
      out.push({
        id: r.videoId,
        title: (r.title && r.title.runs && r.title.runs[0] && r.title.runs[0].text) || '',
        author: (r.ownerText && r.ownerText.runs && r.ownerText.runs[0] && r.ownerText.runs[0].text) || '',
        duration: (r.lengthText && r.lengthText.simpleText) || '',
      });
    }
    return;
  }
  if (node.lockupViewModel) {
    const item = lockupToItem(node.lockupViewModel);
    if (item) {
      let duration = '';
      try {
        const m = JSON.stringify(node.lockupViewModel.contentImage || '').match(/"text":"(\d+:[\d:]+)"/);
        if (m) duration = m[1];
      } catch {}
      out.push({ ...item, duration });
    }
    return;
  }
  for (const value of Object.values(node)) collectSearchVideos(value, out);
}

async function searchVideos(query) {
  const data = await innertube('search', { query, params: 'EgIQAQ%3D%3D' });
  const out = [];
  collectSearchVideos(data, out);
  return out.slice(0, 30);
}

// 재생목록 검색(비로그인도 동작, params는 재생목록 필터) — 추천(playlist-recs.js)이 "가수A 가수B"로 취향이 겹치는 재생목록을 찾는다
function collectSearchPlaylists(node, out) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) return node.forEach((v) => collectSearchPlaylists(v, out));
  const vm = node.lockupViewModel;
  if (vm && vm.contentType === 'LOCKUP_CONTENT_TYPE_PLAYLIST' && vm.contentId) {
    const meta = vm.metadata && vm.metadata.lockupMetadataViewModel;
    const m = JSON.stringify(vm.contentImage || '').match(/"text":"(?:동영상 )?([\d,]+)(?:개|\s*videos?)/);
    out.push({ listId: vm.contentId, title: (meta && meta.title && meta.title.content) || '', count: m ? Number(m[1].replace(/,/g, '')) : 0 });
    return;
  }
  for (const v of Object.values(node)) collectSearchPlaylists(v, out);
}

async function searchPlaylists(query) {
  const data = await innertube('search', { query, params: 'EgIQAw%3D%3D' }, { anonymous: true });
  const out = [];
  collectSearchPlaylists(data, out);
  return out;
}

// 재생목록 단위 추천 — 지금 재생 중인 재생목록(폴더 재생이면 전부)의 곡과 잘 어울리는 곡. 게스트도 동작한다.
// 예전엔 재생목록 browse의 '맞춤 동영상' 섹션을 썼는데 사실상 소유자·로그인 전용이라 게스트는 늘 비어 있었다.
const formatSeconds = (sec) => (sec > 0 ? `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}` : '');

async function fetchPlaylistRecs(p) {
  const tracks = (Array.isArray(p && p.tracks) ? p.tracks : []).slice(0, 5000)
    .map((t) => ({ id: String(t.id || ''), title: String(t.title || ''), author: String(t.author || ''), seconds: Number(t.seconds) || 0 }))
    .filter((t) => t.id && t.title);
  if (tracks.length < 2) return { items: [] };
  const items = await recommendForPlaylist(tracks, {
    searchPlaylists,
    fetchPlaylist: async (listId) => (await fetchPlaylistFirst(listId)).items,
  }, { exclude: p.exclude, excludeLists: p.excludeLists });
  return { items: items.map((it) => ({ ...it, duration: formatSeconds(it.seconds) })) };
}

// 계정 재생목록에 곡 추가 (유튜브 웹의 "재생목록에 저장"과 동일한 엔드포인트)
async function addToPlaylist(playlistId, videoId) {
  const auth = await authHeaders();
  if (!auth.Cookie) return { ok: false, error: '로그인이 필요합니다' };
  try {
    const data = await innertube('browse/edit_playlist', {
      playlistId: String(playlistId).replace(/^VL/, ''),
      actions: [{ action: 'ACTION_ADD_VIDEO', addedVideoId: videoId }],
    });
    return { ok: !!data && data.status === 'STATUS_SUCCEEDED' };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

// 로그인 창: 구글 로그인 페이지를 별도 창으로 띄우고, SAPISID 쿠키가 생기면 성공으로 판단.
// 구글은 임베디드 브라우저의 로그인을 "안전하지 않은 브라우저"로 차단하는데, 크롬 UA로
// 위장해도 Sec-CH-UA(클라이언트 힌트)와 크롬 전용 API 검사에서 걸린다(실측). 그래서
// 로그인 창과 accounts.google.com 요청에는 Firefox UA를 쓰고 힌트 헤더를 제거한다 —
// Firefox에는 해당 검사가 적용되지 않아 통과된다 (Electron 앱들의 통용 우회법).
const FIREFOX_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:145.0) Gecko/20100101 Firefox/145.0';
let loginWin = null;

function openLoginWindow(parent) {
  if (loginWin && !loginWin.isDestroyed()) {
    loginWin.focus();
    return Promise.resolve({ loggedIn: false });
  }
  return new Promise((resolve) => {
    let done = false;
    const finish = (result) => {
      if (!done) {
        done = true;
        resolve(result);
      }
    };
    loginWin = new BrowserWindow({
      width: 500,
      height: 740,
      parent,
      autoHideMenuBar: false,
      title: 'Google 계정으로 로그인',
      backgroundColor: '#ffffff',
    });
    loginWin.setMenuBarVisibility(false);
    loginWin.webContents.setUserAgent(FIREFOX_UA);
    let closing = false;
    const check = async () => {
      if (closing) return;
      const cookies = await getSessionCookies();
      if (cookies.some((c) => c.name === 'SAPISID' || c.name === '__Secure-3PAPISID')) {
        closing = true;
        // 마지막 리디렉트가 나머지 쿠키를 마저 심도록 잠시 두었다가 닫고,
        // 쿠키를 즉시 디스크에 기록해 강제 종료돼도 로그인이 유지되게 한다
        setTimeout(async () => {
          try { await session.defaultSession.cookies.flushStore(); } catch {}
          finish({ loggedIn: true });
          if (loginWin && !loginWin.isDestroyed()) loginWin.close();
        }, 1500);
      }
    };
    loginWin.webContents.on('did-navigate', check);
    loginWin.on('closed', () => {
      loginWin = null;
      finish({ loggedIn: closing }); // 성공 감지 후 닫힘 대기 중에 닫혀도 성공으로 처리
    });
    loginWin.loadURL('https://accounts.google.com/ServiceLogin?service=youtube&hl=ko&continue=' + encodeURIComponent(YT_ORIGIN + '/?hl=ko'));
  });
}

async function accountLogout() {
  await session.defaultSession.clearStorageData({ storages: ['cookies'] });
}

// 첫 페이지(~100곡)만 파싱해 즉시 반환 — 렌더러는 이 시점에 바로 재생을 시작하고,
// 나머지는 cont 정보로 fetchPlaylistMore를 반복 호출해 백그라운드로 이어 받는다.
async function fetchPlaylistFirst(listId) {
  const res = await fetch(`https://www.youtube.com/playlist?list=${listId}&hl=ko`, {
    headers: { 'User-Agent': UA, 'Accept-Language': 'ko,en;q=0.8', ...(await authHeaders()) },
  });
  if (!res.ok) throw new Error('playlist page HTTP ' + res.status);
  const html = await res.text();
  const keyMatch = html.match(/"INNERTUBE_API_KEY":"([^"]+)"/);
  const verMatch = html.match(/"INNERTUBE_CONTEXT_CLIENT_VERSION":"([^"]+)"/);
  const dataMatch = html.match(/ytInitialData\s*=\s*(\{.+?\})\s*;\s*<\/script>/s);
  if (!keyMatch || !dataMatch) throw new Error('playlist page parse failed');

  const out = { items: [], continuation: null, done: false };
  collectPlaylistNodes(JSON.parse(dataMatch[1]), out);
  return {
    items: out.items,
    cont: out.continuation
      ? { token: out.continuation, key: keyMatch[1], clientVersion: verMatch ? verMatch[1] : '2.20240701.00.00' }
      : null,
  };
}

// continuation 한 단계(다음 ~100곡)만 따라간다
async function fetchPlaylistMore(cont) {
  const res = await fetch(`https://www.youtube.com/youtubei/v1/browse?key=${cont.key}&prettyPrint=false`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': UA, ...(await authHeaders()) },
    body: JSON.stringify({
      context: { client: { clientName: 'WEB', clientVersion: cont.clientVersion, hl: 'ko' } },
      continuation: cont.token,
    }),
  });
  if (!res.ok) throw new Error('continuation HTTP ' + res.status);
  const out = { items: [], continuation: null, done: false };
  collectPlaylistNodes(await res.json(), out);
  return {
    items: out.items,
    cont: out.continuation ? { ...cont, token: out.continuation } : null,
  };
}

// 헤더의 "동영상 N개" 텍스트에서 총 곡 수 추출. 완전일치로만 매칭해야 한다 —
// 페이지 전체에는 UI 언어팩의 "동영상 1개..." 같은 가짜 매치가 앞서 존재한다.
function findVideoCountText(node) {
  if (!node || typeof node !== 'object') return null;
  for (const value of Object.values(node)) {
    if (typeof value === 'string') {
      const m = value.match(/^동영상\s*([\d,]+)개$/) || value.match(/^([\d,]+)개의\s*동영상$/) || value.match(/^([\d,]+)\s*videos?$/);
      if (m) return parseInt(m[1].replace(/,/g, ''), 10);
    } else {
      const found = findVideoCountText(value);
      if (found != null) return found;
    }
  }
  return null;
}

// 사이드바 표시용 경량 메타: 재생목록 첫 페이지만 요청해 첫 곡 ID(썸네일용)와 총 곡 수를 얻는다
async function fetchPlaylistMeta(listId) {
  const res = await fetch(`https://www.youtube.com/playlist?list=${listId}&hl=ko`, {
    headers: { 'User-Agent': UA, 'Accept-Language': 'ko,en;q=0.8', ...(await authHeaders()) },
  });
  if (!res.ok) return null;
  const html = await res.text();
  const dataMatch = html.match(/ytInitialData\s*=\s*(\{.+?\})\s*;\s*<\/script>/s);
  const out = { items: [], continuation: null };
  let count = null;
  if (dataMatch) {
    try {
      const data = JSON.parse(dataMatch[1]);
      collectPlaylistNodes(data, out);
      // 곡 수 텍스트는 헤더(신형 pageHeaderViewModel) 서브트리에서만 찾는다
      count = findVideoCountText(data.header);
      if (count == null) count = findVideoCountText(data.sidebar);
    } catch {}
  }
  if (count == null && out.items.length > 0 && !out.continuation) count = out.items.length;
  return { firstVideoId: out.items.length > 0 ? out.items[0].id : null, count };
}

// ── 임베드 플레이어(유튜브 iframe) 자체 UI 제거 ──
// controls:0으로도 seekTo 순간 제목줄·'동영상 더보기' 오버레이·공유/나중에 볼 동영상 버튼·베젤이
// 수백 ms 떠오른다. 렌더러에서는 교차 출처라 손댈 수 없지만, 메인 프로세스는 webFrameMain으로
// 그 프레임 안에서 직접 스크립트를 실행할 수 있어 CSS를 심어 아예 그리지 않게 만든다.
const EMBED_CHROME_CSS = `
  .ytp-chrome-top, .ytp-chrome-top-buttons, .ytp-chrome-bottom, .ytp-chrome-controls,
  .ytp-title, .ytp-title-channel, .ytp-title-text, .ytp-show-cards-title,
  .ytp-gradient-top, .ytp-gradient-bottom,
  .ytp-pause-overlay, .ytp-pause-overlay-container, .ytp-scroll-min,
  .ytp-suggestion-set, .ytp-suggested-action, .ytp-suggested-action-badge,
  .ytp-bezel, .ytp-bezel-text-wrapper,
  .ytp-watermark, .ytp-impression-link,
  .ytp-ce-element, .ytp-endscreen-content, .ytp-cards-teaser, .ytp-cards-button,
  .ytp-share-button, .ytp-watch-later-button, .ytp-large-play-button,
  .ytp-copylink-button, .ytp-overflow-button, .ytp-info-panel-preview,
  .ytp-caption-window-container, .caption-window { /* 유튜브 자막 — 가사는 앱이 보여 준다 */
    display: none !important;
    opacity: 0 !important;
    visibility: hidden !important;
    pointer-events: none !important;
  }
  /* 클래스 이름이 바뀌어도 통하도록: 플레이어 안에서 영상·스피너를 뺀 모든 오버레이(자막 포함)를 없앤다 */
  #movie_player > *:not(.html5-video-container):not(.ytp-spinner):not(.ytp-error) {
    display: none !important;
  }
`;

// 작게 보이거나(가사 창 미러, 약 200px) 아예 안 보이는(미리 듣기) 임베드는 낮은 화질로 고정한다 — 유튜브 자동 화질은
// 200px 미러에도 480p를 골랐다(실측). 디코딩·합성 부담이 화질에 비례하고, 미리 듣기는 5.5배속이라 더 크다.
// setPlaybackQualityRange는 고른 화질을 localStorage 'yt-player-quality'(유튜브 프레임 공통, 1년)에 저장해 메인 창 영상까지
// 240p로 떨어뜨린다(실측) — 이 프레임에서만 그 저장을 막는다. 곡이 바뀌면(loadedmetadata) 다시 건다.
function qualityCapSnippet(quality) {
  return `(() => {
    window.__ympQualityCap = ${JSON.stringify(quality)};
    const apply = () => {
      const p = document.getElementById('movie_player');
      const cap = window.__ympQualityCap;
      if (!p || typeof p.setPlaybackQualityRange !== 'function') return;
      if (!cap) { // 상한 해제(메인 창 영상을 다시 보일 때) — 유튜브 자동 화질로
        if (window.__ympQualityCapped) { window.__ympQualityCapped = false; try { p.setPlaybackQualityRange('auto', 'auto'); } catch (e) {} }
        return;
      }
      window.__ympQualityCapped = true;
      if (p.getPlaybackQuality() === cap) return;
      try { p.setPlaybackQualityRange(cap, cap); } catch (e) {}
    };
    if (!window.__ympQualityHook) {
      window.__ympQualityHook = true;
      const setItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k, v) { if (k === 'yt-player-quality') return; return setItem.call(this, k, v); };
      document.addEventListener('loadedmetadata', apply, true);
    }
    apply();
  })()`;
}

function capEmbedQuality(frame, quality) {
  if (!frame || typeof frame.url !== 'string' || !/youtube(-nocookie)?\.com\/embed\//.test(frame.url)) return;
  frame.executeJavaScript(qualityCapSnippet(quality)).catch(() => {});
}

// 메인 창 임베드 화질 상한: 영상 최소화 중엔 'tiny'(144p) — 안 보이는 영상을 480p로 받느라 데이터가 소리만의 3~5배였다(실측).
// 소리만 받는 방법은 임베드 플레이어에 없다(화질 하한이 144p). null이면 상한 없음(유튜브 자동).
let mainEmbedQuality = null;

function capMainEmbed(frame) {
  capEmbedQuality(frame, mainEmbedQuality); // null이면 걸어 둔 상한을 푼다(스니펫이 처리)
}

function refreshEmbedChrome(wc) {
  if (!wc || wc.isDestroyed()) return;
  // 곡마다 불린다 — 임베드 iframe이 그 사이 새로 로드됐어도 가드를 다시 심어 둔다(이미 있으면 무시됨).
  // 가사 창(음소거 미러)은 소리가 없으므로 메인 창일 때만.
  const isMain = mainWindow && !mainWindow.isDestroyed() && wc === mainWindow.webContents;
  try {
    for (const frame of wc.mainFrame.framesInSubtree) {
      if (isMain) { installAudioGuard(frame); capMainEmbed(frame); }
      else capEmbedQuality(frame, 'small');
      hideEmbedChrome(frame);
    }
  } catch {}
}

// ── 오디오 가드: 볼륨 상한(누출 차단) + 자동 싱크용 소리 받기 — audio-guard.js 참고 ──
// 앱 볼륨은 렌더러가 소유하지만, 실제 소리가 나는 곳은 유튜브 프레임(임베드 iframe·직접 재생 웹뷰)이다.
// main이 현재 상태를 들고 있다가 그런 프레임이 뜰 때마다 가드를 심고, 바뀔 때마다 모든 프레임에 뿌린다.
const AUDIO_GUARD_CODE = fs.readFileSync(path.join(SRC_DIR, 'inject', 'audio-guard.js'), 'utf8');

// 렌더러의 체감 볼륨 커브와 같은 식 (effectiveVolume): 0~100 → 진폭 0~1 (40dB 구간 dB 선형)
function volumeToCap(volume) {
  const v = Number(volume);
  if (!Number.isFinite(v) || v <= 0) return 0;
  return Math.min(1, Math.pow(10, (Math.min(100, v) - 100) / 50));
}

// 시작 시 settings.json에서 복원 — 렌더러가 상태를 보내기 전에 뜬 프레임도 올바른 상한을 갖게
let audioState = { cap: 0 };
function loadInitialAudioState() {
  try {
    const saved = JSON.parse(fs.readFileSync(SETTINGS_FILE(), 'utf8'));
    audioState = { cap: saved.volume != null ? volumeToCap(saved.volume) : 1 };
  } catch {
    audioState = { cap: 1 }; // 설정 파일이 없으면 렌더러 기본 볼륨(100)과 같게
  }
}

function isYoutubeFrame(frame) {
  return !!frame && typeof frame.url === 'string' && /youtube(-nocookie)?\.com\//.test(frame.url);
}

function installAudioGuard(frame) {
  if (!isYoutubeFrame(frame)) return Promise.resolve(false);
  const code = `window.__ympAudioInit = ${JSON.stringify(audioState)};\n${AUDIO_GUARD_CODE}\n`
    + `window.__ympSetAudio && window.__ympSetAudio(${JSON.stringify(audioState)}); !!window.__ympAudio`;
  return frame.executeJavaScript(code).then((ok) => !!ok).catch(() => false);
}

// 소리가 날 수 있는 모든 유튜브 프레임 — 메인 창의 임베드 + 직접 재생 웹뷰
function audioFrames() {
  const frames = [];
  for (const wc of [mainWindow && mainWindow.webContents, webviewWC]) {
    if (!wc || wc.isDestroyed()) continue;
    try { for (const f of wc.mainFrame.framesInSubtree) if (isYoutubeFrame(f)) frames.push(f); } catch {}
  }
  return frames;
}

function pushAudioState() {
  const code = `window.__ympSetAudio && window.__ympSetAudio(${JSON.stringify(audioState)}); 0`;
  for (const f of audioFrames()) f.executeJavaScript(code).catch(() => {});
}

// 직접 재생 웹뷰용 프리로드: 오디오 가드를 페이지 스크립트보다 먼저 실행한다. 광고는 페이지 안에서 손대지 않는다
// (페이지 안 가로채기는 유튜브 감지기에 걸린다 — ad-netprune.js가 네트워크 단계에서 걷어낸다).
// 웹뷰는 샌드박스라 프리로드에서 로컬 파일을 require할 수 없으므로 가드 코드를 userData의 파일로 써서 붙인다.
// 초기 상태는 동기 IPC로 받아 둔다 — 첫 영상이 재생되기 전에 상한이 걸려 있어야 한다.
function buildWebviewPreload() {
  const file = path.join(app.getPath('userData'), 'webview-preload.js');
  const body = [
    "try { window.__ympAudioInit = require('electron').ipcRenderer.sendSync('audio:state'); } catch (e) {}",
    AUDIO_GUARD_CODE,
  ].join('\n;\n');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
  return file;
}
let webviewPreloadPath = null;

const AD_PRUNE_SNIPPET = `(() => {
  if (window.__ympAdPrune) return;
  window.__ympAdPrune = true;
  const AD_KEYS = ['adPlacements', 'playerAds', 'adSlots', 'adBreakHeartbeatParams'];
  const prune = (o) => {
    if (!o || typeof o !== 'object') return o;
    for (const k of AD_KEYS) { if (k in o) { try { delete o[k]; } catch (e) {} } }
    if (o.playerResponse) prune(o.playerResponse);
    return o;
  };
  const np = JSON.parse;
  JSON.parse = function (t, r) { return prune(np.call(this, t, r)); };
  if (window.Response && Response.prototype && Response.prototype.json) {
    const nj = Response.prototype.json;
    Response.prototype.json = function (...a) { return nj.apply(this, a).then(prune); };
  }
})()`;

function hideEmbedChrome(frame, attempt = 0) {
  if (!frame || typeof frame.url !== 'string' || !/youtube(-nocookie)?\.com\//.test(frame.url)) return;
  // 임베드 플레이어가 받는 광고 데이터를 걷어낸다 (곡 전환은 loadVideoById → XHR이라 여기서 잡힌다)
  frame.executeJavaScript(AD_PRUNE_SNIPPET).catch(() => {});
  frame.executeJavaScript(`(() => {
    // ① 알려진 클래스는 CSS로 차단
    let s = document.getElementById('__ymp_no_chrome');
    if (!s) {
      s = document.createElement('style');
      s.id = '__ymp_no_chrome';
      (document.head || document.documentElement).appendChild(s);
    }
    s.textContent = ${JSON.stringify(EMBED_CHROME_CSS)};

    // ② 클래스 이름·구조가 바뀌어도 통하도록: <video>로 이어지는 계보(조상 체인)만 남기고,
    //    그 각 단계의 형제 요소를 전부 숨긴다 = 영상 말고 화면에 그려지는 것이 남지 않는다.
    //    (로딩·오류 표시와 head/script류는 예외 — 유튜브 자막도 숨긴다, 가사는 앱이 보여 준다.) 유튜브가 나중에 만들어 붙여도 옵저버가 즉시 숨긴다.
    const hideOverlays = () => {
      const v = document.querySelector('video');
      if (!v) return;
      const keep = new Set();
      for (let n = v; n; n = n.parentElement) keep.add(n);
      for (const node of keep) {
        for (const child of Array.from(node.children)) {
          if (keep.has(child)) continue;
          const tag = child.tagName;
          if (tag === 'HEAD' || tag === 'SCRIPT' || tag === 'STYLE' || tag === 'LINK' || tag === 'TEMPLATE') continue;
          const cls = String(child.className || '');
          if (/spinner|error|loading/i.test(cls)) continue;
          if (child.style.display !== 'none') child.style.setProperty('display', 'none', 'important');
        }
      }
    };
    hideOverlays();
    if (!window.__ympChromeGuard) {
      window.__ympChromeGuard = new MutationObserver(() => {
        if (!document.getElementById('__ymp_no_chrome')) (document.head || document.documentElement).appendChild(s);
        hideOverlays();
      });
      window.__ympChromeGuard.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style'] });
    }
    return document.querySelectorAll('#movie_player').length;
  })()`).catch(() => {
    if (attempt < 4) setTimeout(() => hideEmbedChrome(frame, attempt + 1), 600); // 프레임 준비 전이면 재시도
  });
}

let mainWindow = null;

// 소리 끊김 진단 기록 한 줄(시각은 chromium-audio.log와 같은 로컬 시각 MMDD/HHMMSS.mmm)
function writeDiag(kind, data) {
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, '0');
  const ts = `${p(d.getMonth() + 1)}${p(d.getDate())}/${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
  fs.appendFile(AUDIO_DIAG_FILE, `${ts} ${String(kind).slice(0, 20)} ${JSON.stringify(data || {}).slice(0, 300)}\n`, () => {});
}

// ── 오디오 출력 자동 복구 ──
// 크로미움은 장치 스트림을 못 열면 소리 없는 가짜 출력(FAKE)으로 바꾸고 영상은 그대로 진행시킨다 = 진행 시간만 흐르는 무음.
// 그 대체는 같은 형식의 스트림이 하나도 없는 상태가 5초 이어져야 풀린다(audio_output_resampler.cc의 재초기화 타이머).
// 곡이 이어 재생되면 스트림이 끊기지 않아 다음 곡도 계속 무음이었다(사용자 신고 2026-10-15: 진행 시간은 흐르고, 다음 곡을
// 여러 번 누르거나 한참 기다려야 풀림 — 직접 재생 곡의 로딩 대기처럼 5초 넘는 공백이 생겨야 풀린 것).
// 그래서 자기 크로미움 기록에서 대체 흔적을 보면 소리가 나는 창(메인 + 직접 재생 웹뷰)을 6초 음소거한다 — 음소거는 기록되지 않는
// 별도 가짜 경로로 스트림을 옮기므로 대체에 묶인 스트림이 모두 닫히고, 5초 뒤 대체가 풀린 상태에서 다시 실제 장치로 연다.
// 흔적: 'AMB::MakeAudioOutputStream(… format: FAKE' — 장치 실패 뒤 대체 경로에서만 기록된다(게이트·미리 듣기 창의 음소거 스트림은 안 남음).
// 다시 열었는데도 또 떨어지면(장치가 아직 없음) 새 흔적이 없어도 20초 → 40초 → … 최대 5분 간격으로 다시 시도한다 — 대체에 묶인
// 스트림은 새 물리 스트림을 만들지 않아 흔적이 다시 안 남을 수 있다.
const AUDIO_RESET_MS = 6000;
const AUDIO_VERIFY_MS = 4000; // 다시 연 직후 이 시간 안에 또 대체가 보이면 실패
let audioLogPos = -1;
let audioLogReading = false;
let audioFake = false; // 대체가 보였고 아직 복구되지 않았다
let audioVerifyUntil = 0;
let audioRetryAt = 0;
let audioResetFails = 0;

async function checkAudioLog() {
  if (audioLogReading) return;
  audioLogReading = true;
  let fh = null;
  try {
    let size = (await fs.promises.stat(AUDIO_LOG_FILE)).size;
    // 며칠 켜 두면 계속 커진다(재생 중 시간당 약 0.6MB) — 20MB를 넘으면 비운다(크로미움은 덧붙여 쓰므로 비워도 이어서 쓴다)
    if (size > 20 * 1024 * 1024) {
      await fs.promises.truncate(AUDIO_LOG_FILE, 0);
      size = 0;
    }
    if (audioLogPos < 0 || size < audioLogPos) audioLogPos = size; // 시작 시점(또는 파일 교체) 이전 기록은 보지 않는다
    if (size === audioLogPos) return;
    const len = Math.min(size - audioLogPos, 1 << 20);
    const buf = Buffer.alloc(len);
    fh = await fs.promises.open(AUDIO_LOG_FILE, 'r');
    await fh.read(buf, 0, len, audioLogPos);
    const text = buf.toString('utf8');
    const cut = text.lastIndexOf('\n') + 1; // 덜 쓰인 마지막 줄은 다음에
    if (cut === 0 && len < 1 << 20) return;
    audioLogPos += cut || len;
    if (/AMB::MakeAudioOutputStream\([^\n]*format: FAKE/.test(text.slice(0, cut || len))) audioFake = true;
  } catch {} finally {
    if (fh) fh.close().catch(() => {});
    audioLogReading = false;
  }
  resetAudioOutputIfNeeded();
}

function resetAudioOutputIfNeeded() {
  const now = Date.now();
  if (audioVerifyUntil && now >= audioVerifyUntil) {
    audioVerifyUntil = 0;
    if (audioFake) {
      audioResetFails++;
      audioRetryAt = now + Math.min(300000, 20000 * 2 ** (audioResetFails - 1));
    } else {
      audioResetFails = 0;
    }
    writeDiag('audio-reset-result', { ok: !audioFake, fails: audioResetFails });
  }
  if (!audioFake || audioVerifyUntil || now < audioRetryAt || !mainWindow || mainWindow.isDestroyed()) return;
  audioFake = false;
  audioVerifyUntil = now + AUDIO_RESET_MS + AUDIO_VERIFY_MS;
  writeDiag('audio-reset', { fails: audioResetFails });
  const wc = mainWindow.webContents;
  wc.setAudioMuted(true);
  wc.send('audio:reset', AUDIO_RESET_MS); // 직접 재생 웹뷰는 렌더러가 같은 시간 동안 막아 둔다(오디오 게이트가 그 사이 열지 않게)
  setTimeout(() => { if (!wc.isDestroyed()) wc.setAudioMuted(false); }, AUDIO_RESET_MS);
}

function createWindow(port) {
  const win = mainWindow = new BrowserWindow({
    width: 1420,
    height: 800,
    title: 'YouTube Music',
    backgroundColor: '#000000',
    // 메뉴 막대는 늘 숨긴다(F11·Ctrl+R 같은 기본 메뉴 단축키는 숨겨도 동작). autoHideMenuBar면 Alt를 누를 때마다
    // File/Edit/View/Window 막대가 튀어나와 화면이 밀린다 — Alt+1~5 전역 단축키를 쓰는 앱이라 매번 걸렸다(사용자 지적)
    autoHideMenuBar: false,
    icon: path.join(ROOT, process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    webPreferences: {
      preload: path.join(SRC_DIR, 'preload.js'),
      webviewTag: true, // 임베드 차단 곡의 워치페이지 폴백 재생용
      backgroundThrottling: false, // 최소화 중에도 곡 종료 감지·진행 위치 전달이 계속 돌아야 한다
    },
  });
  win.setMenuBarVisibility(false);
  // 임베드 iframe이 뜨거나 다시 로드될 때마다 유튜브 자체 UI를 숨기는 CSS를 심는다
  win.webContents.on('did-frame-finish-load', (_event, isMainFrame, frameProcessId, frameRoutingId) => {
    if (isMainFrame) return;
    let frame = null;
    try { frame = webFrameMain.fromId(frameProcessId, frameRoutingId); } catch {}
    installAudioGuard(frame); // 볼륨 상한·소리 받기 — 소리가 나는 임베드에만 (가사 창 미러는 음소거라 제외)
    if (mainEmbedQuality) capEmbedQuality(frame, mainEmbedQuality);
    try { hideEmbedChrome(frame); } catch {}
  });
  // F11(기본 메뉴의 전체화면 토글) 등 앱 버튼을 거치지 않은 경로로 전체화면이 바뀌어도
  // 렌더러의 몰입 모드(사이드바 숨김·해제 버튼)가 따라오도록 상태를 알린다
  win.on('enter-full-screen', () => win.webContents.send('window:fullscreen', true));
  win.on('leave-full-screen', () => win.webContents.send('window:fullscreen', false));
  // 폴백 웹뷰(워치페이지)에 오디오 가드 프리로드를 붙인다. 가드는 HTMLMediaElement.prototype을 가로채야 하므로
  // 페이지와 같은 월드가 필요하다(contextIsolation 끔, nodeIntegration은 끈 채).
  win.webContents.on('will-attach-webview', (_event, webPreferences) => {
    if (!webviewPreloadPath) {
      try { webviewPreloadPath = buildWebviewPreload(); } catch { return; } // 못 쓰면 가드 없이 붙는다(볼륨은 주입 인터벌이 맞춘다)
    }
    webPreferences.preload = webviewPreloadPath;
    webPreferences.contextIsolation = false;
    webPreferences.nodeIntegration = false;
  });
  win.loadURL(`http://127.0.0.1:${port}/`);
  win.on('closed', () => {
    if (lyricsWindow && !lyricsWindow.isDestroyed()) lyricsWindow.close();
    if (lyricsSettingsWindow && !lyricsSettingsWindow.isDestroyed()) lyricsSettingsWindow.close();
    loadAnalysisFrame(null); // 숨은 창이 남으면 window-all-closed가 오지 않아 앱이 끝나지 않는다
    mainWindow = null;
  });
}

let webviewWC = null; // 폴백 웹뷰의 webContents (창에 하나뿐)
let adBlockEnabled = true; // 유튜브가 광고 차단을 감지하면 false로 내려간다 (adblock:disable)

// 직접 재생 웹뷰마다 네트워크 단계 광고 제거(ad-netprune.js)를 한 번만 건다. 실패해도(다른 디버거가 붙어 있는 등)
// 재생은 그대로 된다 — 광고가 남을 뿐이고, 그 소리는 호스트 오디오 게이트가 막는다.
const adNetPruneReady = new Map(); // webContents id → 준비 프라미스
function adNetPruneFor(wc) {
  if (!adNetPruneReady.has(wc.id)) adNetPruneReady.set(wc.id, attachAdNetPrune(wc).then(() => true, () => false));
  return adNetPruneReady.get(wc.id);
}

app.whenReady().then(async () => {
  const port = await startServer();
  lyricsServerPort = port;
  lyricsSettings = loadLyricsSettings();
  loadInitialAudioState();
  loadLyricsOffsets();
  loadLyricsPresets();
  // 가사 저장소(게스트 로컬 재생목록 곡만 — 연결 정보로) + 자동 싱크(음성 인식 실행 파일·모델이 있을 때만)
  lyricsStore = new LyricsStore(path.join(app.getPath('userData'), 'lyrics-store'));
  const savedLists = loadPlaylists();
  lyricsStore.load(localListIds(savedLists));
  lyricsStore.setAddedLists(addedLists(savedLists)); // 내 편집으로 더한 곡도 가사 저장 대상
  asrReady = asrRunner.available();
  syncEngine.enabled = lyricsSettings.autoSync;
  pruneMtCache();
  // 광고/추적 도메인 차단 — **메인 창(앱 UI + 임베드 플레이어)에서 나온 요청만** 막는다.
  // 폴백(워치페이지) 웹뷰까지 막으면 유튜브가 광고 차단으로 감지해 "서비스 약관을 위반하는
  // 광고 차단 프로그램" 화면으로 재생을 통째로 막는다. 예전에는 "웹뷰가 아니면 차단"이라는
  // 반대 조건이었는데, 워치페이지의 광고 요청 중 서비스 워커/워커에서 나가는 것들은
  // details.webContentsId가 비어 있어 그 조건에 걸려 결국 차단됐다 — 감지의 직접 원인.
  // 그래서 화이트리스트가 아니라 **메인 창 id와 일치할 때만** 취소하도록 뒤집었다.
  session.defaultSession.webRequest.onBeforeRequest(
    { urls: AD_URL_PATTERNS },
    (details, callback) => callback({
      cancel: adBlockEnabled
        && ((!!mainWindow && !mainWindow.isDestroyed() && details.webContentsId === mainWindow.webContents.id)
          // 미리 듣기 창(예전엔 메인 창 안 iframe이라 같이 막혔다)
          || (!!analysisWindow && !analysisWindow.isDestroyed() && details.webContentsId === analysisWindow.webContents.id)),
    })
  );

  // 구글 로그인 흐름은 Firefox로 위장 — UA 교체 + 크로미움 클라이언트 힌트(Sec-CH-UA) 제거.
  // (크롬 UA를 흉내 내면 힌트 불일치·크롬 전용 API 검사로 "안전하지 않은 브라우저" 차단)
  // accounts.* 도메인은 항상 적용하고, 로그인 흐름이 경유하는 나머지 구글 도메인
  // (ogs.google.com·gstatic 등)은 로그인 창에서 나온 요청에만 적용해 위장을 흐름 전체에서
  // 일관되게 유지한다. 그 외(웹뷰·임베드) 요청은 손대지 않는다.
  session.defaultSession.webRequest.onBeforeSendHeaders(
    {
      urls: [
        '*://accounts.google.com/*', '*://accounts.youtube.com/*', '*://*.google.com/*',
        '*://*.gstatic.com/*', '*://*.googleusercontent.com/*', '*://*.youtube.com/*',
      ],
    },
    (details, callback) => {
      const fromLoginWin = loginWin && !loginWin.isDestroyed()
        && details.webContentsId === loginWin.webContents.id;
      const isAccounts = /^https:\/\/accounts\.(google|youtube)\.com\//.test(details.url);
      if (!fromLoginWin && !isAccounts) return callback({ requestHeaders: details.requestHeaders });
      const headers = { ...details.requestHeaders };
      for (const key of Object.keys(headers)) {
        if (/^sec-ch-ua/i.test(key)) delete headers[key];
      }
      headers['User-Agent'] = FIREFOX_UA;
      callback({ requestHeaders: headers });
    }
  );

  ipcMain.handle('playlists:load', () => loadPlaylists());
  ipcMain.handle('playlists:save', (_event, playlists) => {
    savePlaylists(playlists);
    if (lyricsStore) {
      lyricsStore.setLocalLists(localListIds(playlists)); // 지운 재생목록의 곡 가사는 정리된다
      lyricsStore.setAddedLists(addedLists(playlists)); // 내 편집으로 더한 곡도 가사 저장 대상
    }
  });
  // 디자인 설정: 렌더러 localStorage는 서버 포트가 매번 바뀌어(오리진 변경) 유지되지 않으므로 파일로 저장
  ipcMain.handle('settings:load', () => {
    try {
      return JSON.parse(fs.readFileSync(SETTINGS_FILE(), 'utf8'));
    } catch {
      return null;
    }
  });
  ipcMain.handle('settings:save', (_event, settings) => {
    fs.mkdirSync(path.dirname(SETTINGS_FILE()), { recursive: true });
    fs.writeFileSync(SETTINGS_FILE(), JSON.stringify(settings, null, 2));
  });
  ipcMain.handle('titles:fetch', (_event, ids) => fetchTitles(ids));
  // 로컬 재생목록의 곡 목록을 가사 저장소에 알린다(끝까지 받으면 빠진 곡의 가사를 지운다)
  ipcMain.handle('playlist:fetchFirst', async (_event, listId) => {
    const r = await fetchPlaylistFirst(listId);
    if (lyricsStore) {
      const ids = (r.items || []).map((it) => it && it.id).filter(Boolean);
      lyricsStore.beginScan(String(listId), ids);
      if (!r.cont) lyricsStore.addScan(String(listId), [], true);
    }
    if (r.cont) r.cont.listId = String(listId);
    return r;
  });
  ipcMain.handle('playlist:fetchMore', async (_event, cont) => {
    const r = await fetchPlaylistMore(cont);
    if (lyricsStore && cont && cont.listId) lyricsStore.addScan(cont.listId, (r.items || []).map((it) => it && it.id).filter(Boolean), !r.cont);
    return r;
  });
  ipcMain.handle('playlist:meta', (_event, listId) => fetchPlaylistMeta(listId));
  // 구글 계정 연동 + 유튜브 검색
  ipcMain.handle('account:status', () => fetchAccountStatus());
  ipcMain.handle('account:login', (event) => openLoginWindow(BrowserWindow.fromWebContents(event.sender)));
  ipcMain.handle('account:logout', () => accountLogout());
  ipcMain.handle('account:playlists', () => fetchAccountPlaylists());
  ipcMain.handle('account:addToPlaylist', (_event, p) => addToPlaylist(p.playlistId, p.videoId));
  ipcMain.handle('search:videos', (_event, query) => searchVideos(query));
  ipcMain.handle('recs:fetch', (_event, p) => fetchPlaylistRecs(p));
  ipcMain.handle('lyrics:settings:get', () => lyricsSettings);
  ipcMain.handle('lyrics:settings:save', (_event, settings) => updateLyricsSettings(settings));
  ipcMain.handle('lyrics:settings:reset', () => updateLyricsSettings(DEFAULT_LYRICS_SETTINGS));
  ipcMain.handle('lyrics:data:get', () => shownLyricsData());
  // 재생목록 세부 정보: 이 재생목록 곡의 가사 저장 용량 / 지우기
  ipcMain.handle('lyrics-storage:usage', (_event, listId) => (lyricsStore ? lyricsStore.listUsage(String(listId || '')) : null));
  ipcMain.handle('lyrics-storage:clear', (_event, listId) => {
    if (!lyricsStore) return null;
    const removed = lyricsStore.clearList(String(listId || ''));
    for (const vid of removed) { if (vid !== lyricsState.id) syncMeta.delete(vid); } // 지금 곡은 들으며 다시 저장된다
    return { removed: removed.length };
  });
  ipcMain.handle('lyrics:offset:get', () => currentLyricsOffset());
  ipcMain.on('lyrics:prefetch', (_event, info) => { prefetchLyrics(info).catch(() => {}); });
  ipcMain.handle('lyrics:presets:list', () => presetNames());
  ipcMain.handle('lyrics:presets:save', (_event, name) => saveLyricsPreset(name));
  ipcMain.handle('lyrics:presets:apply', (_event, name) => applyLyricsPreset(name));
  ipcMain.handle('lyrics:presets:delete', (_event, name) => deleteLyricsPreset(name));
  ipcMain.handle('lyrics:shortcuts', () => lyricsShortcutStatus);
  ipcMain.handle('app:version', () => app.getVersion());
  // 곡이 바뀔 때마다(임베드 프레임이 새로 준비될 수 있으므로) 유튜브 UI 숨김 CSS를 다시 심는다
  ipcMain.on('embed:refresh-chrome', (event) => refreshEmbedChrome(event.sender));
  ipcMain.on('embed:quality', (event, quality) => {
    mainEmbedQuality = quality === 'tiny' ? 'tiny' : null;
    try { for (const frame of event.sender.mainFrame.framesInSubtree) capMainEmbed(frame); } catch {}
  });
  // 플로팅 창의 설정 버튼 → 플로팅 창 옆에 별도 설정 팝업 (메인 창의 디자인 설정 섹션과 같은 값을 공유)
  ipcMain.on('lyrics:settings:open', showLyricsSettingsWindow);
  ipcMain.on('lyrics:settings:close', () => {
    if (lyricsSettingsWindow && !lyricsSettingsWindow.isDestroyed()) lyricsSettingsWindow.close();
  });
  // 렌더러가 상호작용 요소 위에 커서가 있는지 알려준다 → 그 동안만 창이 마우스를 받는다
  ipcMain.on('app:theme', (_event, theme) => {
    if (!theme || typeof theme !== 'object') return;
    appTheme = { accent: String(theme.accent || '#1db954'), base: String(theme.base || '#000'), panel: String(theme.panel || '#18191f') };
    if (lyricsWindow && !lyricsWindow.isDestroyed()) lyricsWindow.__themeSent = true;
    sendThemeToLyricsWindows();
  });
  ipcMain.handle('lyrics:theme:get', () => appTheme); // 창이 뜬 뒤 스스로 가져간다 (did-finish-load 시점엔 아직 isLoading일 수 있다)
  ipcMain.on('lyrics:drag', (_event, flag) => { if (flag) beginLyricsDrag(); else endLyricsDrag(); });
  ipcMain.on('lyrics:resize', (_event, edge) => { if (edge) beginLyricsResize(String(edge)); else endLyricsResize(); });
  // 플로팅 창의 재생 컨트롤 → 메인 창. seek는 0~1 비율, volume은 0~100 값을 함께 넘긴다.
  ipcMain.on('lyrics:control', (_event, action, value) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (['previous', 'toggle-play', 'next', 'seek', 'seek-by', 'volume', 'volume-save', 'volume-step', 'mute-toggle'].includes(action)) {
      mainWindow.webContents.send('lyrics:control', action, Number(value));
    }
  });
  ipcMain.on('lyrics:update', (_event, data) => updateLyricsState(data));
  ipcMain.on('lyrics:toggle', toggleLyricsWindow);
  ipcMain.on('lyrics:hide', () => {
    if (lyricsWindow && !lyricsWindow.isDestroyed()) lyricsWindow.hide();
  });
  ipcMain.on('lyrics:retry', () => {
    if (!lyricsKey) return;
    // 다시 찾기 = 저장본·자동 싱크 상태도 버리고 처음부터
    if (lyricsStore && lyricsState.id) lyricsStore.remove(lyricsState.id);
    syncEngine.drop(lyricsState.id);
    syncMeta.delete(lyricsState.id);
    searchAlternatives.delete(lyricsKey);
    lyricsCache.delete(lyricsKey);
    lyricsData = null;
    sendLyricsToWindow();
    if (lyricsState.status !== 'idle' && lyricsState.title) {
      loadLyricsForState(lyricsState, lyricsKey).catch(() => {});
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
      const display = lyricsKey ? activateLyrics(lyricsKey, data, { reset: true, userSelected: true }) : data;
      lyricsData = display;
      if (lyricsKey) lyricsCache.set(lyricsKey, display);
      sendLyricsToWindow();
      if (lyricsKey) augmentForeignLyrics(lyricsKey, display);
    }
    return data;
  });
  // 지금 곡의 가사만 삭제(저장본 포함)
  ipcMain.handle('lyrics:delete', () => deleteCurrentLyrics());
  // 사용자가 붙여넣은 가사 — 본문이면 대략 싱크 → 자동 싱크, "[00:12.34]" 꼴이면 싱크 가사로(그래도 소리로 확인·보정)
  ipcMain.handle('lyrics:paste', (_event, text) => {
    const raw = String(text || '').slice(0, 20000);
    if (!lyricsKey || !raw.trim()) return null;
    const synced = /\[\d{1,3}:\d{2}/.test(raw) ? parseLrc(raw) : [];
    const lines = synced.length >= 3 ? synced : parsePlainLyrics(raw);
    if (lines.length < 2) return null;
    const data = {
      source: 'user', id: `${lyricsState.id || 'x'}-${Date.now()}`, title: lyricsState.title, artist: lyricsState.artist,
      lines, plain: synced.length < 3, hasKorean: lines.some((l) => hasHangul(l.text)),
    };
    const display = activateLyrics(lyricsKey, data, { reset: true, userSelected: true });
    lyricsData = display;
    lyricsCache.set(lyricsKey, display);
    sendLyricsToWindow();
    augmentForeignLyrics(lyricsKey, display);
    return { lines: lines.length, plain: data.plain };
  });
  // "싱크 가사 무시하고 텍스트 가사 찾기" — 텍스트 출처만 다시 찾아 자동 싱크로 맞춘다(이미 들은 소리가 있으면 즉시)
  ipcMain.handle('lyrics:text-only', async () => {
    if (!lyricsKey || !lyricsState.id) return null;
    const state = { ...lyricsState };
    const key = lyricsKey;
    const info = fetchVideoMusicInfo(state.id);
    const alt = state.altTitle && state.altTitle !== state.title ? [{ title: state.altTitle, artist: state.altArtist || state.artist }] : [];
    let found = null;
    try {
      found = await findLyricsCandidates(state.title, state.artist, state.duration, {
        musicInfo: info.then((i) => (i && i.title ? i : null)), description: info.then((i) => (i && i.description) || ''),
        videoId: state.id, alt, textOnly: true,
      });
    } catch {}
    if (!found || !found.best || key !== lyricsKey) return null;
    searchAlternatives.set(key, { alternatives: found.alternatives || [], extras: null });
    const display = activateLyrics(key, found.best, { reset: true });
    lyricsData = display;
    lyricsCache.set(key, display);
    sendLyricsToWindow();
    augmentForeignLyrics(key, display);
    return { source: found.best.source, title: found.best.title, lines: found.best.lines.length };
  });
  // 유튜브가 광고 차단을 감지하면(워치페이지의 차단 화면) 이 세션에서는 차단을 통째로 끈다 —
  // 감지를 피해 다니는 대신 차단을 그만두는 쪽이 재생을 되살리는 확실한 길이다.
  ipcMain.on('adblock:disable', () => { adBlockEnabled = false; });
  // 오디오 상태: 렌더러가 볼륨을 바꿀 때마다 보낸다 → 모든 유튜브 프레임에 즉시 반영
  ipcMain.on('audio:set', (_event, state) => {
    const next = state && typeof state === 'object' ? state : {};
    audioState = {
      ...audioState, // capture(자동 싱크용 소리 받기)는 main이 정한다
      cap: Number.isFinite(Number(next.cap)) ? Math.min(1, Math.max(0, Number(next.cap))) : audioState.cap,
    };
    pushAudioState();
  });
  // 직접 재생 웹뷰 프리로드가 첫 재생 전에 동기로 받아 간다
  ipcMain.on('audio:state', (event) => { event.returnValue = audioState; });
  // 소리 끊김 진단: 렌더러의 재생 사건을 한 줄씩 남긴다
  ipcMain.on('diag:log', (_event, kind, data) => writeDiag(kind, data));
  // 렌더러가 임베드 재생을 시작하기 전에 가드가 실제로 심겼는지 확인한다 (심긴 프레임이 하나라도 있으면 true)
  ipcMain.handle('audio:guard', async () => {
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    let ok = false;
    try {
      for (const f of mainWindow.webContents.mainFrame.framesInSubtree) {
        if (isYoutubeFrame(f) && await installAudioGuard(f)) ok = true;
      }
    } catch {}
    return ok;
  });
  ipcMain.on('window:set-fullscreen', (event, flag) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win) win.setFullScreen(!!flag);
  });
  // 몰입 모드 해제 버튼 페이드용: 커서가 iframe/webview 위에 있어도 움직임을 알 수 있게 좌표 제공
  ipcMain.handle('window:cursor', () => screen.getCursorScreenPoint());

  // 직접 재생(webview)에서 누른 f 키를 가로채 앱 전체화면 토글로 전달
  // (preventDefault로 유튜브 자체 전체화면 단축키와의 충돌을 차단)
  app.on('web-contents-created', (_event, wc) => {
    if (wc.getType() !== 'webview') return;
    webviewWC = wc;
    // 오디오 게이트는 닫힌 채로 시작 — 렌더러는 새로 만든 웹뷰가 붙기 전에 setAudioMuted(true)를 불러 실패(무시)하고 있었다.
    // 소리는 주입 스크립트가 '음악 재생 중'을 알려 올 때 렌더러가 연다(fallbackAdGate).
    wc.setAudioMuted(true);
    adNetPruneFor(wc); // 첫 유튜브 탐색 전에 걸어 둔다 — 렌더러는 fallback:prepare로 끝나기를 기다린 뒤 곡을 연다
    const wcId = wc.id;
    wc.once('destroyed', () => adNetPruneReady.delete(wcId));
    wc.setBackgroundThrottling(false); // 최소화 중 광고 스킵·종료 감지 인터벌이 늦춰지지 않도록
    wc.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && input.key.toLowerCase() === 'f'
          && !input.control && !input.alt && !input.meta && !input.shift) {
        event.preventDefault();
        if (wc.hostWebContents) wc.hostWebContents.send('window:fs-key');
      }
    });
  });

  // 직접 재생 웹뷰에 곡을 열기 직전 준비: ① 광고 제거 가로채기가 걸렸는지 기다리고 ② 유튜브 서비스 워커 등록을 지운다.
  // 첫 방문 뒤에는 서비스 워커가 다음 워치페이지 탐색을 대신 응답해 페이지 쪽 가로채기를 건너뛴다(실측 — 두 번째 곡부터
  // 광고가 그대로 나왔다). 등록만 지우므로 페이지에서는 워커 등록이 평소처럼 성공한다(요청 차단 같은 흔적이 없다).
  ipcMain.handle('fallback:prepare', async (_event, id) => {
    const wc = webContents.fromId(Number(id));
    if (!wc || wc.isDestroyed() || wc.getType() !== 'webview') return false;
    const ok = await adNetPruneFor(wc);
    try { await wc.session.clearStorageData({ origin: 'https://www.youtube.com', storages: ['serviceworkers'] }); } catch {}
    return ok;
  });

  // 광고 스킵 버튼을 신뢰된 네이티브 마우스 입력으로 클릭 —
  // 페이지 안에서 부르는 click()은 유튜브가 신뢰되지 않은 이벤트로 무시할 수 있다
  ipcMain.on('fallback:click', (_event, pt) => {
    if (!webviewWC || webviewWC.isDestroyed()) return;
    const x = Math.round(Number(pt && pt.x));
    const y = Math.round(Number(pt && pt.y));
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    webviewWC.sendInputEvent({ type: 'mouseMove', x, y });
    webviewWC.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
    webviewWC.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
  });

  createWindow(port);
  setInterval(checkAudioLog, 2000);

  registerLyricsShortcuts();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow(port);
  });
});

// 종료 전에 쿠키를 디스크로 강제 플러시 — 크로미움의 지연 저장 때문에 로그인 직후
// 앱을 닫으면 세션 쿠키가 유실돼 다음 실행에서 로그아웃되는 문제 방지
app.on('will-quit', () => globalShortcut.unregisterAll());

app.on('before-quit', () => {
  session.defaultSession.cookies.flushStore().catch(() => {});
  if (lyricsSettingsWriteTimer) writeLyricsSettings();
  if (lyricsBoundsWriteTimer) writeLyricsBounds();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
