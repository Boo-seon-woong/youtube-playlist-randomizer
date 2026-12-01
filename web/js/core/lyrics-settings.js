// ── 플로팅 가사 창 설정 상태 ──
// 값은 main이 lyrics-settings.json에 저장하고 플로팅 창에 즉시 반영한다. 입력란은 views/settings-panel.js가 그린다.
import { emit } from './events.js';
import { applyLyricsFont } from './lyrics-view.js';

export let lyricsSettings = {};

// next를 합친 뒤 가사 보기 글꼴에 반영하고 설정 화면을 다시 칠한다(next 없이 부르면 다시 칠하기만)
export function updateLyricsSettings(next) {
  lyricsSettings = { ...lyricsSettings, ...(next || {}) };
  applyLyricsFont(lyricsSettings.fontFamily);
  emit('lyrics-settings');
}

export function saveLyricsSettings(patch) {
  updateLyricsSettings(patch);
  window.lyricsOverlay.saveSettings(lyricsSettings).then(updateLyricsSettings).catch(() => {});
}

export function resetLyricsSettings() {
  window.lyricsOverlay.resetSettings().then(updateLyricsSettings).catch(() => {});
}

export function initLyricsSettings() {
  window.lyricsOverlay.onSettings(updateLyricsSettings);
  window.lyricsOverlay.getSettings().then(updateLyricsSettings).catch(() => {});
}
