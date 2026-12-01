// 외국어 가사 보강(일본어 한글 발음 · 웹 번역)과 그 캐시
const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const { hasHangul } = require('../../lib/lyrics-search');
const { translateLines: webTranslateLines } = require('../../lib/web-translate');
const L = require('./state');
const { sendLyricsToWindow } = require('./window');
const { runPronJob, scheduleLyricsWorkerStop, isLyricsWorkerRunning } = require('./worker');

// 가사 전체에서 원어를 추정한다 (영어는 보강하지 않고, 발음은 일본어만)
function detectSourceLang(lines) {
  const text = lines.map((line) => line.text).join(' ');
  if (/[ぁ-んァ-ン]/.test(text)) return 'ja';
  if (/[\u4e00-\u9fff]/.test(text)) return 'zh';
  if (/[а-яА-Я]/.test(text)) return 'ru';
  return 'en';
}

// 캐시: 곡(출처-id)별 {pron: [...], web: [...](웹 번역)}. 디렉터리 이름(mt-cache-v3)은 그대로 둔다 — 쌓아 둔 캐시를 계속 쓴다.
// (예전 내장 모델 번역의 'ko' 필드가 남은 파일도 있지만 더는 읽지 않는다. v1·v2 디렉터리는 고장 난 번역이 섞여 있어 버렸다)
function translationCachePath(data) {
  const dir = path.join(app.getPath('userData'), 'mt-cache-v3');
  return { dir, file: path.join(dir, `${data.source || 'x'}-${String(data.id || 'x').replace(/[^\w-]/g, '_')}.json`) };
}

// 의성어·추임새 줄("ラララ", "Na na na", "oh oh")은 번역하지 않는다 — 뜻이 없고 번역기가 엉뚱한 말을 만든다
function isVocalization(text) {
  const core = String(text || '').toLowerCase().replace(/[\s\p{P}\p{S}ー〜~]/gu, '');
  if (!core) return true;
  return new Set(core).size <= 3 || /^(?:la|na|oh|ah|uh|yeah|wow|woo|hey|ooh|la-|ラ|ナ|ア|オ|ウ|ラン)+$/i.test(core);
}

// 보강 전 원본 가사 (모드를 바꿔 다시 붙일 때 쓴다). 이전 보강 표시(augmented)도 지운다 — 남겨 두면 '원어만'으로
// 돌린 곡이 예전 모드 이름을 달고 있어, 그 모드로 다시 돌아왔을 때 보강이 끝난 것으로 보고 건너뛴다
function baseLyrics(data) {
  if (!data || !data.baseLines) return data;
  const { baseLines, augmented, ...rest } = data;
  return { ...rest, lines: baseLines };
}

// ── 외국어 가사 보강: 한국어가 없는 가사에 원문 아래 줄로 한글 발음(일본어)·웹 번역을 붙인다 ──
// 설정 foreignMode: pron(원어+발음) | pron+web(기본) | web | off. 영어(라틴 문자) 가사는 둘 다 하지 않는다.
// 발음은 사전 기반이라 즉시 붙는다. 웹 번역은 묶음(약 400자)마다 채워진다.
const augmentInFlight = new Set();
let translationCacheWrites = 0;
// 곡마다 세대 번호 — 표시 모드를 바꾸면 세대가 올라가 이전 작업은 화면을 건드리지 못한다
const augmentGen = new Map(); // key → number

const augmentBusy = () => augmentInFlight.size > 0;

function cancelForeignWork(key) {
  augmentGen.set(key, (augmentGen.get(key) || 0) + 1);
  for (const k of [...augmentInFlight]) if (k.startsWith(`${key}|`)) augmentInFlight.delete(k);
}

function foreignPlan(data) {
  const mode = L.settings.foreignMode;
  if (!data || data.unavailable || data.hasKorean || !(data.lines || []).length || mode === 'off') return null;
  const lang = detectSourceLang(data.lines);
  if (lang === 'en') return null;
  const parts = mode.split('+');
  const plan = { mode, lang, pron: parts.includes('pron') && lang === 'ja', web: parts.includes('web') };
  return plan.pron || plan.web ? plan : null;
}

