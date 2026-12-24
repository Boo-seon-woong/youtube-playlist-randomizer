// 플로팅 가사 창 · 설정 팝업: 창 만들기, 상태/가사/설정/테마 보내기, 위치 저장, 최상위 유지, 클릭 통과
const { BrowserWindow, ipcMain, screen, webFrameMain, app } = require('electron');
const fs = require('fs');
const path = require('path');
const { SRC_DIR } = require('../../paths');
const ctx = require('../context');
const L = require('./state');
const { hideEmbedChrome, capEmbedQuality } = require('../embed');


const LYRICS_BOUNDS_FILE = () => path.join(app.getPath('userData'), 'lyrics-window.json');
// 창을 드래그하는 동안에만 히트박스 테두리를 보여주기 위한 상태 — 창이 투명해서 어디를 잡고 있는지
// 알기 어렵다. 드래그는 -webkit-app-region이 OS로 넘기므로 렌더러가 알 수 없고, 메인의 'move'로만 안다.
let lyricsDragging = false;
let lyricsDragTimer = null;
// Windows에서 setAlwaysOnTop의 기본 level('floating')은 창을 작업 표시줄 뒤에 두려고 z-order를 다시
// 끼워 넣는데, 이때 TOPMOST가 풀려 플로팅 창이 메인 창 뒤로 숨는다(Electron 41 실측 — isAlwaysOnTop()=false).
// 'screen-saver' level은 그 경로를 타지 않아 최상위가 유지된다. macOS/Linux에서는 level이 z-order에 영향 없음.
const LYRICS_TOP_LEVEL = process.platform === 'win32' ? 'screen-saver' : 'floating';
let lyricsDataSentToMain; // 메인 창(가사 보기 오버레이)에 마지막으로 보낸 가사 객체 — 바뀔 때만 전송

// 창에 보낼 가사: 저장해 둔 연결 정보로 받는 중이면 '가사 연결 중' 자리표시(검색 중과 구분 — 사용자 명세)
let connectingShown = null; // { key, data } — 같은 곡 동안 같은 객체(참조 비교로 다시 보내지 않게)
function shownLyricsData() {
  if (L.data || !L.key || !L.storeConnecting.has(L.key)) return L.data;
  if (!connectingShown || connectingShown.key !== L.key) connectingShown = { key: L.key, data: { connecting: true, lines: [] } };
  return connectingShown.data;
}

function sendLyricsToMain() {
  if (!ctx.mainWindow || ctx.mainWindow.isDestroyed() || ctx.mainWindow.webContents.isLoading()) return;
  const data = shownLyricsData();
  if (lyricsDataSentToMain === data) return;
  lyricsDataSentToMain = data;
  ctx.mainWindow.webContents.send('lyrics:data', data);
}

// 재생 상태(진행 위치)는 250ms마다 오지만 가사·설정은 바뀔 때만 보낸다. 예전엔 셋을 매번 보내 플로팅 창이
// 초당 4번 설정 전체를 다시 적용(문서 전체 스타일 재계산)하고 가사 줄 DOM을 새로 만들었다 — 게임 프레임 저하 원인.
// 가사·설정은 바뀔 때 늘 새 객체로 교체되므로(제자리 수정 없음) 참조 비교로 충분하다.
// 창은 곡(id·제목·아티스트)이 바뀐 상태를 받으면 가사를 비우므로 그때는 가사를 다시 보낸다.
function sendLyricsToWindow() {
  sendLyricsToMain();
  if (!ctx.lyricsWindow || ctx.lyricsWindow.isDestroyed() || ctx.lyricsWindow.webContents.isLoading()) return;
  if (appTheme && !ctx.lyricsWindow.__themeSent) { ctx.lyricsWindow.__themeSent = true; ctx.lyricsWindow.webContents.send('lyrics:theme', appTheme); }
  const sent = ctx.lyricsWindow.__sent || (ctx.lyricsWindow.__sent = {});
  const trackKey = `${L.state.id}\u0000${L.state.title}\u0000${L.state.artist}`;
  ctx.lyricsWindow.webContents.send('lyrics:state', L.state);
  const data = shownLyricsData();
  if (sent.data !== data || sent.trackKey !== trackKey) {
    sent.data = data;
    sent.trackKey = trackKey;
    ctx.lyricsWindow.webContents.send('lyrics:data', data);
  }
  if (sent.settings !== L.settings) {
    sent.settings = L.settings;
    ctx.lyricsWindow.webContents.send('lyrics:settings', L.settings);
    if (sent.videoFit !== L.settings.videoFit) { sent.videoFit = L.settings.videoFit; applyMirrorFit(); }
  }
}

