const { app, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');
const { SRC_DIR } = require('../../paths');
const { SETTINGS_FILE } = require('../store');
const ctx = require('../context');

// ── 오디오 가드: 볼륨 상한(누출 차단) + 자동 싱크용 소리 받기 — audio-guard.js 참고 ──
// 앱 볼륨은 렌더러가 소유하지만, 실제 소리가 나는 곳은 유튜브 프레임(임베드 iframe·직접 재생 웹뷰)이다.
// main이 현재 상태를 들고 있다가 그런 프레임이 뜰 때마다 가드를 심고, 바뀔 때마다 모든 프레임에 뿌린다.
const AUDIO_GUARD_CODE = fs.readFileSync(path.join(SRC_DIR, 'inject', 'audio-guard.js'), 'utf8');

// 렌더러의 체감 볼륨 커브와 같은 식 (effectiveVolume): 0~100 → 진폭 0~1 (40dB 구간 dB 선형)
function volumeToCap(volume) {
  const v = Number(volume);
  if (!Number.isFinite(v) || v <= 0) return 0;
  return Math.min(1, Math.pow(10, (Math.min(100, v) - 100) / 50));
}

// 시작 시 settings.json에서 복원 — 렌더러가 상태를 보내기 전에 뜬 프레임도 올바른 상한을 갖게
let audioState = { cap: 0 };
function loadInitialAudioState() {
  try {
    const saved = JSON.parse(fs.readFileSync(SETTINGS_FILE(), 'utf8'));
    audioState = { cap: saved.volume != null ? volumeToCap(saved.volume) : 1 };
  } catch {
    audioState = { cap: 1 }; // 설정 파일이 없으면 렌더러 기본 볼륨(100)과 같게
  }
}

function isYoutubeFrame(frame) {
  return !!frame && typeof frame.url === 'string' && /youtube(-nocookie)?\.com\//.test(frame.url);
}

function installAudioGuard(frame) {
  if (!isYoutubeFrame(frame)) return Promise.resolve(false);
  const code = `window.__ympAudioInit = ${JSON.stringify(audioState)};\n${AUDIO_GUARD_CODE}\n`
    + `window.__ympSetAudio && window.__ympSetAudio(${JSON.stringify(audioState)}); !!window.__ympAudio`;
  return frame.executeJavaScript(code).then((ok) => !!ok).catch(() => false);
}

// 소리가 날 수 있는 모든 유튜브 프레임 — 메인 창의 임베드 + 직접 재생 웹뷰
function audioFrames() {
  const frames = [];
  for (const wc of [ctx.mainWindow && ctx.mainWindow.webContents, ctx.webviewWC]) {
    if (!wc || wc.isDestroyed()) continue;
    try { for (const f of wc.mainFrame.framesInSubtree) if (isYoutubeFrame(f)) frames.push(f); } catch {}
  }
  return frames;
}

function pushAudioState() {
  const code = `window.__ympSetAudio && window.__ympSetAudio(${JSON.stringify(audioState)}); 0`;
  for (const f of audioFrames()) f.executeJavaScript(code).catch(() => {});
}

// 직접 재생 웹뷰용 프리로드: 오디오 가드를 페이지 스크립트보다 먼저 실행한다. 광고는 페이지 안에서 손대지 않는다
// (페이지 안 가로채기는 유튜브 감지기에 걸린다 — ad-netprune.js가 네트워크 단계에서 걷어낸다).
// 웹뷰는 샌드박스라 프리로드에서 로컬 파일을 require할 수 없으므로 가드 코드를 userData의 파일로 써서 붙인다.
// 초기 상태는 동기 IPC로 받아 둔다 — 첫 영상이 재생되기 전에 상한이 걸려 있어야 한다.
function buildWebviewPreload() {
  const file = path.join(app.getPath('userData'), 'webview-preload.js');
  const body = [
    "try { window.__ympAudioInit = require('electron').ipcRenderer.sendSync('audio:state'); } catch (e) {}",
    AUDIO_GUARD_CODE,
  ].join('\n;\n');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
  return file;
}
let webviewPreloadPath = null;

// 폴백 웹뷰가 붙을 때마다 쓰는 프리로드 경로 (처음 한 번만 파일로 쓴다 — 실패하면 던진다)
function webviewPreload() {
  if (!webviewPreloadPath) webviewPreloadPath = buildWebviewPreload();
  return webviewPreloadPath;
}

// 자동 싱크용 소리 받기 켜기/끄기 — 바뀔 때만 모든 유튜브 프레임에 뿌린다 (lyrics/capture.js가 정한다)
function setCapture(want) {
  if (!!audioState.capture !== want) {
    audioState = { ...audioState, capture: want };
    pushAudioState();
  }
}

function registerIpc() {
  // 오디오 상태: 렌더러가 볼륨을 바꿀 때마다 보낸다 → 모든 유튜브 프레임에 즉시 반영
  ipcMain.on('audio:set', (_event, state) => {
    const next = state && typeof state === 'object' ? state : {};
    audioState = {
      ...audioState, // capture(자동 싱크용 소리 받기)는 main이 정한다
      cap: Number.isFinite(Number(next.cap)) ? Math.min(1, Math.max(0, Number(next.cap))) : audioState.cap,
    };
    pushAudioState();
  });
  // 직접 재생 웹뷰 프리로드가 첫 재생 전에 동기로 받아 간다
  ipcMain.on('audio:state', (event) => { event.returnValue = audioState; });
  // 렌더러가 임베드 재생을 시작하기 전에 가드가 실제로 심겼는지 확인한다 (심긴 프레임이 하나라도 있으면 true)
  ipcMain.handle('audio:guard', async () => {
    if (!ctx.mainWindow || ctx.mainWindow.isDestroyed()) return false;
    let ok = false;
    try {
      for (const f of ctx.mainWindow.webContents.mainFrame.framesInSubtree) {
        if (isYoutubeFrame(f) && await installAudioGuard(f)) ok = true;
      }
    } catch {}
    return ok;
  });
}

module.exports = { loadInitialAudioState, installAudioGuard, isYoutubeFrame, audioFrames, pushAudioState, webviewPreload, setCapture, registerIpc };
