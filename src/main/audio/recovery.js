const { app, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');
const ctx = require('../context');

// 크로미움 오디오 스트림 기록(AOC::·AMB::·장치 오류)을 userData/chromium-audio.log에 남긴다 — 오디오 출력 자동 복구(checkAudioLog)의
// 감지원이자 진단 자료. 장치 스트림을 못 열면 크로미움은 소리 없는 가짜 출력(format: FAKE)으로 바꾸고 영상은 그대로 진행시키는데,
// 그 흔적은 이 기록(VLOG — 릴리스에서도 남는다)에만 있다. 페이지 콘솔(INFO)은 log-level 1로 뺀다.
// 크로미움은 이어 쓰므로 시작할 때 10MB를 넘었으면 .old로 돌린다. 앱 쪽 사건(곡·재생 방식·광고·게이트·복구)은 audio-diag.log.
const AUDIO_LOG_FILE = path.join(app.getPath('userData'), 'chromium-audio.log');
const AUDIO_DIAG_FILE = path.join(app.getPath('userData'), 'audio-diag.log');

// 앱이 준비되기 전(명령줄 스위치 단계)에 부른다
function enableChromiumAudioLog() {
  for (const file of [AUDIO_LOG_FILE, AUDIO_DIAG_FILE]) {
    try { if (fs.statSync(file).size > 10 * 1024 * 1024) fs.renameSync(file, file + '.old'); } catch {}
  }
  app.commandLine.appendSwitch('enable-logging', 'file');
  app.commandLine.appendSwitch('log-file', AUDIO_LOG_FILE);
  app.commandLine.appendSwitch('log-level', '1');
  app.commandLine.appendSwitch('vmodule', 'media_stream_manager=1');
}

// 소리 끊김 진단 기록 한 줄(시각은 chromium-audio.log와 같은 로컬 시각 MMDD/HHMMSS.mmm)
function writeDiag(kind, data) {
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, '0');
  const ts = `${p(d.getMonth() + 1)}${p(d.getDate())}/${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
  fs.appendFile(AUDIO_DIAG_FILE, `${ts} ${String(kind).slice(0, 20)} ${JSON.stringify(data || {}).slice(0, 300)}\n`, () => {});
}

// ── 오디오 출력 자동 복구 ──
// 크로미움은 장치 스트림을 못 열면 소리 없는 가짜 출력(FAKE)으로 바꾸고 영상은 그대로 진행시킨다 = 진행 시간만 흐르는 무음.
// 그 대체는 같은 형식의 스트림이 하나도 없는 상태가 5초 이어져야 풀린다(audio_output_resampler.cc의 재초기화 타이머).
// 곡이 이어 재생되면 스트림이 끊기지 않아 다음 곡도 계속 무음이었다(사용자 신고 2026-10-15: 진행 시간은 흐르고, 다음 곡을
// 여러 번 누르거나 한참 기다려야 풀림 — 직접 재생 곡의 로딩 대기처럼 5초 넘는 공백이 생겨야 풀린 것).
// 그래서 자기 크로미움 기록에서 대체 흔적을 보면 소리가 나는 창(메인 + 직접 재생 웹뷰)을 6초 음소거한다 — 음소거는 기록되지 않는
// 별도 가짜 경로로 스트림을 옮기므로 대체에 묶인 스트림이 모두 닫히고, 5초 뒤 대체가 풀린 상태에서 다시 실제 장치로 연다.
// 흔적: 'AMB::MakeAudioOutputStream(… format: FAKE' — 장치 실패 뒤 대체 경로에서만 기록된다(게이트·미리 듣기 창의 음소거 스트림은 안 남음).
// 다시 열었는데도 또 떨어지면(장치가 아직 없음) 새 흔적이 없어도 20초 → 40초 → … 최대 5분 간격으로 다시 시도한다 — 대체에 묶인
// 스트림은 새 물리 스트림을 만들지 않아 흔적이 다시 안 남을 수 있다.
const AUDIO_RESET_MS = 6000;
const AUDIO_VERIFY_MS = 4000; // 다시 연 직후 이 시간 안에 또 대체가 보이면 실패
let audioLogPos = -1;
let audioLogReading = false;
let audioFake = false; // 대체가 보였고 아직 복구되지 않았다
let audioVerifyUntil = 0;
let audioRetryAt = 0;
let audioResetFails = 0;

async function checkAudioLog() {
  if (audioLogReading) return;
  audioLogReading = true;
  let fh = null;
  try {
    let size = (await fs.promises.stat(AUDIO_LOG_FILE)).size;
    // 며칠 켜 두면 계속 커진다(재생 중 시간당 약 0.6MB) — 20MB를 넘으면 비운다(크로미움은 덧붙여 쓰므로 비워도 이어서 쓴다)
    if (size > 20 * 1024 * 1024) {
      await fs.promises.truncate(AUDIO_LOG_FILE, 0);
      size = 0;
    }
    if (audioLogPos < 0 || size < audioLogPos) audioLogPos = size; // 시작 시점(또는 파일 교체) 이전 기록은 보지 않는다
    if (size === audioLogPos) return;
    const len = Math.min(size - audioLogPos, 1 << 20);
    const buf = Buffer.alloc(len);
    fh = await fs.promises.open(AUDIO_LOG_FILE, 'r');
    await fh.read(buf, 0, len, audioLogPos);
    const text = buf.toString('utf8');
    const cut = text.lastIndexOf('\n') + 1; // 덜 쓰인 마지막 줄은 다음에
    if (cut === 0 && len < 1 << 20) return;
    audioLogPos += cut || len;
    if (/AMB::MakeAudioOutputStream\([^\n]*format: FAKE/.test(text.slice(0, cut || len))) audioFake = true;
  } catch {} finally {
    if (fh) fh.close().catch(() => {});
    audioLogReading = false;
  }
  resetAudioOutputIfNeeded();
}

function resetAudioOutputIfNeeded() {
  const now = Date.now();
  if (audioVerifyUntil && now >= audioVerifyUntil) {
    audioVerifyUntil = 0;
    if (audioFake) {
      audioResetFails++;
      audioRetryAt = now + Math.min(300000, 20000 * 2 ** (audioResetFails - 1));
    } else {
      audioResetFails = 0;
    }
    writeDiag('audio-reset-result', { ok: !audioFake, fails: audioResetFails });
  }
  if (!audioFake || audioVerifyUntil || now < audioRetryAt || !ctx.mainWindow || ctx.mainWindow.isDestroyed()) return;
  audioFake = false;
  audioVerifyUntil = now + AUDIO_RESET_MS + AUDIO_VERIFY_MS;
  writeDiag('audio-reset', { fails: audioResetFails });
  const wc = ctx.mainWindow.webContents;
  wc.setAudioMuted(true);
  wc.send('audio:reset', AUDIO_RESET_MS); // 직접 재생 웹뷰는 렌더러가 같은 시간 동안 막아 둔다(오디오 게이트가 그 사이 열지 않게)
  setTimeout(() => { if (!wc.isDestroyed()) wc.setAudioMuted(false); }, AUDIO_RESET_MS);
}

function registerIpc() {
  // 소리 끊김 진단: 렌더러의 재생 사건을 한 줄씩 남긴다
  ipcMain.on('diag:log', (_event, kind, data) => writeDiag(kind, data));
}

module.exports = { enableChromiumAudioLog, writeDiag, checkAudioLog, registerIpc };
