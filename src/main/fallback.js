// 직접 재생(폴백 웹뷰): 네트워크 단계 광고 제거 연결 · 곡 열기 준비 · 신뢰 클릭 · f 키 / 메인 창 추적 도메인 차단
const { app, session, ipcMain, webContents } = require('electron');
const { attachAdNetPrune, resetGuestVisitor } = require('../lib/ad-netprune');
const ctx = require('./context');

// 추적 도메인만 막는다. **광고 송출 도메인(doubleclick·googlesyndication 등)은 더 이상 막지 않는다** —
// 요청 실패는 유튜브의 광고 차단 감지에 그대로 걸려 재생 자체가 막히기 때문이다. 광고는 대신 플레이어 응답에서
// 광고 데이터를 걷어내 없앤다 — 직접 재생은 ad-netprune.js(네트워크 단계), 임베드는 AD_PRUNE_SNIPPET.
const AD_URL_PATTERNS = [
  '*://*.google-analytics.com/*',
  '*://*.googletagmanager.com/*',
  '*://*.moatads.com/*',
];

let adBlockEnabled = true; // 유튜브가 광고 차단을 감지하면 false로 내려간다 (adblock:disable)

// 직접 재생 웹뷰마다 네트워크 단계 광고 제거(ad-netprune.js)를 한 번만 건다. 실패해도(다른 디버거가 붙어 있는 등)
// 재생은 그대로 된다 — 광고가 남을 뿐이고, 그 소리는 호스트 오디오 게이트가 막는다.
const adNetPruneReady = new Map(); // webContents id → 준비 프라미스
function adNetPruneFor(wc) {
  if (!adNetPruneReady.has(wc.id)) adNetPruneReady.set(wc.id, attachAdNetPrune(wc).then(() => true, () => false));
  return adNetPruneReady.get(wc.id);
}

function installAdBlocking() {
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
        && ((!!ctx.mainWindow && !ctx.mainWindow.isDestroyed() && details.webContentsId === ctx.mainWindow.webContents.id)
          // 미리 듣기 창(예전엔 메인 창 안 iframe이라 같이 막혔다)
          || (!!ctx.analysisWindow && !ctx.analysisWindow.isDestroyed() && details.webContentsId === ctx.analysisWindow.webContents.id)),
    })
  );
}

function registerIpc() {
  // 유튜브가 광고 차단을 감지하면(워치페이지의 차단 화면) 이 세션에서는 차단을 통째로 끈다 —
  // 감지를 피해 다니는 대신 차단을 그만두는 쪽이 재생을 되살리는 확실한 길이다.
  ipcMain.on('adblock:disable', () => { adBlockEnabled = false; });

  // 직접 재생(webview)에서 누른 f 키를 가로채 앱 전체화면 토글로 전달
  // (preventDefault로 유튜브 자체 전체화면 단축키와의 충돌을 차단)
  app.on('web-contents-created', (_event, wc) => {
    if (wc.getType() !== 'webview') return;
    ctx.webviewWC = wc;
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
    // 게스트 세션만: 곡마다 새 방문자 → 서버가 프리롤을 배정하지 않아 SABR 4초 대기(유형 5 문맥)가 없다(실측 7.2초 → 3~4초).
    // 계정 세션(기본 세션, 로그인 필요한 곡)은 절대 지우지 않는다.
    if (wc.session !== session.defaultSession) { try { await resetGuestVisitor(wc.session); } catch {} }
    return ok;
  });

  // 광고 스킵 버튼을 신뢰된 네이티브 마우스 입력으로 클릭 —
  // 페이지 안에서 부르는 click()은 유튜브가 신뢰되지 않은 이벤트로 무시할 수 있다
  ipcMain.on('fallback:click', (_event, pt) => {
    if (!ctx.webviewWC || ctx.webviewWC.isDestroyed()) return;
    const x = Math.round(Number(pt && pt.x));
    const y = Math.round(Number(pt && pt.y));
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    ctx.webviewWC.sendInputEvent({ type: 'mouseMove', x, y });
    ctx.webviewWC.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
    ctx.webviewWC.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
  });
}

module.exports = { installAdBlocking, registerIpc };
