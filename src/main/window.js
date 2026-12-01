// 메인 창: 만들기(임베드 프레임마다 가드·UI 숨김, 웹뷰 프리로드), 전체화면·커서 IPC
const { app, BrowserWindow, ipcMain, screen, webFrameMain } = require('electron');
const path = require('path');
const { ROOT, SRC_DIR } = require('../paths');
const ctx = require('./context');
const { installAudioGuard, webviewPreload } = require('./audio/guard');
const { capEmbedQuality, getMainEmbedQuality, hideEmbedChrome } = require('./embed');
const { loadAnalysisFrame } = require('./lyrics/capture');

function createWindow(port) {
  const win = ctx.mainWindow = new BrowserWindow({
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
    if (getMainEmbedQuality()) capEmbedQuality(frame, getMainEmbedQuality());
    try { hideEmbedChrome(frame); } catch {}
  });
  // F11(기본 메뉴의 전체화면 토글) 등 앱 버튼을 거치지 않은 경로로 전체화면이 바뀌어도
  // 렌더러의 몰입 모드(사이드바 숨김·해제 버튼)가 따라오도록 상태를 알린다
  win.on('enter-full-screen', () => win.webContents.send('window:fullscreen', true));
  win.on('leave-full-screen', () => win.webContents.send('window:fullscreen', false));
  // 폴백 웹뷰(워치페이지)에 오디오 가드 프리로드를 붙인다. 가드는 HTMLMediaElement.prototype을 가로채야 하므로
  // 페이지와 같은 월드가 필요하다(contextIsolation 끔, nodeIntegration은 끈 채).
  win.webContents.on('will-attach-webview', (_event, webPreferences) => {
    let preload;
    try { preload = webviewPreload(); } catch { return; } // 못 쓰면 가드 없이 붙는다(볼륨은 주입 인터벌이 맞춘다)
    webPreferences.preload = preload;
    webPreferences.contextIsolation = false;
    webPreferences.nodeIntegration = false;
  });
  win.loadURL(`http://127.0.0.1:${port}/`);
  win.on('closed', () => {
    if (ctx.lyricsWindow && !ctx.lyricsWindow.isDestroyed()) ctx.lyricsWindow.close();
    if (ctx.lyricsSettingsWindow && !ctx.lyricsSettingsWindow.isDestroyed()) ctx.lyricsSettingsWindow.close();
    loadAnalysisFrame(null); // 숨은 창이 남으면 window-all-closed가 오지 않아 앱이 끝나지 않는다
    ctx.mainWindow = null;
  });
}

function registerIpc() {
  ipcMain.handle('app:version', () => app.getVersion());
  ipcMain.on('window:set-fullscreen', (event, flag) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win) win.setFullScreen(!!flag);
  });
  // 몰입 모드 해제 버튼 페이드용: 커서가 iframe/webview 위에 있어도 움직임을 알 수 있게 좌표 제공
  ipcMain.handle('window:cursor', () => screen.getCursorScreenPoint());
}

module.exports = { createWindow, registerIpc };
