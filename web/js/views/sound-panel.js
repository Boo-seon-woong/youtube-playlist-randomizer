// ── 사운드 세팅: 하단 바 볼륨 슬라이더 + 사운드 세팅 창(그래프 슬라이더·소수점 직접 입력) ──
import { on } from '../core/events.js';
import { masterVolume, setMasterVolume, paintVolume } from '../core/volume.js';

export const soundBackdrop = document.getElementById('sound-backdrop');
const volSlider = document.getElementById('vol-slider');
const soundVolSlider = document.getElementById('sound-vol-slider');
const soundVolInput = document.getElementById('sound-vol-input');
const soundVolReadout = document.getElementById('sound-vol-readout');
const soundFill = document.getElementById('sound-fill');

function paintVolumeUI() {
  const v = masterVolume;
  for (const el of [volSlider, soundVolSlider]) {
    el.value = v;
    // 채워진 구간을 포인트 색으로 — range 트랙을 요소 배경 그라디언트로 그린다
    el.style.background = `linear-gradient(to right, var(--accent) ${v}%, var(--panel-active) ${v}%)`;
  }
  volSlider.title = `마스터 볼륨 ${v.toFixed(2)}`;
  soundVolReadout.textContent = v.toFixed(2);
  if (document.activeElement !== soundVolInput) soundVolInput.value = v.toFixed(2);
  soundFill.style.width = v + '%';
}

function openSoundPanel() {
  paintVolume();
  soundBackdrop.hidden = false;
}

export function closeSoundPanel() {
  soundBackdrop.hidden = true;
}

export function initSoundPanel() {
  on('volume', paintVolumeUI);

  for (const el of [volSlider, soundVolSlider]) {
    el.addEventListener('input', () => setMasterVolume(el.value, false)); // 드래그 중 실시간 반영
    el.addEventListener('change', () => setMasterVolume(el.value, true)); // 조작을 마쳤을 때 저장
  }

  // 소숫점 둘째자리까지 실수 직접 입력 (Enter 또는 포커스 아웃 시 적용)
  soundVolInput.addEventListener('change', () => {
    setMasterVolume(soundVolInput.value, true);
    soundVolInput.value = masterVolume.toFixed(2);
  });

  document.getElementById('sound-btn').addEventListener('click', openSoundPanel);
  document.getElementById('sound-close').addEventListener('click', closeSoundPanel);
  soundBackdrop.addEventListener('click', (e) => {
    if (e.target === soundBackdrop) closeSoundPanel();
  });
}
