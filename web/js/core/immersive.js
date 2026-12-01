// ── 몰입 모드: 앱이 직접 관리하는 전체화면 (창 전체화면 + 사이드바 숨김) ──
// 유튜브 자체(요소) 전체화면은 소유자가 iframe/webview라 임베드↔폴백 전환 때 풀리기 쉽다.
// 그래서 임베드는 fs=0으로 버튼을 없애고 폴백은 CSS로 버튼을 숨겨, 전체화면 진입을
// 컨트롤 바의 앱 자체 버튼(몰입 모드)으로 일원화한다. 그 외 경로(워치페이지 단축키 등)로
// 요소 전체화면이 되더라도 아래 fullscreenchange 훅이 즉시 몰입 모드로 흡수한다.
import { emit } from './events.js';
import { applyLayout } from './layout.js';
import { pokeLyricsKind } from './lyrics-view.js';

const fsExitBtn = document.getElementById('fs-exit-btn');

function enterImmersive() {
  emit('show-player'); // 전체화면은 영상을 보려는 것 — 곡 구성 오버레이는 닫는다
  document.body.classList.add('immersive');
  applyLayout(); // 영상 최소화 중이면 전체화면 동안만 펼친다(최소화 설정은 그대로 — 나오면 다시 접힌다)
  window.winctl.setFullScreen(true);
  startCursorWatch();
}

export function exitImmersive() {
  document.body.classList.remove('immersive');
  applyLayout();
  window.winctl.setFullScreen(false);
  stopCursorWatch();
}

export function toggleImmersive() {
  if (document.body.classList.contains('immersive')) exitImmersive();
  else enterImmersive();
}

// 전체화면 해제(✕) 버튼은 크롬의 F11 전체화면처럼 **화면 맨 위에 커서를 붙였을 때만** 내려온다.
// 마우스가 iframe/webview 위에 있으면 DOM mousemove가 오지 않으므로, 커서 화면 좌표를 IPC로
// 폴링해서(창 상단 기준 y = pt.y - window.screenY) 위치를 판단한다.
const FS_REVEAL_EDGE = 6; // 이 띠에 커서가 닿으면 내려온다 (화면 맨 위에 붙이는 동작)
const FS_REVEAL_KEEP = 96; // 내려온 뒤에는 여기보다 아래로 내려가야 사라진다 — 버튼까지 갈 여유
let cursorWatchTimer = null;
let fsRevealTimer = null;

function setFsReveal(on) {
  clearTimeout(fsRevealTimer);
  fsExitBtn.classList.toggle('reveal', on);
}

function updateFsReveal(y) {
  if (!document.body.classList.contains('immersive')) return;
  if (y <= FS_REVEAL_EDGE) setFsReveal(true);
  else if (fsExitBtn.classList.contains('reveal') && y > FS_REVEAL_KEEP) setFsReveal(false);
}

let lastWatchedCursor = null;

function startCursorWatch() {
  // 진입 직후엔 잠깐 보여 준다 — 해제 방법을 모른 채 갇히지 않도록 (2.5초 뒤 자동으로 올라감)
  fsExitBtn.classList.add('reveal');
  clearTimeout(fsRevealTimer);
  fsRevealTimer = setTimeout(() => fsExitBtn.classList.remove('reveal'), 2500);
  clearInterval(cursorWatchTimer);
  cursorWatchTimer = setInterval(async () => {
    let pt = null;
    try { pt = await window.winctl.cursor(); } catch {}
    if (pt) {
      updateFsReveal(pt.y - window.screenY);
      // 영상(iframe/webview) 위에서는 DOM mousemove가 오지 않으므로 가사 정보 표시도 폴링한 커서로 깨운다(창 기준 좌표로 바꿔 넘긴다)
      if (lastWatchedCursor && (pt.x !== lastWatchedCursor.x || pt.y !== lastWatchedCursor.y)) pokeLyricsKind({ clientX: pt.x - window.screenX, clientY: pt.y - window.screenY });
      lastWatchedCursor = pt;
    }
  }, 150);
}

function stopCursorWatch() {
  clearInterval(cursorWatchTimer);
  clearTimeout(fsRevealTimer);
  fsExitBtn.classList.remove('reveal');
}

// 요소 전체화면(iframe/webview 소유)을 해제하고 몰입 모드(창 전체화면)로 흡수한다.
// exitFullscreen 완료 후에 창 전체화면을 걸어야 한다 — 동시에 던지면 해제 완료 시점에
// 창 전체화면까지 되돌아가 간헐적으로 전체화면이 풀린다.
export function absorbElementFullscreen() {
  if (!document.fullscreenElement) return;
  const keep = () => {
    if (!document.body.classList.contains('immersive')) enterImmersive();
    else window.winctl.setFullScreen(true); // 이미 몰입 중이면 창 전체화면만 재보장
  };
  document.exitFullscreen().then(keep, keep);
}

export function initImmersive() {
  // 앱 화면(iframe 밖) 위에서는 폴링을 기다리지 않고 즉시 반응한다
  document.addEventListener('mousemove', (e) => updateFsReveal(e.clientY));

  // 어떤 경로로든 요소 전체화면이 시작되면 즉시 몰입 모드로 전환
  document.addEventListener('fullscreenchange', () => {
    if (document.fullscreenElement) absorbElementFullscreen();
  });

  fsExitBtn.addEventListener('click', exitImmersive);
  // F11(기본 메뉴의 전체화면 토글)처럼 앱 버튼을 거치지 않은 전체화면 변화도 몰입 모드에 반영
  window.winctl.onFullScreen((flag) => {
    if (flag === document.body.classList.contains('immersive')) return;
    if (flag) enterImmersive();
    else exitImmersive();
  });
  document.getElementById('fs-btn').addEventListener('click', toggleImmersive);
  // 직접 재생(webview) 화면에서 누른 f — main이 before-input-event로 가로채 전달
  window.winctl.onFsKey(() => toggleImmersive());
}
