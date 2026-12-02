const { app, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');
const L = require('./state');
const { updateLyricsSettings } = require('./manager');

const LYRICS_PRESETS_FILE = () => path.join(app.getPath('userData'), 'lyrics-presets.json'); // 플로팅 창 레이아웃 프리셋

// ── 플로팅 창 레이아웃 프리셋: 크기·모양·표시 항목만 저장한다 (항상 위·클릭 비활성화 같은 동작 설정은 제외) ──
const LYRICS_PRESET_KEYS = [
  'width', 'height', 'backgroundOpacity', 'uiOpacity', 'fontSize', 'fontFamily', 'coverMode', 'videoFit', 'lyricsBackdrop',
  'showLyrics', 'showTrackInfo', 'showProgressBar', 'showPlaybackControls',
  'showPreviousButton', 'showPauseButton', 'showNextButton', 'showVolumeButton',
];
const LYRICS_PRESET_MAX = 10;
let lyricsPresets = [];

function loadLyricsPresets() {
  try {
    const raw = JSON.parse(fs.readFileSync(LYRICS_PRESETS_FILE(), 'utf8'));
    lyricsPresets = Array.isArray(raw) ? raw.filter((p) => p && typeof p.name === 'string' && p.settings).slice(0, LYRICS_PRESET_MAX) : [];
  } catch { lyricsPresets = []; }
}

function writeLyricsPresets() {
  try {
    fs.mkdirSync(path.dirname(LYRICS_PRESETS_FILE()), { recursive: true });
    fs.writeFileSync(LYRICS_PRESETS_FILE(), JSON.stringify(lyricsPresets, null, 2));
  } catch {}
}

const presetNames = () => lyricsPresets.map((p) => p.name);

function saveLyricsPreset(name) {
  const clean = String(name || '').trim().slice(0, 30);
  if (!clean) return { ok: false, error: '이름을 입력하세요', names: presetNames() };
  const settings = {};
  for (const key of LYRICS_PRESET_KEYS) settings[key] = L.settings[key];
  const i = lyricsPresets.findIndex((p) => p.name === clean);
  if (i >= 0) lyricsPresets[i] = { name: clean, settings }; // 같은 이름은 덮어쓴다
  else if (lyricsPresets.length >= LYRICS_PRESET_MAX) return { ok: false, error: `프리셋은 최대 ${LYRICS_PRESET_MAX}개까지 저장됩니다`, names: presetNames() };
  else lyricsPresets.push({ name: clean, settings });
  writeLyricsPresets();
  return { ok: true, names: presetNames() };
}

function applyLyricsPreset(name) {
  const preset = lyricsPresets.find((p) => p.name === name);
  if (!preset) return null;
  const patch = {};
  for (const key of LYRICS_PRESET_KEYS) if (preset.settings[key] != null) patch[key] = preset.settings[key];
  return updateLyricsSettings(patch);
}

function deleteLyricsPreset(name) {
  lyricsPresets = lyricsPresets.filter((p) => p.name !== name);
  writeLyricsPresets();
  return presetNames();
}

function registerIpc() {
  ipcMain.handle('lyrics:presets:list', () => presetNames());
  ipcMain.handle('lyrics:presets:save', (_event, name) => saveLyricsPreset(name));
  ipcMain.handle('lyrics:presets:apply', (_event, name) => applyLyricsPreset(name));
  ipcMain.handle('lyrics:presets:delete', (_event, name) => deleteLyricsPreset(name));
}

module.exports = { loadLyricsPresets, registerIpc };