// '영상 작게 표시'의 채우기(cover): 예전엔 iframe을 16:9로 넓혀 사각형 밖을 overflow로 잘랐는데, 윈도우에서 영상이
// 하드웨어 오버레이로 올라가면 그 잘림이 무시돼 영상이 사각형 밖으로 삐져나왔다(사용자 스크린샷 — 개발 PC 그래픽에선 재현 안 됨).
// 이제 iframe은 사각형 크기 그대로 두고 임베드 안에서 영상을 object-fit:cover로 채운다 — 잘라낼 바깥이 아예 없다.
const MIRROR_COVER_CSS = 'html.__ymp_cover .html5-video-container{position:absolute!important;inset:0!important}'
  + 'html.__ymp_cover video{left:0!important;top:0!important;width:100%!important;height:100%!important;object-fit:cover!important}';

function applyMirrorFit(frame) {
  if (!frame && (!ctx.lyricsWindow || ctx.lyricsWindow.isDestroyed())) return;
  const cover = L.settings.videoFit !== 'contain';
  const frames = frame ? [frame] : ctx.lyricsWindow.webContents.mainFrame.framesInSubtree;
  for (const f of frames) {
    if (typeof f.url !== 'string' || !/youtube(-nocookie)?\.com\/embed\//.test(f.url)) continue;
    f.executeJavaScript(`(() => {
      if (!document.getElementById('__ymp_cover_css')) {
        const s = document.createElement('style');
        s.id = '__ymp_cover_css';
        s.textContent = ${JSON.stringify(MIRROR_COVER_CSS)};
        (document.head || document.documentElement).appendChild(s);
      }
      document.documentElement.classList.toggle('__ymp_cover', ${cover});
    })()`).catch(() => {});
  }
}

// 메인 앱 테마(포인트·배경·패널 색)를 가사 창과 설정 팝업에도 뿌린다 — 재생바·슬라이더·카드 배경이 따라간다
let appTheme = null;

function sendThemeToLyricsWindows() {
  if (!appTheme) return;
  for (const win of [ctx.lyricsWindow, ctx.lyricsSettingsWindow]) {
    if (!win || win.isDestroyed()) continue;
    win.webContents.send('lyrics:theme', appTheme);
  }
}

// 플로팅 창 설정 UI는 메인 창의 디자인 설정 패널과 별도 설정 팝업 두 곳 — 양쪽에 같은 값을 뿌린다
function sendLyricsSettingsToMain() {
  for (const win of [ctx.mainWindow, ctx.lyricsSettingsWindow]) {
    if (!win || win.isDestroyed() || win.webContents.isLoading()) continue;
    win.webContents.send('lyrics:settings', L.settings);
  }
}


function loadLyricsBounds() {
  try {
    const bounds = JSON.parse(fs.readFileSync(LYRICS_BOUNDS_FILE(), 'utf8'));
    if ([bounds.x, bounds.y].every(Number.isFinite)) {
      return { x: Math.round(bounds.x), y: Math.round(bounds.y), width: L.settings.width, height: L.settings.height };
    }
  } catch {}
  const area = screen.getPrimaryDisplay().workArea;
  return {
    x: Math.round(area.x + (area.width - L.settings.width) / 2),
    y: Math.round(area.y + area.height - L.settings.height - 30),
    width: L.settings.width,
    height: L.settings.height,
  };
}

// 창 이동('moved')과 크기 슬라이더는 연속으로 발생하므로 마찬가지로 묶어서 쓴다
let lyricsBoundsWriteTimer = null;

function writeLyricsBounds() {
  clearTimeout(lyricsBoundsWriteTimer);
  lyricsBoundsWriteTimer = null;
  if (!ctx.lyricsWindow || ctx.lyricsWindow.isDestroyed()) return;
  fs.mkdirSync(path.dirname(LYRICS_BOUNDS_FILE()), { recursive: true });
  fs.writeFileSync(LYRICS_BOUNDS_FILE(), JSON.stringify(ctx.lyricsWindow.getBounds()));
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

// Windows 작업 표시줄·알림 플라이아웃도 topmost라, 같은 밴드 안에서 z-order가 밀리면 가사 창을
// 덮어버린다(실측: 작업 표시줄이 가사 창 위로 올라옴). 폴링으로 계속 감시하지 않고 **창을 보이게
// 할 때와 Alt+5를 눌렀을 때만** 최상위를 다시 못박는다(다른 단축키는 이 동작을 하지 않는다). SetWindowPos는 SWP_NOACTIVATE라 포커스를 건드리지 않으므로 게임 중에도 안전하다.
function keepLyricsOnTop() {
  if (!ctx.lyricsWindow || ctx.lyricsWindow.isDestroyed() || !ctx.lyricsWindow.isVisible()) return;
  if (!L.settings.alwaysOnTop) return;
  if (!ctx.lyricsWindow.isAlwaysOnTop()) ctx.lyricsWindow.setAlwaysOnTop(true, LYRICS_TOP_LEVEL);
  ctx.lyricsWindow.moveTop();
}

// 마우스: 클릭 활성화 상태면 창 전체가 마우스를 받는다(가사·빈 곳 포함). 예전의 '상호작용 요소 위에서만 받기'(lyrics:hit)는
// 사용자 요청으로 되돌렸다(2026-10-13) — 대신 커서가 창 위에 있으면 창 경계 테두리를 보여 준다(lyrics.js).
// 잠금(clickThrough) 모드는 forward 없이 통째로 무시한다 — 마우스 이동까지 받으면 눌리지도 않는 버튼이 hover로 떠서 혼란스럽다.
function applyLyricsClickThrough() {
  if (!ctx.lyricsWindow || ctx.lyricsWindow.isDestroyed()) return;
  ctx.lyricsWindow.setIgnoreMouseEvents(!!L.settings.clickThrough);
}

function showLyricsSettingsWindow() {
  if (ctx.lyricsSettingsWindow && !ctx.lyricsSettingsWindow.isDestroyed()) {
    ctx.lyricsSettingsWindow.show();
    ctx.lyricsSettingsWindow.focus();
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
  if (ctx.lyricsWindow && !ctx.lyricsWindow.isDestroyed()) {
    const b = ctx.lyricsWindow.getBounds();
    x = b.x + b.width + 12;
    y = b.y - Math.round((height - b.height) / 2);
  }
  x = Math.max(area.x, Math.min(area.x + area.width - width, x));
  y = Math.max(area.y, Math.min(area.y + area.height - height, y));
  ctx.lyricsSettingsWindow = new BrowserWindow({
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
  ctx.lyricsSettingsWindow.setAlwaysOnTop(true, LYRICS_TOP_LEVEL);
  ctx.lyricsSettingsWindow.on('closed', () => { ctx.lyricsSettingsWindow = null; });
  // 팝업 밖(다른 창·다른 프로그램·플로팅 창)을 누르면 닫는다(사용자 요청) — 포커스를 잃는 것이 곧 '밖을 눌렀다'
  const popup = ctx.lyricsSettingsWindow;
  popup.on('blur', () => {
    if (popup.isDestroyed() || !popup.isVisible()) return;
    lyricsSettingsClosedByBlurAt = Date.now();
    popup.close();
  });
  ctx.lyricsSettingsWindow.webContents.on('did-finish-load', () => { sendLyricsSettingsToMain(); sendThemeToLyricsWindows(); });
  ctx.lyricsSettingsWindow.once('ready-to-show', () => { ctx.lyricsSettingsWindow.show(); ctx.lyricsSettingsWindow.focus(); });
  ctx.lyricsSettingsWindow.loadURL(`http://localhost:${ctx.port}/lyrics-settings.html`);
}

let lyricsSettingsClosedByBlurAt = 0;

function toggleLyricsWindow() {
  if (!ctx.lyricsWindow || ctx.lyricsWindow.isDestroyed() || !ctx.lyricsWindow.isVisible()) showLyricsWindow();
  else ctx.lyricsWindow.hide();
}

function sendLyricsFlash(text) {
  if (!ctx.lyricsWindow || ctx.lyricsWindow.isDestroyed() || ctx.lyricsWindow.webContents.isLoading()) return;
  ctx.lyricsWindow.webContents.send('lyrics:flash', text);
}

function sendLyricsScroll(delta) {
  if (!ctx.lyricsWindow || ctx.lyricsWindow.isDestroyed() || ctx.lyricsWindow.webContents.isLoading()) return;
  ctx.lyricsWindow.webContents.send('lyrics:scroll', delta);
}

function setLyricsDragging(flag) {
  if (lyricsDragging === flag) return; // 'move'는 초당 수십 번 오므로 상태가 바뀔 때만 알린다
  lyricsDragging = flag;
  if (ctx.lyricsWindow && !ctx.lyricsWindow.isDestroyed() && !ctx.lyricsWindow.webContents.isLoading()) {
    ctx.lyricsWindow.webContents.send('lyrics:dragging', flag);
  }
}

function showLyricsWindow() {
  if (!ctx.lyricsWindow || ctx.lyricsWindow.isDestroyed()) {
    const bounds = loadLyricsBounds();
    ctx.lyricsWindow = new BrowserWindow({
      ...bounds,
      title: 'Lyrics',
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      skipTaskbar: true,
      alwaysOnTop: L.settings.alwaysOnTop,
      show: false,
      // 가려져 있어도 가사 줄 이동과 미러 영상 동기화가 멈추지 않도록
      webPreferences: { preload: path.join(SRC_DIR, 'preload.js'), backgroundThrottling: false },
    });
    ctx.lyricsWindow.setAlwaysOnTop(L.settings.alwaysOnTop, LYRICS_TOP_LEVEL);
    // 가사 창은 소리를 낼 일이 없다 — 미러 영상(coverMode 'video')은 유튜브 API의 mute()에만 기대고 볼륨 가드도 없으므로
    // 창 단위로 막아 둔다(유튜브가 곡 전환 때 음소거를 풀어도 스피커로 나가지 않게)
    ctx.lyricsWindow.webContents.setAudioMuted(true);
    ctx.lyricsWindow.on('move', () => {
      setLyricsDragging(true);
      clearTimeout(lyricsDragTimer);
      lyricsDragTimer = setTimeout(() => setLyricsDragging(false), 260); // 움직임이 멎으면 테두리도 사라진다
    });
    ctx.lyricsWindow.on('moved', () => {
      clearTimeout(lyricsDragTimer);
      lyricsDragTimer = setTimeout(() => setLyricsDragging(false), 120);
      saveLyricsBounds();
    });
    ctx.lyricsWindow.on('closed', () => { ctx.lyricsWindow = null; });
    // 숨겨도(Alt+3) 백그라운드 절전을 꺼 둬 미러 영상이 계속 디코딩·합성된다 — 창에 알려 멈추게 한다
    const win = ctx.lyricsWindow;
    const sendVisible = (flag) => { if (!win.isDestroyed()) win.webContents.send('lyrics:visible', flag); };
    win.on('show', () => sendVisible(true));
    win.on('hide', () => sendVisible(false));
    ctx.lyricsWindow.webContents.on('did-finish-load', () => {
      // 새로 뜬 페이지는 아무것도 받지 않은 상태 — 바뀔 때만 보내기 기록을 지운다
      if (ctx.lyricsWindow && !ctx.lyricsWindow.isDestroyed()) ctx.lyricsWindow.__sent = null;
      sendLyricsToWindow();
    });
    // '영상 작게 표시'의 미러 임베드도 메인 창과 똑같이 유튜브 자체 UI를 지운다(+ 작은 칸이라 240p로)
    ctx.lyricsWindow.webContents.on('did-frame-finish-load', (_event, isMainFrame, frameProcessId, frameRoutingId) => {
      if (isMainFrame) return;
      try {
        const frame = webFrameMain.fromId(frameProcessId, frameRoutingId);
        hideEmbedChrome(frame);
        capEmbedQuality(frame, 'small');
        applyMirrorFit(frame);
      } catch {}
    });
    ctx.lyricsWindow.loadURL(`http://localhost:${ctx.port}/lyrics.html`);
  }
  applyLyricsClickThrough();
  ctx.lyricsWindow.showInactive();
  keepLyricsOnTop(); // 작업 표시줄 등 다른 topmost 창에 밀려 있었다면 다시 위로
  sendLyricsToWindow();
}

// 종료 직전: 묶어 둔 위치 쓰기가 남았으면 바로 쓴다
function flushLyricsBounds() {
  if (lyricsBoundsWriteTimer) writeLyricsBounds();
}

function registerIpc() {
  ipcMain.handle('lyrics:data:get', () => shownLyricsData());
  // 플로팅 창의 설정 버튼 → 플로팅 창 옆에 별도 설정 팝업 (메인 창의 디자인 설정 섹션과 같은 값을 공유)
  ipcMain.on('lyrics:settings:open', showLyricsSettingsWindow);
  ipcMain.on('lyrics:settings:close', () => {
    if (ctx.lyricsSettingsWindow && !ctx.lyricsSettingsWindow.isDestroyed()) ctx.lyricsSettingsWindow.close();
  });
  ipcMain.on('app:theme', (_event, theme) => {
    if (!theme || typeof theme !== 'object') return;
    appTheme = { accent: String(theme.accent || '#1db954'), base: String(theme.base || '#000'), panel: String(theme.panel || '#18191f') };
    if (ctx.lyricsWindow && !ctx.lyricsWindow.isDestroyed()) ctx.lyricsWindow.__themeSent = true;
    sendThemeToLyricsWindows();
  });
  ipcMain.handle('lyrics:theme:get', () => appTheme); // 창이 뜬 뒤 스스로 가져간다 (did-finish-load 시점엔 아직 isLoading일 수 있다)
  // 플로팅 창의 재생 컨트롤 → 메인 창. seek는 0~1 비율, volume은 0~100 값을 함께 넘긴다.
  ipcMain.on('lyrics:control', (_event, action, value) => {
    if (!ctx.mainWindow || ctx.mainWindow.isDestroyed()) return;
    if (['previous', 'toggle-play', 'next', 'seek', 'seek-by', 'volume', 'volume-save', 'volume-step', 'mute-toggle'].includes(action)) {
      ctx.mainWindow.webContents.send('lyrics:control', action, Number(value));
    }
  });
  // 단축키 볼륨 조절 표시. 0은 음소거로 — "볼륨 0"보다 상태가 분명하다
  ipcMain.on('lyrics:volume-flash', (_event, value) => {
    const v = Math.round(Number(value) || 0);
    sendLyricsFlash(!(Number(value) > 0) ? '🔇 음소거' : `🔊 볼륨 ${v}${Number(value) >= 100 ? ' (최대)' : ''}`);
  });
  ipcMain.on('lyrics:toggle', toggleLyricsWindow);
  ipcMain.on('lyrics:hide', () => {
    if (ctx.lyricsWindow && !ctx.lyricsWindow.isDestroyed()) ctx.lyricsWindow.hide();
  });
}

module.exports = {
  LYRICS_TOP_LEVEL, shownLyricsData, sendLyricsToWindow, sendLyricsSettingsToMain, saveLyricsBounds, flushLyricsBounds,
  pulseLyricsOutline, keepLyricsOnTop, applyLyricsClickThrough, toggleLyricsWindow, sendLyricsFlash, sendLyricsScroll,
  setLyricsDragging, showLyricsWindow, registerIpc,
};
