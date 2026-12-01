// ── 패널 접기 / 폭 조절: 사이드바·대기열 폭을 핸들 드래그로 바꾸고, 핸들 버튼으로 접는다 ──
// 상태는 settings.json의 layout에 저장(core/layout.js). 드래그 중에는 body.resizing으로 플레이어(iframe/webview)의
// 포인터 이벤트를 막아 마우스가 영상 위를 지나도 드래그가 끊기지 않게 한다 (+ pointer capture).
import { playlists } from '../core/playlists.js';
import { layout, autoRail, autoRailOff, RAIL_WIDTH, RAIL_ENTER, clampPanelWidth, applyLayout, syncAddForm } from '../core/layout.js';
import { toggleNowPlaying } from './router.js';
import { saveSettings } from '../core/settings.js';

const sidebarEl = document.getElementById('sidebar');
const queuePanelEl = document.getElementById('queue-panel');

// direction: 핸들을 오른쪽으로 끌 때 패널 폭이 커지면 1(왼쪽 패널), 작아지면 -1(오른쪽 패널)
function setupResizer(handleId, key, panelEl, collapsedKey, widthKey, railKey, direction) {
  const handle = document.getElementById(handleId);
  const btn = handle.querySelector('.resizer-btn');
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    layout[collapsedKey] = !layout[collapsedKey];
    applyLayout();
    saveSettings();
  });
  let dragging = false;
  let startX = 0;
  let startWidth = 0;
  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || btn.contains(e.target) || layout[collapsedKey]) return;
    if (autoRail[key]) { autoRail[key] = false; autoRailOff[key] = window.innerWidth; } // 직접 조절이 우선
    dragging = true;
    startX = e.clientX;
    startWidth = panelEl.getBoundingClientRect().width;
    handle.setPointerCapture(e.pointerId);
    handle.classList.add('active');
    document.body.classList.add('resizing');
    e.preventDefault();
  });
  handle.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const raw = startWidth + (e.clientX - startX) * direction;
    // 충분히 좁히면 레일(썸네일만), 다시 넓히면 평소 상태 — 접기 버튼과 달리 폭은 그대로 따라간다
    layout[railKey] = raw < RAIL_ENTER;
    document.body.classList.toggle(railKey === 'sidebarRail' ? 'sidebar-rail' : 'queue-rail', layout[railKey]);
    if (!layout[railKey]) layout[widthKey] = clampPanelWidth(key, raw);
    panelEl.style.width = (layout[railKey] ? RAIL_WIDTH : layout[widthKey]) + 'px';
  });
  const endDrag = (e) => {
    if (!dragging) return;
    dragging = false;
    handle.classList.remove('active');
    document.body.classList.remove('resizing');
    try { handle.releasePointerCapture(e.pointerId); } catch {}
    saveSettings();
  };
  handle.addEventListener('pointerup', endDrag);
  handle.addEventListener('pointercancel', endDrag);
}

export function initPanels() {
  // 창 크기가 바뀌면 다시 배치(패널 최대 폭이 창 폭에 비례하고, 좁으면 자동 레일)
  let layoutResizeRaf = 0;
  window.addEventListener('resize', () => {
    if (layoutResizeRaf || document.body.classList.contains('resizing')) return;
    layoutResizeRaf = requestAnimationFrame(() => { layoutResizeRaf = 0; applyLayout(); });
  });

  const addToggleBtn = document.getElementById('add-toggle-btn');
  addToggleBtn.addEventListener('click', () => {
    layout.addFormOpen = !(layout.addFormOpen || playlists.length === 0);
    syncAddForm();
    saveSettings();
    if (!document.body.classList.contains('add-hidden')) document.getElementById('name-input').focus();
  });

  setupResizer('resize-left', 'sidebar', sidebarEl, 'sidebarCollapsed', 'sidebarWidth', 'sidebarRail', 1);
  setupResizer('resize-right', 'queue', queuePanelEl, 'queueCollapsed', 'queueWidth', 'queueRail', -1);

  // 하단 바: 대기열 패널 열기/닫기, 지금 재생(영상) 화면
  document.getElementById('queue-btn').addEventListener('click', () => {
    layout.queueCollapsed = !layout.queueCollapsed;
    applyLayout();
    saveSettings();
  });
  document.getElementById('video-btn').addEventListener('click', toggleNowPlaying);
  document.getElementById('np').addEventListener('click', toggleNowPlaying);
}