async function augmentForeignLyrics(key, data) {
  const base = baseLyrics(data);
  const plan = foreignPlan(base);
  if (!plan) return;
  const jobKey = `${key}|${plan.mode}`;
  if (augmentInFlight.has(jobKey)) return;
  augmentInFlight.add(jobKey);
  const gen = augmentGen.get(key) || 0;
  const n = base.lines.length;
  const originals = base.lines.map((line) => String(line.text || '').split('\n')[0].trim());
  try {
    const { dir, file } = translationCachePath(base);
    let cache = { ...(base.augmentCache || {}) }; // 가사 저장본에 함께 저장된 발음·번역
    try { cache = { ...cache, ...(JSON.parse(fs.readFileSync(file, 'utf8')) || {}) }; } catch {}
    const saveCache = () => {
      try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, JSON.stringify(cache)); } catch {}
      if (++translationCacheWrites % 50 === 0) pruneTranslationCache();
    };
    let pron = plan.pron && Array.isArray(cache.pron) && cache.pron.length === n ? cache.pron : null;
    const koDone = plan.web && Array.isArray(cache.web) && cache.web.length === n;
    const ko = plan.web ? (koDone ? cache.web : new Array(n).fill('')) : null;
    let webFailed = false;
    // final: 이 모드의 보강이 끝났다는 표시(augmented = 모드). 덜 된 결과(곡이 바뀌어 취소된 번역, 실패한 웹 번역)는
    // 표시만 하고 끝났다고 적지 않는다 — 그래야 그 곡을 다시 틀 때 이어서 번역한다(예전엔 반쯤 된 번역이 그대로 남았다)
    const publish = (final) => {
      // 그새 모드를 바꿨으면(세대가 올라감) 이 작업은 화면을 건드리지 않는다 — 끈 번역이 다시 나타나지 않게
      if ((augmentGen.get(key) || 0) !== gen || L.settings.foreignMode !== plan.mode) return;
      // 그새 자동 싱크가 시각을 바꿨으면 그 시각을 쓴다(보강이 끝날 때 옛 시각으로 되돌리지 않게)
      const latest = L.cache.get(key);
      const fresh = latest && !latest.unavailable && latest.lines && latest.lines.length === n && latest.source === base.source
        && String(latest.id) === String(base.id) ? latest : null;
      const baseLines = fresh ? (fresh.baseLines || fresh.lines).map((l, i) => ({ ...base.lines[i], time: l.time })) : base.lines;
      const lines = baseLines.map((line, i) => {
        const parts = [line.text];
        if (pron && pron[i] && pron[i] !== originals[i]) parts.push(pron[i]);
        if (ko && ko[i]) parts.push(ko[i]);
        return { ...line, text: parts.join('\n') };
      });
      const next = {
        ...base, ...(fresh ? { sync: fresh.sync, origin: fresh.origin, fromStore: fresh.fromStore, plain: fresh.plain, roughFor: fresh.roughFor } : {}),
        lines, baseLines, augmented: final ? plan.mode : `${plan.mode}…`,
        // 한글 줄이 찾은 가사가 아니라 번역이면 가사 창·가사 보기에서 제목 옆에 '번역 결과'로 표시한다
        machineTranslated: !!(ko && ko.some(Boolean)),
        translatedBy: 'web',
        fallbackNotice: webFailed ? '한글 가사 없음 · 웹 번역 실패' : plan.web ? '한글 가사 없음 · 웹 번역' : '한글 가사 없음 · 발음 표기',
      };
      L.cache.set(key, next);
      if (key === L.key) { L.data = next; sendLyricsToWindow(); }
    };
    if (plan.pron && !pron) {
      try { pron = await runPronJob(originals); } catch { pron = null; }
      if (pron && pron.length === n) { cache.pron = pron; saveCache(); } else pron = null;
    }
    publish(!plan.web || koDone);
    if (plan.web && !koDone) {
      const sources = originals.map((t) => (t && !hasHangul(t) && !isVocalization(t) ? t : ''));
      // 네트워크 작업이라 CPU를 거의 안 쓰고 다른 곡의 작업과 겹쳐도 된다 (미리 찾기에서도 돌린다)
      const { ko: out, complete } = await webTranslateLines(sources, (partial) => {
        partial.forEach((text, i) => { if (text) ko[i] = text; });
        publish(false);
      });
      if ((augmentGen.get(key) || 0) !== gen) return;
      out.forEach((text, i) => { if (text) ko[i] = text; });
      webFailed = !complete && !ko.some(Boolean);
      if (complete) { cache.web = ko; saveCache(); }
      publish(complete);
    }
  } catch {} finally {
    augmentInFlight.delete(jobKey);
    if (augmentInFlight.size === 0 && isLyricsWorkerRunning()) scheduleLyricsWorkerStop();
  }
}

