// ── 디자인 설정 패널: 테마 프리셋·색상, 가사 보기 크기, 플로팅 가사 창 설정(아래로 스크롤), 광고 강제 스킵 토글 ──
import { on } from '../core/events.js';
import { THEME_PRESETS, DEFAULT_THEME, theme, applyTheme } from '../core/theme.js';
import { saveSettings } from '../core/settings.js';
import { lyricsView, applyLyricsView, lyricsViewOn, fitLyricLines } from '../core/lyrics-view.js';
import { lyricsSettings, updateLyricsSettings, saveLyricsSettings, resetLyricsSettings } from '../core/lyrics-settings.js';
import { adEvasionEnabled, setAdEvasion } from '../core/fallback.js';

export const settingsBackdrop = document.getElementById('settings-backdrop');
const colorInputs = {
  accent: document.getElementById('color-accent'),
  base: document.getElementById('color-base'),
  panel: document.getElementById('color-panel'),
};
const lvScale = document.getElementById('lv-scale');

export function syncSettingsUI() {
  for (const [key, input] of Object.entries(colorInputs)) input.value = theme[key];
  for (const btn of document.querySelectorAll('.theme-preset')) {
    const p = THEME_PRESETS[btn.dataset.index];
    btn.classList.toggle('selected', p.accent === theme.accent && p.base === theme.base && p.panel === theme.panel);
  }
}

function paintLyricsView() {
  lvScale.value = lyricsView.scale;
  document.getElementById('lv-scale-value').textContent = `${lyricsView.scale}%`;
}

function openSettings() {
  syncSettingsUI();
  settingsBackdrop.hidden = false;
}

export function closeSettings() {
  settingsBackdrop.hidden = true;
}

// ── 플로팅 가사 창 설정: 디자인 설정 패널을 아래로 스크롤하면 나오는 섹션 ──
// 값은 main이 lyrics-settings.json에 저장하고 플로팅 창에 즉시 반영한다.
const lsNumberInputs = {
  width: document.getElementById('ls-width'),
  height: document.getElementById('ls-height'),
};
const lsRangeInputs = {
  width: document.getElementById('ls-width-slider'),
  height: document.getElementById('ls-height-slider'),
  backgroundOpacity: document.getElementById('ls-opacity'),
  uiOpacity: document.getElementById('ls-ui-opacity'),
  fontSize: document.getElementById('ls-font-size'),
};
const lsSelects = {
  coverMode: document.getElementById('ls-cover-mode'),
  videoFit: document.getElementById('ls-video-fit'),
  fontFamily: document.getElementById('ls-font-family'),
  foreignMode: document.getElementById('ls-foreign-mode'),
};
const lsToggleInputs = {
  showProgressBar: document.getElementById('ls-progress'),
  showPlaybackControls: document.getElementById('ls-playback'),
  showPreviousButton: document.getElementById('ls-previous'),
  showPauseButton: document.getElementById('ls-pause'),
  showNextButton: document.getElementById('ls-next'),
  showVolumeButton: document.getElementById('ls-volume'),
  showLyrics: document.getElementById('ls-lyrics'),
  showTrackInfo: document.getElementById('ls-track-info'),
  alwaysOnTop: document.getElementById('ls-topmost'),
  clickThrough: document.getElementById('ls-lock'),
  autoSync: document.getElementById('ls-autosync'),
  asrGpu: document.getElementById('ls-asrgpu'),
};

function paintLyricsSettings() {
  for (const [key, input] of Object.entries(lsNumberInputs)) input.value = lyricsSettings[key] ?? '';
  for (const [key, input] of Object.entries(lsRangeInputs)) input.value = lyricsSettings[key] ?? 0;
  document.getElementById('ls-opacity-value').textContent = `${lyricsSettings.backgroundOpacity ?? ''}%`;
  document.getElementById('ls-ui-opacity-value').textContent = `${lyricsSettings.uiOpacity ?? ''}%`;
  document.getElementById('ls-font-size-value').textContent = `${lyricsSettings.fontSize ?? ''}px`;
  for (const [key, sel] of Object.entries(lsSelects)) if (lyricsSettings[key]) sel.value = lyricsSettings[key];
  for (const [key, input] of Object.entries(lsToggleInputs)) input.checked = !!lyricsSettings[key];
}

const adBlockToggle = document.getElementById('ls-adblock');
export function paintAdBlockToggle() {
  adBlockToggle.checked = adEvasionEnabled;
}

