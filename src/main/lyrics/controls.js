// 사용자 조작: 전역 단축키(Alt+…) · 플로팅 창 끌어 옮기기/크기 조절
const { globalShortcut, ipcMain, screen } = require('electron');
const ctx = require('../context');
const L = require('./state');
const { LYRICS_MIN_W, LYRICS_MAX_W, LYRICS_MIN_H, LYRICS_MAX_H } = require('./settings');
const { toggleLyricsWindow, keepLyricsOnTop, sendLyricsScroll, setLyricsDragging, saveLyricsBounds } = require('./window');
const { updateLyricsSettings } = require('./manager');
const { LYRICS_OFFSET_STEP, adjustLyricsOffset } = require('./offsets');

// 전역 단축키(Alt+1~5): 창 전환 없이 볼륨·가사 창을 조작한다.
// globalShortcut은 OS 핫키(RegisterHotKey)라 우리 창을 활성화하지 않으며, showInactive/hide와
// setIgnoreMouseEvents 모두 포커스를 옮기지 않는다. 다른 앱이 이미 쓰는 조합이면 등록에 실패한다.
// Alt+4(잠금 토글)는 조작 주체까지 함께 옮긴다. 전체화면 게임은 마우스 커서를 잡고 있어서,
// 잠금만 풀어도 포커스가 게임에 있는 한 커서가 보이지 않아 가사 창을 누를 수 없기 때문이다.
//  - 잠금 해제 → 가사 창을 focus (게임이 커서를 놓아준다)
//  - 다시 잠금 → blur 해서 원래 쓰던 창(게임)으로 돌려준다
// Alt+3(창 표시/숨김)은 요청대로 포커스를 건드리지 않는다(showInactive).
function toggleLyricsClickThrough() {
  const next = !L.settings.clickThrough;
  updateLyricsSettings({ clickThrough: next });
  if (!ctx.lyricsWindow || ctx.lyricsWindow.isDestroyed()) return;
  if (next) {
    ctx.lyricsWindow.blur(); // 게임으로 조작 주체를 돌려준다
    return;
  }
  if (!ctx.lyricsWindow.isVisible()) ctx.lyricsWindow.show();
  ctx.lyricsWindow.focus();
}

// 볼륨은 렌더러가 소유하므로(임베드/직접 재생 양쪽에 적용) 단계 변경을 요청하고,
// 새 값이 상태로 돌아오면 가사 창에 띄운다 — 게임 중에는 앱의 볼륨 슬라이더가 보이지 않기 때문.

function toggleMuteHotkey() {
  if (!ctx.mainWindow || ctx.mainWindow.isDestroyed()) return;
  L.pendingVolumeFlash = true; // 새 볼륨(0 또는 복원값)을 가사 창에 잠깐 띄운다
  ctx.mainWindow.webContents.send('lyrics:control', 'mute-toggle');
}

// Alt+1/2를 꾹 누르면 자동 반복 콜백마다 호출된다 — 반복 중에는 걸음을 키워 볼륨이 빠르게 슬라이드되게 한다
// (첫 입력 ±1, 반복 ±4, 1.5초 이상 누르면 ±8). 발동 시점은 그대로: 첫 콜백부터 즉시 반응.
let volStepLast = 0;
let volStepHoldStart = 0;

function stepMasterVolume(delta) {
  if (!ctx.mainWindow || ctx.mainWindow.isDestroyed()) return;
  const now = Date.now();
  const repeating = now - volStepLast < 250;
  if (!repeating) volStepHoldStart = now;
  volStepLast = now;
  const step = !repeating ? 1 : now - volStepHoldStart > 1500 ? 8 : 4;
  L.pendingVolumeFlash = true;
  ctx.mainWindow.webContents.send('lyrics:control', 'volume-step', delta * step);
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
  if (!ctx.mainWindow || ctx.mainWindow.isDestroyed()) return;
  ctx.mainWindow.webContents.send('lyrics:control', action, value);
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
  if (!ctx.lyricsWindow || ctx.lyricsWindow.isDestroyed()) return;
  const cursor = screen.getCursorScreenPoint();
  const bounds = ctx.lyricsWindow.getBounds();
  lyricsDragOffset = { x: cursor.x - bounds.x, y: cursor.y - bounds.y };
  clearInterval(lyricsDragTimer2);
  setLyricsDragging(true);
  lyricsDragTimer2 = setInterval(() => {
    if (!ctx.lyricsWindow || ctx.lyricsWindow.isDestroyed() || !lyricsDragOffset) return endLyricsDrag();
    const c = screen.getCursorScreenPoint();
    // setPosition만 쓰면 Windows의 DPI 배율(125% 등)에서 프레임 없는 투명 창의 크기가 조금씩 커진다(실측 신고)
    // → 매번 폭·높이를 설정값으로 못박아 크기를 고정한다
    ctx.lyricsWindow.setBounds({
      x: Math.round(c.x - lyricsDragOffset.x),
      y: Math.round(c.y - lyricsDragOffset.y),
      width: L.settings.width,
      height: L.settings.height,
    });
  }, 16);
}

