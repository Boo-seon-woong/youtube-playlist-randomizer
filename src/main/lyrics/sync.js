// 자동 싱크 엔진(SyncEngine)과 곡별 싱크 상태(syncMeta), 가사 시각 도우미
const os = require('os');
const path = require('path');
const { app, BrowserWindow } = require('electron');
const { ensureGpuModel } = require('../../lib/asr');
const { SyncEngine } = require('../../lib/lyrics-sync');
const { evenTimes } = require('../../lib/lyrics-align');
const L = require('./state');
const { runWorkerJob } = require('./worker');
const { baseLyrics } = require('./foreign');

// ── 텍스트 가사 · 자동 싱크 · 가사 저장소 ──
// 흐름: 가사가 정해지면 activateLyrics() — 텍스트 가사(싱크 없음)는 곡 전체 길이에 같은 간격으로 놓은 1차(대략) 싱크로
// 바로 띄우고, 자동 싱크가 켜져 있으면 그 곡을 SyncEngine(lyrics-sync.js)에 올린다. 임베드·직접 재생 웹뷰 안의 오디오
// 가드(audio-guard.js)가 재생되는 소리를 16kHz로 쌓아 두면 pollCapture()가 2초마다 가져와 엔진에 넣고, 30초 창마다
// 음성 인식(whisper, 가사 워커) → 가사 후보 정렬(lyrics-align.js) 결과가 applySyncResult()로 온다.
// - 텍스트 가사: 들은 구간까지 정밀 싱크로 바뀌고(나머지는 대략), 다 들으면 'auto'.
// - 싱크 가사(DB): 소리로 곡이 맞는지 확인하고, 시각이 통째로 밀려 있으면(뮤비 인트로 등) 그만큼 옮긴다.
// - 후보가 여럿이면 소리와 맞는 쪽으로 바꾼다(다른 곡 가사는 연속 일치율 0~6%, 맞는 가사 30~85% — 실측).
// - 게스트 로컬 재생목록 곡이면 결과(가사 연결 정보·싱크)를 lyrics-store에 저장 → 다음엔 검색·인식 없이 바로.
// 음성 인식 스레드: 코어가 넉넉하면 4(IDLE 우선순위라 게임 등 전면 앱이 먼저 CPU를 가져간다) — 4스레드 창당 약 5초,
// 2스레드 약 8초(실측, 같은 PC의 Windows는 1.4배 느림)
const ASR_THREADS = os.cpus().length >= 16 ? 6 : os.cpus().length >= 12 ? 4 : os.cpus().length >= 8 ? 3 : 2;
const SYNC_CAL_MS = 250; // 정렬 시각 보정: 실측에서 정답보다 0.38초 이르게 나온다(화면은 225ms 앞서 고르므로 조금만 늦춘다)
// videoId → { candidates: [보강 전 가사], chosen, userSelected, extras, extrasMerged, doneWindows, complete, fromStore, lastSaveAt }
const syncMeta = new Map();

// ── 다른 프로그램(게임 등)을 쓰는 동안 양보 ──
// 우리 창이 하나도 포커스를 갖고 있지 않으면(= 다른 프로그램이 앞에 있음) 자동 싱크 계산을 조용히 돌린다: 음성 인식은
// 그래픽카드 대신 CPU 2스레드(IDLE), 미리 듣기는 약 3배속. 실측(RTX 4060 노트북, DJMAX 실행 중): 그래픽카드 판은 30초 창마다
// VRAM을 +817MB 올렸다 내리고 GPU 사용률 50→70%·전력 35→49W가 1초쯤 치솟는다(곡당 8~9번) — 게임 프레임이 끊기는 형태다.
// CPU 2스레드는 창당 12.5초(CPU 23초)로 느리지만 우선순위가 가장 낮아 게임이 먼저 가져가고 순간 치솟음이 없다(28초 소리를
// 12.5초에 — 재생보다는 빠르다). 화면 모드(전체 화면 여부)로 판정하지 않는다: 플로팅 가사를 게임 위에 띄우려면 게임이
// '전체 화면 창 모드'여야 하고(독점 전체 화면 위에는 다른 창이 못 뜬다) 사용자는 늘 그 모드로 한다 — 전체 화면 판정은 그
// 모드를 놓칠 수 있다(사용자 지적, v1.40.0). 앞에 있는 게 우리 창인지만 보면 어떤 모드든 맞는다. 플로팅 창은 클릭 통과·
// showInactive라 포커스를 가져가지 않는다. 대가: 앱을 뒤에 두고 다른 일을 할 때도 계산이 느려진다(그래도 재생보다는 빠르다).
function othersInFront() {
  return !BrowserWindow.getFocusedWindow();
}