export function initSettingsPanel() {
  on('theme', syncSettingsUI);
  on('lyrics-view', paintLyricsView);
  on('lyrics-settings', paintLyricsSettings);
  on('adblock', paintAdBlockToggle);

  lvScale.addEventListener('input', () => { applyLyricsView({ ...lyricsView, scale: Number(lvScale.value) }); if (lyricsViewOn) fitLyricLines(); });
  lvScale.addEventListener('change', saveSettings);

  // 프리셋 스와치 렌더링 (배경 위 패널 + 포인트 색 미리보기)
  for (const [i, p] of THEME_PRESETS.entries()) {
    const btn = document.createElement('button');
    btn.className = 'theme-preset';
    btn.dataset.index = i;
    const preview = document.createElement('span');
    preview.className = 'preset-preview';
    preview.style.background = p.base;
    const panelChip = document.createElement('span');
    panelChip.className = 'pv-panel';
    panelChip.style.background = p.panel;
    const accentBar = document.createElement('span');
    accentBar.className = 'pv-accent';
    accentBar.style.background = p.accent;
    preview.append(panelChip, accentBar);
    const name = document.createElement('span');
    name.textContent = p.name;
    btn.append(preview, name);
    btn.onclick = () => {
      applyTheme(p);
      saveSettings();
    };
    document.getElementById('theme-presets').appendChild(btn);
  }

  for (const [key, input] of Object.entries(colorInputs)) {
    input.addEventListener('input', () => applyTheme({ ...theme, [key]: input.value })); // 실시간 미리보기
    input.addEventListener('change', saveSettings); // 색 선택을 마쳤을 때만 저장
  }

  window.appinfo.version().then((v) => {
    document.getElementById('app-version').textContent = `버전 ${v}`; // 어떤 빌드가 실행 중인지 확인용
  }).catch(() => {});

  document.getElementById('settings-btn').addEventListener('click', openSettings);
  document.getElementById('settings-close').addEventListener('click', closeSettings);
  document.getElementById('settings-reset').addEventListener('click', () => {
    applyTheme(DEFAULT_THEME);
    saveSettings();
  });
  settingsBackdrop.addEventListener('click', (e) => {
    if (e.target === settingsBackdrop) closeSettings();
  });

  for (const [key, input] of Object.entries(lsNumberInputs)) {
    input.addEventListener('change', () => {
      const value = Number(input.value);
      if (Number.isFinite(value)) saveLyricsSettings({ [key]: value });
      else updateLyricsSettings();
    });
  }
  for (const [key, input] of Object.entries(lsRangeInputs)) {
    input.addEventListener('input', () => saveLyricsSettings({ [key]: Number(input.value) }));
  }
  for (const [key, input] of Object.entries(lsToggleInputs)) {
    input.addEventListener('change', () => saveLyricsSettings({ [key]: input.checked }));
  }
  for (const [key, sel] of Object.entries(lsSelects)) {
    sel.addEventListener('change', () => saveLyricsSettings({ [key]: sel.value }));
  }
  document.getElementById('lyrics-settings-reset').addEventListener('click', resetLyricsSettings);
  // 전역 단축키 등록 결과를 설정 패널에 그대로 보여준다 (다른 프로그램이 선점하면 등록에 실패한다)
  window.lyricsOverlay.shortcuts().then((list) => {
    const el = document.getElementById('ls-shortcuts');
    if (!el || !Array.isArray(list) || list.length === 0) return;
    el.replaceChildren();
    el.append('단축키 — ');
    list.forEach((s, i) => {
      const key = document.createElement('b');
      key.textContent = s.accelerator;
      el.append(i ? ', ' : '', key, ` ${s.label}`);
      if (!s.ok) {
        const warn = document.createElement('span');
        warn.className = 'ls-shortcut-fail';
        warn.textContent = ' (등록 실패 — 다른 프로그램이 사용 중)';
        el.append(warn);
      }
    });
    el.append('. 게임이나 작업 중인 프로그램에서 창이 전환되지 않고 가사 창만 바뀝니다.');
  }).catch(() => {});
  // 플로팅 창의 톱니 버튼 → 디자인 설정을 열고 가사 창 섹션까지 스크롤
  window.lyrics.onOpenSettings(() => {
    openSettings();
    const panel = document.getElementById('settings-panel');
    requestAnimationFrame(() => panel.scrollTo({ top: panel.scrollHeight, behavior: 'smooth' }));
  });

  adBlockToggle.addEventListener('change', () => setAdEvasion(adBlockToggle.checked));
}