// 표시 모드를 바꾸면 지금 곡에 바로 다시 적용한다 (원어만으로 돌아가는 경우 포함)
function reapplyForeignMode() {
  if (!L.key || !L.data || L.data.unavailable) return;
  cancelForeignWork(L.key); // 이전 작업의 화면 갱신 차단
  const base = baseLyrics(L.data);
  if (base !== L.data) {
    L.data = base;
    L.cache.set(L.key, base);
    sendLyricsToWindow();
  }
  augmentForeignLyrics(L.key, base);
}

// 지금 곡의 발음·번역이 덜 붙어 있으면(웹 번역이 일시 실패·일부만 됨, 다른 경로가 보강 전 가사로 바꿔 놓음) 스스로 다시 붙인다.
// 예전엔 그 곡을 떠났다 돌아와야 다시 시도돼, "번역이 끝났는데 원어만 뜬다 → 다른 곡 갔다 오면 붙는다"(사용자 보고)였다.
// 진행 중인 보강이 있으면 기다리고, 실패가 반복되면 8초 → 20초 → 60초 간격으로 최대 4번까지만(오프라인에서 계속 두드리지 않게).
const augmentRetry = new Map(); // key → { at, tries }
const AUGMENT_RETRY_GAPS = [8000, 20000, 60000, 60000];

function ensureAugmented() {
  if (!L.key || !L.data || L.data.unavailable) return;
  const mode = L.settings.foreignMode;
  if (L.data.augmented === mode) { augmentRetry.delete(L.key); return; }
  if (augmentInFlight.has(`${L.key}|${mode}`) || !foreignPlan(baseLyrics(L.data))) return;
  const now = Date.now();
  const st = augmentRetry.get(L.key) || { at: now + 3000, tries: 0 }; // 처음 본 순간엔 3초 여유(막 시작한 보강이 곧 붙는다)
  if (!augmentRetry.has(L.key)) augmentRetry.set(L.key, st);
  if (now < st.at || st.tries >= AUGMENT_RETRY_GAPS.length) return;
  st.at = now + AUGMENT_RETRY_GAPS[st.tries];
  st.tries += 1;
  augmentForeignLyrics(L.key, L.data);
}

// 번역 캐시(mt-cache-v3)는 곡마다 파일이 하나씩 쌓인다 — 오래된 것부터 400개만 남긴다(용량이 계속 늘지 않게)
function pruneTranslationCache() {
  try {
    const dir = path.join(app.getPath('userData'), 'mt-cache-v3');
    const files = fs.readdirSync(dir).map((name) => {
      const file = path.join(dir, name);
      return { file, mtime: fs.statSync(file).mtimeMs };
    }).sort((a, b) => b.mtime - a.mtime);
    for (const f of files.slice(400)) { try { fs.unlinkSync(f.file); } catch {} }
  } catch {}
}

module.exports = { baseLyrics, foreignPlan, augmentForeignLyrics, reapplyForeignMode, ensureAugmented, augmentBusy, pruneTranslationCache };
