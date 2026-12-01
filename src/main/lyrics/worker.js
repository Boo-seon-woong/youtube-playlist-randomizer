// ── 가사 워커: 일본어 발음(kuromoji) · 자동 싱크 음성 인식/정렬 ──
// src/worker/lyrics-worker.js를 별도 유틸리티 프로세스로 띄운다. 메인 프로세스에서 돌리면 우선순위를 BELOW_NORMAL까지밖에
// 못 내려(UI·오디오 공유) 게임 프레임이 30%+ 떨어졌다 — 워커는 IDLE 우선순위라 전면 앱이 항상 CPU를 먼저 가져간다.
const path = require('path');
const { utilityProcess } = require('electron');
const { SRC_DIR } = require('../../paths');

let lyricsWorker = null;
let lyricsWorkerIdleTimer = null;
let jobSeq = 0;
const jobs = new Map(); // id → { resolve, reject }
let keepAlive = () => false; // 아직 일이 남았으면 true (lyrics/index.js가 정한다: 보강·인식·소리 받기 중)

function setLyricsWorkerKeepAlive(fn) {
  keepAlive = fn;
}

function getLyricsWorker() {
  clearTimeout(lyricsWorkerIdleTimer);
  if (!lyricsWorker) {
    lyricsWorker = utilityProcess.fork(path.join(SRC_DIR, 'worker', 'lyrics-worker.js'), [], { serviceName: 'lyrics-worker' });
    lyricsWorker.on('message', (msg) => {
      const job = msg && jobs.get(msg.id);
      if (!job || msg.type !== 'done') return;
      jobs.delete(msg.id);
      if (msg.error) job.reject(new Error(msg.error)); else job.resolve(msg.result);
    });
    lyricsWorker.on('exit', () => {
      lyricsWorker = null;
      for (const job of jobs.values()) job.reject(new Error('lyrics worker exited'));
      jobs.clear();
    });
  }
  return lyricsWorker;
}

const isLyricsWorkerRunning = () => !!lyricsWorker;

// 워커가 살아 있는 동안 발음 사전(kuromoji, 수백 MB)이 RAM을 점유하므로, 마지막 작업 후 5분 유휴가 지나면 프로세스째 내린다
function scheduleLyricsWorkerStop() {
  clearTimeout(lyricsWorkerIdleTimer);
  lyricsWorkerIdleTimer = setTimeout(() => {
    if (!lyricsWorker || keepAlive()) return;
    try { lyricsWorker.kill(); } catch {}
    lyricsWorker = null;
  }, 5 * 60 * 1000);
}

// 잡 하나: {type:'pron'|'asr'|'align', ...} → 결과 (워커의 {type:'done', id, result|error})
function runWorkerJob(payload) {
  return new Promise((resolve, reject) => {
    const id = ++jobSeq;
    jobs.set(id, { resolve, reject });
    try { getLyricsWorker().postMessage({ ...payload, id }); } catch (err) { jobs.delete(id); reject(err); }
  }).finally(() => scheduleLyricsWorkerStop());
}

// 일본어 원문 줄들 → 한글 발음 줄들 (워커에서 kuromoji 사전으로, 곡당 수 밀리초)
function runPronJob(lines) {
  return runWorkerJob({ type: 'pron', lines });
}

module.exports = { setLyricsWorkerKeepAlive, isLyricsWorkerRunning, scheduleLyricsWorkerStop, runWorkerJob, runPronJob };
