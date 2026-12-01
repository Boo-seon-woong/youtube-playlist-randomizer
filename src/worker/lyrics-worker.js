// 가사 워커 — 일본어 발음 · 자동 싱크(음성 인식 + 정렬)를 맡는 유틸리티 프로세스 (main의 lyrics/worker.js가 utilityProcess.fork로 띄운다).
// 추론을 메인 프로세스에서 분리한 이유: 메인은 UI·오디오 때문에 우선순위를 BELOW_NORMAL까지밖에
// 못 내리는데, 그걸로는 게임 프레임 드랍(30%+)이 남았다. 이 프로세스는 IDLE 우선순위로 돌아
// 시스템이 한가할 때만 CPU를 받는다 — 게임 등 전면 앱이 항상 우선한다. 일본어 발음(pronounce.js)도 여기서 한다.
const os = require('os');

try { os.setPriority(os.constants.priority.PRIORITY_LOW); } catch {} // Windows에서 IDLE_PRIORITY_CLASS

// 잡: 발음 {id, type:'pron', lines: string[]} → {type:'done', id, result: string[]} (일본어 → 한글 발음, 수 밀리초)
// (내장 모델 번역 잡은 없앴다 — 번역은 웹 번역(web-translate.js)만, main에서 돈다)

// ── 자동 싱크: 음성 인식(asr) · 정렬(align) ──
// asr  {id, type:'asr', pcm: Int16Array(16kHz 모노), lang, offsetMs, prompt} → {type:'done', id, result: [{t0,t1,text,tokens}]}
//      whisper-cli를 IDLE 우선순위 별도 프로세스로 띄운다(asr.js). 한 번에 하나씩.
// align {id, type:'align', candidates: [{lines}], heard: [조각], durationMs} → {type:'done', id, result: [{times, anchored, score, verdict}]}
//      kuromoji(발음 사전)는 발음 표기와 같은 것을 쓴다.
let asrBusy = Promise.resolve();
async function handleSyncJob(data) {
  if (data.type === 'asr') {
    const asr = require('../lib/asr');
    const run = asrBusy.then(() => asr.transcribe(Int16Array.from(data.pcm), {
      lang: data.lang, offsetMs: data.offsetMs, prompt: data.prompt, threads: data.threads || 2, dtw: true, durationMs: data.durationMs || 0, gpu: !!data.gpu, gpuModel: data.gpuModel || null,
    }));
    asrBusy = run.catch(() => {});
    return run;
  }
  const { getTokenizer } = require('../lib/pronounce');
  const { alignLyrics, verdict } = require('../lib/lyrics-align');
  const tokenizer = await getTokenizer();
  return (data.candidates || []).map((c) => {
    const r = alignLyrics(c.lines || [], data.heard || [], tokenizer, { durationMs: data.durationMs || 0, heardUntil: data.heardUntil || 0 });
    return { ...r, verdict: verdict(r.score) };
  });
}

process.parentPort.on('message', async (e) => {
  const { id, lines, type } = e.data || {};
  if (type === 'asr-cancel') { try { require('../lib/asr').cancelCurrent(); } catch {} return; }
  if (type === 'asr' || type === 'align') {
    try {
      process.parentPort.postMessage({ type: 'done', id, result: await handleSyncJob(e.data) });
    } catch (err) {
      process.parentPort.postMessage({ type: 'done', id, error: String((err && err.message) || err) });
    }
    return;
  }
  if (!id || !Array.isArray(lines)) return;
  if (type === 'pron') {
    try {
      const { pronounceLyrics } = require('../lib/pronounce');
      const result = await pronounceLyrics(lines.map((text) => ({ text })));
      process.parentPort.postMessage({ type: 'done', id, result });
    } catch (err) {
      process.parentPort.postMessage({ type: 'done', id, error: String((err && err.message) || err) });
    }
  }
});