function endLyricsDrag() {
  clearInterval(lyricsDragTimer2);
  lyricsDragTimer2 = null;
  lyricsDragOffset = null;
  setLyricsDragging(false);
  if (ctx.lyricsWindow && !ctx.lyricsWindow.isDestroyed()) {
    const b = ctx.lyricsWindow.getBounds();
    ctx.lyricsWindow.setBounds({ ...b, width: L.settings.width, height: L.settings.height });
  }
  saveLyricsBounds();
}

// 창 크기 조절: 렌더러가 테두리 손잡이에서 pointerdown/up을 알리면(lyrics:resize 'n'·'se' 등 / '') 커서를 따라 크기를 바꾼다.
// 크기 범위는 디자인 설정의 크기 슬라이더와 같고, 끝나면 설정(width·height)에 저장해 슬라이더도 따라온다.
let lyricsResizeTimer = null;

function beginLyricsResize(edge) {
  if (!ctx.lyricsWindow || ctx.lyricsWindow.isDestroyed() || !/^(?:n|s|e|w|ne|nw|se|sw)$/.test(edge)) return;
  const start = screen.getCursorScreenPoint();
  const b0 = ctx.lyricsWindow.getBounds();
  clearInterval(lyricsResizeTimer);
  setLyricsDragging(true);
  const clamp = (v, min, max) => Math.min(max, Math.max(min, Math.round(v)));
  lyricsResizeTimer = setInterval(() => {
    if (!ctx.lyricsWindow || ctx.lyricsWindow.isDestroyed()) return endLyricsResize();
    const c = screen.getCursorScreenPoint();
    const dx = c.x - start.x;
    const dy = c.y - start.y;
    const b = { ...b0 };
    if (edge.includes('e')) b.width = clamp(b0.width + dx, LYRICS_MIN_W, LYRICS_MAX_W);
    if (edge.includes('w')) { b.width = clamp(b0.width - dx, LYRICS_MIN_W, LYRICS_MAX_W); b.x = b0.x + b0.width - b.width; }
    if (edge.includes('s')) b.height = clamp(b0.height + dy, LYRICS_MIN_H, LYRICS_MAX_H);
    if (edge.includes('n')) { b.height = clamp(b0.height - dy, LYRICS_MIN_H, LYRICS_MAX_H); b.y = b0.y + b0.height - b.height; }
    ctx.lyricsWindow.setBounds(b);
  }, 16);
}

function endLyricsResize() {
  if (!lyricsResizeTimer) return;
  clearInterval(lyricsResizeTimer);
  lyricsResizeTimer = null;
  setLyricsDragging(false);
  if (ctx.lyricsWindow && !ctx.lyricsWindow.isDestroyed()) {
    const b = ctx.lyricsWindow.getBounds();
    updateLyricsSettings({ width: b.width, height: b.height }); // 저장 + 슬라이더 갱신(창 크기도 이 값으로 못박는다)
  }
}

function registerIpc() {
  ipcMain.handle('lyrics:shortcuts', () => lyricsShortcutStatus);
  ipcMain.on('lyrics:drag', (_event, flag) => { if (flag) beginLyricsDrag(); else endLyricsDrag(); });
  ipcMain.on('lyrics:resize', (_event, edge) => { if (edge) beginLyricsResize(String(edge)); else endLyricsResize(); });
}

module.exports = { registerLyricsShortcuts, registerIpc };