// 인식·정렬 결과를 받을 곳 — lyrics/activate.js가 applySyncResult를 건다(엔진은 그보다 아래 층이라 직접 부르지 않는다)
let syncResultHandler = () => {};
function setSyncResultHandler(fn) {
  syncResultHandler = fn;
}

// 그래픽카드 음성 인식용 모델(large-v3-turbo) — 처음 그래픽카드로 돌 때 userData/models로 받는다(asr.js ensureGpuModel)
let gpuModel = null;
const syncEngine = new SyncEngine({
  runAsr: (job) => {
    const quiet = othersInFront();
    const gpu = L.settings.asrGpu && !quiet;
    if (gpu && !gpuModel) ensureGpuModel(path.join(app.getPath('userData'), 'models')).then((f) => { if (f) gpuModel = f; });
    return runWorkerJob({ type: 'asr', pcm: job.pcm, lang: job.lang, offsetMs: job.offsetMs, prompt: job.prompt, durationMs: job.durationMs, threads: quiet ? 2 : ASR_THREADS, gpu, gpuModel });
  },
  runAlign: (job) => runWorkerJob({ type: 'align', candidates: job.candidates.map((c) => ({ lines: c.lines })), heard: job.heard, durationMs: job.durationMs, heardUntil: job.heardUntil }),
  onResult: (vid, r) => syncResultHandler(vid, r),
});

// 가사의 노래 언어(원문 줄 기준) — 음성 인식 언어 지정
function lyricsLang(data) {
  const text = (data.lines || []).map((l) => String(l.text || '').split('\n')[0]).join(' ');
  if (/[぀-ヿ]/.test(text)) return 'ja';
  if (/[가-힣]/.test(text)) return 'ko';
  if (/[一-鿿]/.test(text)) return 'zh';
  return /[a-z]/i.test(text) ? 'en' : 'auto';
}

// 음성 인식에 지정할 언어 — 고른 가사 하나로 정하면, 그 가사가 틀렸을 때(일본어 곡에 설명란의 한국어 번역 가사가 뽑힘) 노래를
// 엉뚱한 언어로 받아 적어 틀린 가사와 '그럭저럭' 맞아 버리고 맞는 후보로 바꿀 길도 막힌다(실측: 설명란 번역 가사 4곡이 이 꼴).
// 후보끼리 언어가 갈리거나 고른 것이 설명란 텍스트(번역일 수 있음)면 whisper가 소리로 언어를 고르게 둔다.
function syncLang(candidates, chosen = 0) {
  const pick = candidates[chosen];
  if (!pick) return 'auto';
  const lang = lyricsLang(pick);
  if (pick.source === 'desc') return 'auto';
  return candidates.every((c) => lyricsLang(c) === lang) ? lang : 'auto';
}

// 줄 시각만 바꾼다(보강된 가사면 원본 줄도 같이)
function withTimes(data, times) {
  const set = (lines) => lines.map((l, i) => ({ ...l, time: times[i] != null ? Math.max(0, Math.round(times[i])) : l.time }));
  const out = { ...data, lines: set(data.lines) };
  if (data.baseLines && data.baseLines.length === data.lines.length) out.baseLines = set(data.baseLines);
  return out;
}

// 1차(대략) 싱크: 텍스트 가사를 곡 전체 시간에 같은 간격으로 놓는다(소리 연산 없음). 곡 길이를 알게 되면 다시 놓는다.
function prepareLyrics(data, durationMs) {
  if (!data || data.unavailable || !(data.lines || []).length) return data;
  if (data.plain || (data.origin === 'text' && data.sync && data.sync.kind === 'rough')) {
    const dur = durationMs > 0 ? durationMs : data.lines.length * 4000;
    if (!data.plain && data.roughFor === dur) return data;
    return { ...withTimes(data, evenTimes(data.lines.length, 0, dur)), plain: false, origin: 'text', roughFor: dur, sync: { kind: 'rough', progress: 0 } };
  }
  if (!data.origin) return { ...data, origin: 'synced', sync: data.sync || { kind: 'db' } };
  return data;
}

// 검색 후보 → 정렬 후보(보강 전, 표시용 꼬리표 제거)
function candidateOf(c) {
  const base = baseLyrics(c) || c;
  const { match, augmented, machineTranslated, translatedBy, fallbackNotice, augmentCache, ...rest } = base;
  return { ...rest, origin: rest.origin || (rest.plain ? 'text' : 'synced') };
}

function sameBody(a, b) {
  const fp = (x) => (x.lines || []).map((l) => String(l.text || '').split('\n')[0]).join('\n');
  return a.source === b.source && String(a.id) === String(b.id) ? true : fp(a) === fp(b);
}

module.exports = { SYNC_CAL_MS, syncMeta, syncEngine, setSyncResultHandler, othersInFront, lyricsLang, syncLang, withTimes, prepareLyrics, candidateOf, sameBody };
