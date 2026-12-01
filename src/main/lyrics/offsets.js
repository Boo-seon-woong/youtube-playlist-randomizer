const { app, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');
const ctx = require('../context');
const L = require('./state');
const { sendLyricsFlash } = require('./window');

const LYRICS_OFFSETS_FILE = () => path.join(app.getPath('userData'), 'lyrics-offsets.json'); // 곡별 가사 싱크 보정

// ── 가사 싱크 보정: 곡(영상 id)마다 따로 저장. Alt+D = 가사를 빠르게(+), Alt+A = 늦게(−) ──
const LYRICS_OFFSET_STEP = 250;
let lyricsOffsets = {};
let lyricsOffsetsWriteTimer = null;

function loadLyricsOffsets() {
  try {
    const raw = JSON.parse(fs.readFileSync(LYRICS_OFFSETS_FILE(), 'utf8'));
    lyricsOffsets = raw && typeof raw === 'object' ? raw : {};
  } catch { lyricsOffsets = {}; }
}

function currentLyricsOffset() {
  const ms = Number(lyricsOffsets[L.state.id]);
  return Number.isFinite(ms) ? ms : 0;
}

function sendLyricsOffset() {
  const ms = currentLyricsOffset();
  for (const win of [ctx.lyricsWindow, ctx.mainWindow]) {
    if (win && !win.isDestroyed() && !win.webContents.isLoading()) win.webContents.send('lyrics:offset', ms);
  }
}

// delta = null 이면 원래 싱크(0)로 되돌린다 (Alt+S). 보정 폭에는 제한을 두지 않는다(사용자 요청 — 10초 상한 제거)
function adjustLyricsOffset(delta) {
  if (!L.state.id) { sendLyricsFlash('재생 중인 곡이 없습니다'); return; }
  const next = delta === null ? 0 : currentLyricsOffset() + delta;
  if (next === 0) delete lyricsOffsets[L.state.id];
  else lyricsOffsets[L.state.id] = next;
  clearTimeout(lyricsOffsetsWriteTimer);
  lyricsOffsetsWriteTimer = setTimeout(() => {
    try {
      fs.mkdirSync(path.dirname(LYRICS_OFFSETS_FILE()), { recursive: true });
      fs.writeFileSync(LYRICS_OFFSETS_FILE(), JSON.stringify(lyricsOffsets));
    } catch {}
  }, 500);
  sendLyricsOffset();
  const sec = (Math.abs(next) / 1000).toFixed(2).replace(/\.?0+$/, '');
  sendLyricsFlash(next === 0 ? '🎵 가사 싱크 원래대로'
    : next > 0 ? `⏩ 가사 ${sec}초 빠르게` : `⏪ 가사 ${sec}초 늦게`);
}

function registerIpc() {
  ipcMain.handle('lyrics:offset:get', () => currentLyricsOffset());
}

module.exports = { LYRICS_OFFSET_STEP, loadLyricsOffsets, sendLyricsOffset, adjustLyricsOffset, registerIpc };
