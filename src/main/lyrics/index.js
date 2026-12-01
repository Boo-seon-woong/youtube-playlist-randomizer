// 가사 기능 묶음 — 초기화·IPC 등록·전역 단축키·종료 전 저장을 한곳에서 (main index.js는 이것만 부른다)
const { app } = require('electron');
const path = require('path');
const { LyricsStore, localListIds, addedLists } = require('../../lib/lyrics-store');
const asrRunner = require('../../lib/asr');
const L = require('./state');
const { loadLyricsSettings, flushLyricsSettings } = require('./settings');
const lyricsWindow = require('./window');
const { setLyricsWorkerKeepAlive } = require('./worker');
const { augmentBusy, pruneTranslationCache } = require('./foreign');
const { syncEngine } = require('./sync');
const { isCapturing } = require('./capture');
const persist = require('./persist');
const manager = require('./manager');
const offsets = require('./offsets');
const presets = require('./presets');
const controls = require('./controls');

// whenReady 뒤에: 설정·보정·프리셋을 읽고, 가사 저장소(게스트 로컬 재생목록 곡만 — 연결 정보로) + 자동 싱크(음성 인식 실행 파일·모델이 있을 때만)
function init(savedLists) {
  L.settings = loadLyricsSettings();
  offsets.loadLyricsOffsets();
  presets.loadLyricsPresets();
  L.store = new LyricsStore(path.join(app.getPath('userData'), 'lyrics-store'));
  L.store.load(localListIds(savedLists));
  L.store.setAddedLists(addedLists(savedLists)); // 내 편집으로 더한 곡도 가사 저장 대상
  L.asrReady = asrRunner.available();
  syncEngine.enabled = L.settings.autoSync;
  pruneTranslationCache();
  // 보강(발음)·음성 인식·소리 받기 중이면 워커를 내리지 않는다
  setLyricsWorkerKeepAlive(() => augmentBusy() || syncEngine.busy || isCapturing());
}

function registerIpc() {
  lyricsWindow.registerIpc();
  manager.registerIpc();
  persist.registerIpc();
  offsets.registerIpc();
  presets.registerIpc();
  controls.registerIpc();
}

function flush() {
  flushLyricsSettings();
  lyricsWindow.flushLyricsBounds();
}

module.exports = { init, registerIpc, registerShortcuts: controls.registerLyricsShortcuts, flush };
