// ── 화면 배치 상태: 사이드바·대기열 폭/접힘/레일, 영상 최소화, 추가 입력란 열림 ──
// 상태는 settings.json의 layout에 저장. 드래그 핸들·버튼 조작은 views/panels.js.
import { playlists } from './playlists.js';
import { CHEVRON_LEFT_SVG, CHEVRON_RIGHT_SVG } from '../ui/icons.js';
import { saveSettings } from './settings.js';

const PANEL_LIMITS = { sidebar: { min: 200, max: 520 }, queue: { min: 220, max: 560 } };
// 레일(반 최소화): 버튼이 아니라 드래그로 충분히 좁혔을 때만 들어가는 상태. 썸네일 타일만 남는다.
export const RAIL_WIDTH = 76; // 타일 52 + 좌우 여백 12
export const RAIL_ENTER = 150; // 드래그 폭이 이보다 좁아지면 레일, 다시 넓히면 원래 폭으로 복귀
const DEFAULT_LAYOUT = {
  sidebarWidth: 300, queueWidth: 320, sidebarCollapsed: false, queueCollapsed: false,
  sidebarRail: false, queueRail: false, centerMin: false, addFormOpen: false,
};
// 창 크기에 맞춘 자동 배치: 중앙(영상) 폭이 이보다 좁아지면 대기열 → 사이드바 순으로 레일(썸네일만)로 줄인다.
// 저장하지 않는 일시 상태라 창을 다시 넓히면 사용자가 정한 폭으로 돌아온다.
const CENTER_TARGET = 480;
const PANEL_GAPS = 32; // 패널 사이 리사이저·바깥 여백 합
export const autoRail = { sidebar: false, queue: false };
export const autoRailOff = { sidebar: 0, queue: 0 }; // 자동 레일인 패널을 사용자가 직접 끌어 넓히면 그 창 폭 이하에서는 자동으로 줄이지 않는다
export let layout = { ...DEFAULT_LAYOUT };

const sidebarEl = document.getElementById('sidebar');
const queuePanelEl = document.getElementById('queue-panel');
const minimizeBtn = document.getElementById('minimize-btn');
// 중앙(플레이어 영역)에 그려지는 오버레이 — 열려 있는 동안은 영상 최소화 중에도 중앙을 펼친다
const searchPanel = document.getElementById('search-panel');
const browsePanel = document.getElementById('browse-panel');

// 시작 시 저장값 복원
export function restoreLayout(saved) { layout = { ...DEFAULT_LAYOUT, ...saved }; }

export function clampPanelWidth(key, w) {
  const lim = PANEL_LIMITS[key];
  const max = Math.min(lim.max, Math.floor(window.innerWidth * 0.45)); // 좁은 창에서 플레이어가 짓눌리지 않게
  return Math.round(Math.min(max, Math.max(lim.min, Number(w) || lim.min)));
}

// 영상 최소화(layout.centerMin)는 사용자가 최소화 버튼으로만 켜고 끈다. 곡 구성·검색 오버레이와 전체화면은 플레이어 영역에
// 그려지므로 그동안만 중앙을 펼친다 — 오버레이는 불투명하게 영상을 덮고, 닫히거나 재생을 시작하면(곡 구성이 닫힘) 다시 접힌다.
export function centerCollapsed() {
  return !!layout.centerMin && searchPanel.hidden && browsePanel.hidden && !document.body.classList.contains('immersive');
}

function computeAutoRail() {
  autoRail.sidebar = false;
  autoRail.queue = false;
  if (centerCollapsed()) return; // 영상을 일부러 접은 상태 — 목록이 남은 폭을 쓴다
  const width = (key, rail, collapsed) => (collapsed ? 0 : rail ? RAIL_WIDTH : clampPanelWidth(key, layout[`${key}Width`]));
  let side = width('sidebar', layout.sidebarRail, layout.sidebarCollapsed);
  let q = width('queue', layout.queueRail, layout.queueCollapsed);
  const center = () => window.innerWidth - side - q - PANEL_GAPS;
  const allowed = (key) => !(autoRailOff[key] && window.innerWidth <= autoRailOff[key]);
  if (center() < CENTER_TARGET && q > RAIL_WIDTH && allowed('queue')) { autoRail.queue = true; q = RAIL_WIDTH; }
  if (center() < CENTER_TARGET && side > RAIL_WIDTH && allowed('sidebar')) { autoRail.sidebar = true; side = RAIL_WIDTH; }
}

export function syncAddForm() {
  const open = layout.addFormOpen || playlists.length === 0;
  document.body.classList.toggle('add-hidden', !open);
  document.getElementById('add-toggle-btn').classList.toggle('active', open);
}

let embedQualityCapped = null; // 마지막으로 main에 알린 임베드 화질 상한 상태(null = 아직 안 알림)

export function applyLayout() {
  computeAutoRail();
  const sidebarRail = layout.sidebarRail || autoRail.sidebar;
  const queueRail = layout.queueRail || autoRail.queue;
  sidebarEl.style.width = (sidebarRail ? RAIL_WIDTH : clampPanelWidth('sidebar', layout.sidebarWidth)) + 'px';
  queuePanelEl.style.width = (queueRail ? RAIL_WIDTH : clampPanelWidth('queue', layout.queueWidth)) + 'px';
  document.body.classList.toggle('sidebar-collapsed', !!layout.sidebarCollapsed);
  document.body.classList.toggle('queue-collapsed', !!layout.queueCollapsed);
  document.body.classList.toggle('sidebar-rail', sidebarRail);
  document.body.classList.toggle('queue-rail', queueRail);
  syncAddForm();
  document.body.classList.toggle('center-min', centerCollapsed());
  // 영상을 최소화해 둔 동안(곡 구성·검색 오버레이가 덮을 때 포함)은 임베드를 144p로 받아 데이터를 줄인다 — 전체화면이면 원래대로
  const capQuality = !!layout.centerMin && !document.body.classList.contains('immersive');
  if (capQuality !== embedQualityCapped) {
    embedQualityCapped = capQuality;
    try { window.appinfo.embedQuality(capQuality ? 'tiny' : null); } catch {}
  }
  minimizeBtn.classList.toggle('active', !!layout.centerMin);
  minimizeBtn.title = layout.centerMin ? '영상 다시 표시' : '영상 최소화 — 화면 구성에서 숨기고 목록을 넓게 (재생은 계속)';
  const leftBtn = document.querySelector('#resize-left .resizer-btn');
  const rightBtn = document.querySelector('#resize-right .resizer-btn');
  leftBtn.innerHTML = layout.sidebarCollapsed ? CHEVRON_RIGHT_SVG : CHEVRON_LEFT_SVG;
  leftBtn.title = layout.sidebarCollapsed ? '내 플레이리스트 펼치기' : '내 플레이리스트 접기';
  rightBtn.innerHTML = layout.queueCollapsed ? CHEVRON_LEFT_SVG : CHEVRON_RIGHT_SVG;
  rightBtn.title = layout.queueCollapsed ? '재생 대기열 펼치기' : '재생 대기열 접기';
}

// 영상 최소화: 좌우 패널을 접듯 중앙을 화면 구성에서 없앤다 (CSS가 폭 0으로 접어 재생은 그대로).
// 최소화를 푸는 건 이 버튼뿐이다(사용자 요청 2026-10-13) — 곡 구성/검색 오버레이·전체화면은 centerCollapsed()가
// 그동안만 펼치고 설정은 건드리지 않는다.
export function setCenterMin(flag) {
  if (!!layout.centerMin === !!flag) return;
  layout.centerMin = !!flag;
  applyLayout();
  saveSettings();
}
