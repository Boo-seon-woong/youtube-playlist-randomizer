// 메인 프로세스 시작점 — 명령줄 스위치, 앱 수명 주기, whenReady에서 각 모듈 연결만 한다.
// 기능은 모듈별로: server(정적 서버) · store(JSON 파일) · window(메인 창) · embed(임베드 UI·화질) · fallback(직접 재생 웹뷰)
// · audio/guard(볼륨 상한·소리 받기) · audio/recovery(가짜 출력 복구) · youtube/*(InnerTube·재생목록·계정·검색) · lyrics/*(가사)
const { app, BrowserWindow, session, globalShortcut } = require('electron');
const ctx = require('./context');
const audioRecovery = require('./audio/recovery');
const audioGuard = require('./audio/guard');
const { startServer } = require('./server');
const store = require('./store');
const mainWindow = require('./window');
const embed = require('./embed');
const fallback = require('./fallback');
const video = require('./youtube/video');
const playlist = require('./youtube/playlist');
const account = require('./youtube/account');
const search = require('./youtube/search');
const lyrics = require('./lyrics');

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

// 크로미움 오디오 스트림 기록 — 오디오 출력 자동 복구의 감지원 (audio/recovery.js)
audioRecovery.enableChromiumAudioLog();

app.whenReady().then(async () => {
  const port = await startServer();
  ctx.port = port;
  lyrics.init(store.loadPlaylists());
  audioGuard.loadInitialAudioState();
  fallback.installAdBlocking();
  account.installLoginHeaderHook();

  store.registerIpc();
  video.registerIpc();
  playlist.registerIpc();
  account.registerIpc();
  search.registerIpc();
  lyrics.registerIpc();
  mainWindow.registerIpc();
  embed.registerIpc();
  audioGuard.registerIpc();
  audioRecovery.registerIpc();
  fallback.registerIpc();

  mainWindow.createWindow(port);
  setInterval(audioRecovery.checkAudioLog, 2000);

  lyrics.registerShortcuts();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) mainWindow.createWindow(port);
  });
});

app.on('will-quit', () => globalShortcut.unregisterAll());

// 종료 전에 쿠키를 디스크로 강제 플러시 — 크로미움의 지연 저장 때문에 로그인 직후
// 앱을 닫으면 세션 쿠키가 유실돼 다음 실행에서 로그아웃되는 문제 방지
app.on('before-quit', () => {
  session.defaultSession.cookies.flushStore().catch(() => {});
  lyrics.flush();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
