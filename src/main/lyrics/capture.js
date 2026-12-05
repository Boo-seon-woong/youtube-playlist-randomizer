// 자동 싱크용 소리 받기 — 미리 듣기(숨은 창에서 빠르게 재생) + 실시간 받기(오디오 가드 → 엔진)
const { BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');
const { SRC_DIR } = require('../../paths');
const ctx = require('../context');
const L = require('./state');
const { syncMeta, syncEngine, othersInFront } = require('./sync');
const { audioFrames, setCapture } = require('../audio/guard');
const { capEmbedQuality } = require('../embed');

// ── 미리 듣기(분석 관리자) ──
// 숨은 임베드(미리 듣기 전용 숨은 창 analysisWindow의 analysis.html, URL에 ymp=analysis)로 곡을 약 5.5~6배속으로 재생하며
// 소리를 받는다(analysis-capture.js — 음높이 보존 끔 → 원래 시간축 16kHz). 지금 곡(싱크 미완)을 먼저, 그다음 미리 찾은 다음 곡.
// 곡 길이의 약 1/5에 소리를 다 받으므로, 지금 곡은 재생보다 훨씬 앞서 정밀 싱크가 끝나고 다음 곡은 시작 전에 끝난다.
// 임베드가 막힌 곡(오류 150 등)은 실패로 표시하고 예전처럼 재생 중 실시간 받기로 한다.
const ANALYSIS_CODE = fs.readFileSync(path.join(SRC_DIR, 'inject', 'analysis-capture.js'), 'utf8');
const analysis = { vid: '', startedAt: 0, lastProgressAt: 0, lastT: 0, injected: false, timer: null, queue: [], done: new Set(), failed: new Set() };

function analysisEligible(vid) {
  const meta = vid && syncMeta.get(vid);
  return !!(meta && !meta.complete && meta.candidates.length && syncEngine.videos.has(vid)
    && !analysis.done.has(vid) && !analysis.failed.has(vid) && L.settings.autoSync && L.asrReady);
}

// 이 곡의 소리를 미리 듣기가 맡고 있다(실시간 받기는 끈다 — 두 방식의 시각이 0.2초쯤 달라 섞으면 안 된다)
function analysisCovers(vid) {
  return analysis.vid === vid || analysis.done.has(vid);
}

function requestAnalysis(vid, priority) {
  if (!vid) return;
  analysis.queue = analysis.queue.filter((v) => v !== vid);
  if (priority === 'current') analysis.queue.unshift(vid); else analysis.queue.push(vid);
  startNextAnalysis();
}

// 미리 듣기 전용 숨은 창 — 만들자마자 창 단위로 음소거(setAudioMuted)한다. 분석 임베드는 뜨자마자 유튜브 자체 음량(앱 볼륨
// 무시)으로 1배속 자동 재생을 시작하고, 소리 받기 코드(analysis-capture.js)를 심기 전까지 그 소리가 스피커로 나갔다 —
// "볼륨과 무관하게 소리가 100으로 튄다"(사용자 신고, 2026-10-11; 실측: 주입 전 paused=false·muted=false·volume 0.496).
// 창 단위 음소거는 페이지가 무엇을 하든 스피커 출력만 막고, Web Audio로 받는 소리는 그대로다(실측: 음소거 중 5초에 53조각).
function loadAnalysisFrame(vid, startSec) {
  if (!vid) {
    if (ctx.analysisWindow && !ctx.analysisWindow.isDestroyed()) ctx.analysisWindow.destroy();
    ctx.analysisWindow = null;
    return;
  }
  if (!ctx.analysisWindow || ctx.analysisWindow.isDestroyed()) {
    ctx.analysisWindow = new BrowserWindow({
      show: false, width: 320, height: 180, skipTaskbar: true, focusable: false,
      webPreferences: { backgroundThrottling: false },
    });
    ctx.analysisWindow.webContents.setAudioMuted(true); // 첫 탐색 전에 — 이후 탐색에도 유지된다
    const win = ctx.analysisWindow;
    win.on('closed', () => { if (ctx.analysisWindow === win) ctx.analysisWindow = null; });
  }
  ctx.analysisWindow.loadURL(`http://localhost:${ctx.port}/analysis.html?v=${encodeURIComponent(vid)}&start=${Math.max(0, Math.floor(startSec) || 0)}`).catch(() => {});
}

function findAnalysisFrame(vid) {
  if (!ctx.analysisWindow || ctx.analysisWindow.isDestroyed()) return null;
  try {
    return ctx.analysisWindow.webContents.mainFrame.framesInSubtree.find((f) => typeof f.url === 'string' && f.url.includes('ymp=analysis') && f.url.includes(`/embed/${vid}`)) || null;
  } catch { return null; }
}

function startNextAnalysis() {
  if (analysis.vid || !ctx.mainWindow || ctx.mainWindow.isDestroyed()) return;
  // 지금 곡이 아직이면 그것부터 — 아니면 대기열 순서
  const cur = L.state.id;
  const vid = analysisEligible(cur) ? cur : analysis.queue.find(analysisEligible);
  analysis.queue = analysis.queue.filter((v) => v !== vid && analysisEligible(v));
  if (!vid) return;
  Object.assign(analysis, { vid, startedAt: Date.now(), lastProgressAt: Date.now(), lastT: 0, injected: false });
  // 이미 들은 데까지(저장본의 확정 지점) 건너뛰어 받는다 — 예전엔 끝 몇 초만 남은 곡도 처음부터 다시 받았다
  const ev = syncEngine.videos.get(vid);
  const startSec = ev && ev.at > 5000 ? Math.floor(ev.at / 1000) - 2 : 0;
  loadAnalysisFrame(vid, startSec);
  clearInterval(analysis.timer);
  analysis.timer = setInterval(pollAnalysis, 1000);
  updateCapture();
}

// '싱크 다시 맞추기' — 이 곡을 미리 듣기로 들은 적 없는 것으로 되돌린다(듣는 중이면 멈춘다; 다음 requestAnalysis가 처음부터)
function forgetAnalysis(vid) {
  analysis.done.delete(vid);
  analysis.failed.delete(vid);
  analysis.queue = analysis.queue.filter((v) => v !== vid);
  if (analysis.vid !== vid) return;
  clearInterval(analysis.timer);
  analysis.timer = null;
  analysis.vid = '';
  loadAnalysisFrame(null);
}

function finishAnalysis(ok) {
  const vid = analysis.vid;
  clearInterval(analysis.timer);
  analysis.timer = null;
  if (vid) (ok ? analysis.done : analysis.failed).add(vid);
  analysis.vid = '';
  loadAnalysisFrame(null);
  updateCapture();
  setTimeout(startNextAnalysis, 500);
}

let analysisPolling = false;
async function pollAnalysis() {
  const vid = analysis.vid;
  if (!vid || analysisPolling) return;
  analysisPolling = true;
  try {
    const now = Date.now();
    // 곡 싱크가 이미 끝났거나(저장본·실시간으로) 대상에서 빠졌으면 그만
    const meta = syncMeta.get(vid);
    if (!meta || meta.complete || !syncEngine.videos.has(vid)) { finishAnalysis(true); return; }
    const frame = findAnalysisFrame(vid);
    if (!frame) { if (now - analysis.startedAt > 15000) finishAnalysis(false); return; }
    if (!analysis.injected) {
      // 소리만 받으면 되므로 영상은 최저 화질(144p) — 5.5배속 디코딩 부담을 줄인다
      capEmbedQuality(frame, 'tiny');
      const slow = othersInFront();
      try {
        await frame.executeJavaScript(`window.__ympAnalysisSlow = ${slow};\n${ANALYSIS_CODE}`);
        analysis.injected = true;
        analysis.slow = slow;
      } catch {}
      return;
    }
    // 다른 프로그램이 앞에 오거나 빠지면 배속도 따라 바꾼다(그동안 약 3배속 — 음성 인식이 CPU라 그보다 빨리 받아도 쓰지 못한다)
    const slow = othersInFront();
    if (analysis.slow !== slow) {
      analysis.slow = slow;
      frame.executeJavaScript(`window.__ympAnalysisSetSlow && window.__ympAnalysisSetSlow(${slow})`).catch(() => {});
    }
    let r = null;
    try { r = await frame.executeJavaScript('window.__ympAnalysisTake ? window.__ympAnalysisTake() : null'); } catch {}
    if (!r) return;
    const v = syncEngine.videos.get(vid);
    if (r.duration > 0 && v && !(v.durationMs > 0)) syncEngine.ensure(vid, { durationMs: r.duration * 1000 });
    for (const c of r.chunks || []) {
      if (typeof c.b64 !== 'string') continue;
      const buf = Buffer.from(c.b64, 'base64');
      const ab = new ArrayBuffer(buf.length - (buf.length % 2));
      new Uint8Array(ab).set(buf.subarray(0, ab.byteLength));
      const pcm = new Int16Array(ab);
      syncEngine.feed(vid, Number(c.t) - pcm.length / 16000, pcm);
      if (Number(c.t) > analysis.lastT) { analysis.lastT = Number(c.t); analysis.lastProgressAt = now; }
    }
    const durMs = v ? v.durationMs : 0;
    if (r.done || (durMs > 0 && analysis.lastT * 1000 >= durMs - 1500)) { finishAnalysis(true); return; }
    if (r.error && !analysis.lastT) { finishAnalysis(false); return; }
    if (now - analysis.lastProgressAt > 15000) finishAnalysis(analysis.lastT > 0);
  } finally {
    analysisPolling = false;
  }
}

// ── 소리 받기(오디오 가드 → 엔진) ──
let captureTimer = null;

function wantCapture() {
  const vid = L.state.id;
  const meta = vid && syncMeta.get(vid);
  return !!(L.settings.autoSync && L.asrReady && meta && !meta.complete && meta.candidates.length && syncEngine.videos.has(vid) && !analysisCovers(vid));
}

function updateCapture() {
  const want = wantCapture();
  setCapture(want);
  if (want && !captureTimer) captureTimer = setInterval(pollCapture, 2000);
  else if (!want && captureTimer) { clearInterval(captureTimer); captureTimer = null; }
}

async function pollCapture() {
  for (const f of audioFrames()) {
    let r = null;
    try { r = await f.executeJavaScript('window.__ympCapTake ? window.__ympCapTake() : null'); } catch {}
    if (!r || !Array.isArray(r.chunks)) continue;
    for (const c of r.chunks) {
      const vid = c.vid || L.state.id;
      if (!syncEngine.videos.has(vid) || typeof c.b64 !== 'string') continue;
      const buf = Buffer.from(c.b64, 'base64');
      const ab = new ArrayBuffer(buf.length - (buf.length % 2));
      new Uint8Array(ab).set(buf.subarray(0, ab.byteLength));
      const pcm = new Int16Array(ab);
      syncEngine.feed(vid, Number(c.t) - pcm.length / (r.rate || 16000), pcm);
    }
  }
}

const isCapturing = () => !!captureTimer;

module.exports = { requestAnalysis, forgetAnalysis, loadAnalysisFrame, updateCapture, isCapturing };
