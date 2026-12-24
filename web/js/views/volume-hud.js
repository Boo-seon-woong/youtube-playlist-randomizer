// ── 볼륨 표시(앱 화면): 단축키·슬라이더로 볼륨을 만지는 동안 현재 값을 띄운다 ──
// 값이 바뀌었는지가 아니라 '조작 중인지'를 따른다 — 최대에서 더 올리거나 0에서 더 내려도 누르는 동안 보인다.
// 플로팅 가사 창 쪽 표시는 core/remote.js → 'lyrics:volume-flash'.
import { on } from '../core/events.js';
import { masterVolume } from '../core/volume.js';

const hud = document.getElementById('volume-hud');
const fill = document.getElementById('volume-hud-fill');
const valueEl = document.getElementById('volume-hud-value');
const HIDE_MS = 1300; // 키 자동 반복이 시작되기까지(최대 1초)보다 길어야 누르는 동안 깜빡이지 않는다
let hideTimer = null;
let holding = false; // 슬라이더를 잡고 있는 동안은 숨기지 않는다

function paint() {
  const v = masterVolume;
  fill.style.width = v + '%';
  valueEl.textContent = v <= 0 ? '음소거' : v >= 100 ? '100 최대' : String(v);
  hud.classList.toggle('muted', v <= 0);
}

function show() {
  paint();
  hud.classList.add('show');
  clearTimeout(hideTimer);
  if (!holding) hideTimer = setTimeout(() => hud.classList.remove('show'), HIDE_MS);
}

export function initVolumeHud() {
  on('volume:show', show);
  on('volume', () => { if (hud.classList.contains('show')) paint(); });
  // 하단 바 슬라이더: 잡고 있는 동안, 그리고 방향키(끝에 닿아 값이 그대로여도). 사운드 세팅 창은 자체 숫자가 있다
  const slider = document.getElementById('vol-slider');
  slider.addEventListener('pointerdown', () => { holding = true; show(); });
  const release = () => { if (holding) { holding = false; show(); } };
  for (const type of ['pointerup', 'pointercancel', 'blur']) window.addEventListener(type, release);
  slider.addEventListener('keydown', (e) => { if (/^(Arrow|Page|Home|End)/.test(e.key) && !e.altKey) show(); });
}
