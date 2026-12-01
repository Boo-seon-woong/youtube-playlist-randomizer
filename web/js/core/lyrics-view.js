// ── 가사 보기: 영상 위 오버레이 ──
// main이 찾은 현재 곡 가사(lyrics:data)를 오른쪽에 전부 나열하고, 진행 위치를 보간해
// 현재 블록을 세로 중앙에 맞춰 부드럽게 이동시킨다. 멀어질수록 흐리고 옅게.
// 오버레이는 pointer-events: none이라 영상 조작을 가리지 않는다 (몰입 모드의 곡 정보 컨트롤만 예외).
import { emit } from './events.js';
import { lyricsPublishedState, lyricsProgressNow } from './now-playing.js';
import { prevTrack, nextTrack, togglePlayback } from './queue.js';
import { lyricsSettings } from './lyrics-settings.js';
import { setText, formatClock } from '../ui/dom.js';

// 가사 보기(영상 위 가사)의 글꼴·크기 — settings.json의 lyricsView에 저장
const LYRIC_FONT_STACKS = {
  default: '"Pretendard", "Segoe UI", sans-serif',
  'noto-sans': '"Noto Sans KR", "Pretendard", sans-serif',
  'noto-serif': '"Noto Serif KR", "Batang", serif',
  'nanum-myeongjo': '"Nanum Myeongjo", "Batang", serif',
  'gowun-batang': '"Gowun Batang", "Batang", serif',
  'gowun-dodum': '"Gowun Dodum", "Pretendard", sans-serif',
  'ibm-plex': '"IBM Plex Sans KR", "Segoe UI", sans-serif',
};
const DEFAULT_LYRICS_VIEW = { scale: 100 };
export let lyricsView = { ...DEFAULT_LYRICS_VIEW };

export function applyLyricsView(next) {
  lyricsView = { scale: Math.max(60, Math.min(180, Number(next && next.scale) || 100)) };
  document.documentElement.style.setProperty('--lv-scale', String(lyricsView.scale / 100));
  emit('lyrics-view');
}

// 글꼴은 플로팅 가사 창 설정(fontFamily) 하나를 가사 보기에도 같이 쓴다
export function applyLyricsFont(fontFamily) {
  document.documentElement.style.setProperty('--lv-font', LYRIC_FONT_STACKS[fontFamily] || LYRIC_FONT_STACKS.default);
}

const lyricsViewEl = document.getElementById('lyrics-overlay');
const lyricsViewport = document.getElementById('lyrics-overlay-viewport');
const lyricsViewList = document.getElementById('lyrics-overlay-list');
const lyricsViewMsg = document.getElementById('lyrics-overlay-msg');
const lyricsViewBtn = document.getElementById('lyrics-view-btn');
const loThumb = document.getElementById('lo-thumb');
const loTitle = document.getElementById('lo-title');
const loArtist = document.getElementById('lo-artist');
const loTrBadge = document.getElementById('lo-tr-badge');
const npTrBadge = document.getElementById('np-tr-badge');
const loPause = document.getElementById('lo-pause');
const loTime = document.getElementById('lo-time');
export let lyricsViewOn = false;
let lyricsViewData = null; // { lines: [{time, text}], source, language, unavailable }
let lyricsViewIndex = -2;
let lyricsViewTimer = null;
let lyricsViewOffset = 0; // 곡별 가사 싱크 보정(ms) — 플로팅 창과 같은 값 (main이 Alt+A/D로 바꾼다)

// 싱크 없는 가사(본문만): 현재 줄 강조 없이 전부 나열하고 마우스 휠로 스크롤한다
let lyricsPlainScroll = 0;

function lyricsViewIsPlain() {
  return !!(lyricsViewData && lyricsViewData.plain && lyricsViewData.lines && lyricsViewData.lines.length);
}

function applyPlainScroll() {
  const top = lyricsViewport.clientHeight * 0.18;
  const min = Math.min(top, lyricsViewport.clientHeight * 0.5 - lyricsViewList.offsetHeight);
  lyricsPlainScroll = Math.max(min, Math.min(top, lyricsPlainScroll));
  lyricsViewList.style.transform = `translateY(${Math.round(lyricsPlainScroll)}px)`;
}

function renderLyricsView() {
  lyricsViewList.replaceChildren();
  lyricsViewList.style.transform = '';
  lyricsViewIndex = -2;
  const plain = lyricsViewIsPlain();
  lyricsViewEl.toggleAttribute('data-plain', plain);
  const lines = (lyricsViewData && lyricsViewData.lines) || [];
  for (const line of lines) {
    const li = document.createElement('li');
    const parts = String(line.text).split('\n');
    // 영어가 아닌 외국어 원문에 발음·번역 줄이 딸리면 원문을 작게(사용자 요청 — 플로팅 창과 같은 규칙)
    const foreign = parts.length > 1 && /[\u3040-\u30ff\u4e00-\u9fff\u0400-\u04ff\u0e00-\u0e7f]/.test(parts[0]) && !/[\uac00-\ud7a3]/.test(parts[0]);
    li.className = foreign ? 'lo-block far foreign' : 'lo-block far';
    li.dataset.foreign = foreign ? '1' : '';
    parts.forEach((part, i) => {
      const el = document.createElement('div');
      el.className = i === 0 ? 'lo-main' : 'lo-sub';
      el.textContent = part;
      li.append(el);
    });
    lyricsViewList.append(li);
  }
  let msg = '';
  if (!lyricsPublishedState.id) msg = '재생 중인 곡이 없습니다';
  else if (!lyricsViewData) msg = '가사를 찾는 중…';
  else if (lyricsViewData.connecting) msg = '가사 연결 중…';
  else if (lyricsViewData.unavailable || lines.length === 0) msg = '가사를 찾지 못했습니다';
  lyricsViewMsg.textContent = msg;
  lyricsViewMsg.hidden = !msg;
  fitLyricLines();
  if (plain) {
    for (const li of lyricsViewList.children) li.className = `lo-block plain${li.dataset.foreign ? ' foreign' : ''}`;
    lyricsPlainScroll = lyricsViewport.clientHeight * 0.18;
    applyPlainScroll();
  }
  tickLyricsView(true);
}

// 한 줄은 한 줄로(가로 약 80%까지) — 그래도 넘치는 긴 줄은 그 줄만 글씨를 줄여 맞춘다(말줄임으로 글자를 잃지 않게)
export function fitLyricLines() {
  const els = [...lyricsViewList.querySelectorAll('.lo-main, .lo-sub')];
  for (const el of els) el.style.fontSize = '';
  // 읽기를 모두 끝낸 뒤 쓴다(읽기·쓰기를 번갈아 하면 줄마다 레이아웃을 다시 계산한다)
  const fixes = els.map((el) => (el.clientWidth && el.scrollWidth - el.clientWidth > 1
    ? [el, parseFloat(getComputedStyle(el).fontSize) * el.clientWidth / el.scrollWidth] : null)).filter(Boolean);
  for (const [el, size] of fixes) el.style.fontSize = `${Math.max(10, Math.floor(size * 10) / 10)}px`;
}

function tickLyricsView(force) {
  // 영상 레이어가 접혀 있으면(지금 재생 화면이 아님) 그리지 않는다 — 다시 보이면 뷰포트 크기 변화(ResizeObserver)가 바로 다시 그린다
  if (document.body.classList.contains('video-hidden')) return;
  const s = lyricsPublishedState;
  setText(loTitle, s.title || '');
  setText(loArtist, s.artist || '');
  if (loThumb.dataset.src !== (s.coverUrl || '')) {
    loThumb.dataset.src = s.coverUrl || '';
    loThumb.src = s.coverUrl || '';
  }
  setText(loTime, `${formatClock(lyricsProgressNow())} / ${formatClock(s.duration)}`);
  loPause.classList.toggle('paused', s.status !== 'playing');

  const blocks = lyricsViewList.children;
  if (blocks.length === 0 || lyricsViewIsPlain()) return; // 싱크 없는 가사는 휠로만 움직인다
  const progress = lyricsProgressNow();
  const lines = lyricsViewData.lines;
  let index = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].time <= progress + 225 + lyricsViewOffset) index = i; // 곡별 싱크 보정(Alt+A/D)
    else break;
  }
  if (index === lyricsViewIndex && !force) return;
  lyricsViewIndex = index;
  const center = Math.max(index, 0);
  for (let i = 0; i < blocks.length; i++) {
    const d = Math.abs(i - center);
    blocks[i].className = `lo-block ${i === index ? 'current' : d <= 1 ? 'd1' : d === 2 ? 'd2' : d === 3 ? 'd3' : 'far'}${blocks[i].dataset.foreign ? ' foreign' : ''}`;
  }
  const target = blocks[center];
  const y = lyricsViewport.clientHeight / 2 - target.offsetTop - target.offsetHeight / 2;
  lyricsViewList.style.transform = `translateY(${Math.round(y)}px)`;
}

// 한글 가사를 못 찾아 번역으로 채운 가사면 가사 보기에서 제목 옆에 '번역 결과'를 단다
// (몰입 모드는 왼쪽 아래 곡 정보의 제목 옆, 평소엔 하단 재생 바 제목 아래 — 가사 보기를 연 동안만)
function updateTranslatedBadges() {
  const d = lyricsViewData;
  const on = !!(d && d.machineTranslated);
  const tip = !on ? '' : d.translatedBy === 'web' ? '한글 가사를 찾지 못해 웹 번역(Bing·구글)으로 옮긴 가사입니다'
    : '한글 가사를 찾지 못해 내장 모델로 번역한 가사입니다';
  loTrBadge.hidden = !on;
  loTrBadge.title = tip;
  npTrBadge.hidden = !(on && lyricsViewOn);
  npTrBadge.title = tip;
}

// ── 가사 정보 표시: 출처·시간 맞춤(싱크)·번역·저장 여부를 플레이어 왼쪽 위에 작게 ──
// 커서가 그 근처(왼쪽 위 구석)에서 움직일 때만 잠깐 보인다 — 화면 아무 데서나 마우스를 움직일 때마다 뜨면 거슬린다(사용자 지적).
// 항목마다 이름표(가사·시간 맞춤·번역·저장)를 붙여 무슨 뜻인지 바로 읽히게 한다. 플로팅 창에는 띄우지 않는다(사용자 명세).
const lyricsKindEl = document.getElementById('lyrics-kind');
let lyricsKindTimer = null;
export const LYRIC_SOURCE_LABELS = { alsong: '알송', lrclib: 'LRCLIB', netease: 'NetEase', bugs: 'Bugs', utaten: 'utaten', genius: 'Genius', uta5: 'uta5', desc: '영상 설명란', user: '직접 입력' };
const LYRICS_KIND_ZONE = { w: 340, h: 160 }; // 이 구석 안에서 커서가 움직일 때만 보인다

// 반환: [[이름표, 내용], …] (곡이 없으면 null)
function lyricsKindRows(d) {
  if (!lyricsPublishedState.id) return null;
  if (!d) return [['가사', '찾는 중… (가사 사이트 검색)']];
  if (d.connecting) return [['가사', '연결 중… (저장해 둔 가사 정보로 바로 불러오는 중)']];
  if (d.unavailable) return [['가사', d.deleted ? '삭제함' : d.mismatch ? '소리와 맞는 가사를 찾지 못함' : '찾지 못함']];
  const src = LYRIC_SOURCE_LABELS[d.source] || d.source || '';
  const kind = d.timeline ? '설명란 곡 목록(타임라인)' : d.origin === 'text' || d.plain ? '텍스트 가사 — 시각 정보 없음' : '싱크 가사 — 줄마다 시각 있음';
  const firstLines = (d.baseLines || d.lines || []).map((l) => String(l.text || '').split('\n')[0]).join(' ');
  let tr;
  if (d.machineTranslated) tr = d.translatedBy === 'web' ? '웹 번역(Bing·구글)으로 옮김' : '내장 모델로 번역';
  else if (/[가-힣]/.test(firstLines)) tr = '한국어 가사 (번역 불필요)';
  else if (d.hasKorean) tr = '가사에 한국어 번역이 들어 있음';
  else if (String(d.augmented || '').startsWith('pron')) tr = '번역 없음 · 한글 발음만 붙임';
  else tr = '번역 없음';
  const s = d.sync || {};
  const pct = Math.round((s.progress || 0) * 100);
  let sync;
  switch (s.kind) {
    case 'timeline': sync = '설명란에 적힌 시각 그대로'; break;
    case 'rough': sync = lyricsSettings.autoSync ? '대략(같은 간격) — 소리를 들어 맞추는 중' : '대략(같은 간격으로 배치)'; break;
    case 'auto-partial': sync = `소리를 들어 맞추는 중 ${pct}%`; break;
    case 'auto': sync = s.replacedDb ? '소리로 맞춤 완료 (원래 시각이 어긋나 교체)' : '소리로 맞춤 완료'; break;
    case 'db-shifted': sync = `원래 시각을 소리에 맞춰 ${s.shiftMs > 0 ? '+' : ''}${((s.shiftMs || 0) / 1000).toFixed(1)}초 옮김`; break;
    case 'db-verified': sync = '원래 시각 · 소리로 확인함'; break;
    default: sync = s.verdict === 'mismatch' ? '원래 시각 · 소리와 다를 수 있음' : '원래 시각 (아직 소리로 확인 전)';
  }
  const rows = [['가사', `${kind}${src ? ` · 출처 ${src}` : ''}`], ['시간 맞춤', sync], ['번역', tr]];
  if (d.fromStore) rows.push(['저장', '이 PC에 연결 정보가 있어 검색 없이 불러옴']);
  return rows;
}

function paintLyricsKind() {
  const rows = lyricsKindRows(lyricsViewData);
  lyricsKindEl.replaceChildren(...(rows || []).map(([label, value]) => {
    const row = document.createElement('div');
    row.className = 'lk-row';
    const l = document.createElement('span');
    l.className = 'lk-label';
    l.textContent = label;
    const v = document.createElement('span');
    v.textContent = value;
    row.append(l, v);
    return row;
  }));
  return !!rows;
}

// e: 창 기준 좌표 { clientX, clientY } (마우스 이벤트 또는 몰입 모드의 커서 폴링)
export function pokeLyricsKind(e) {
  const r = lyricsKindEl.parentElement.getBoundingClientRect();
  const x = e.clientX - r.left;
  const y = e.clientY - r.top;
  if (x < 0 || y < 0 || x > LYRICS_KIND_ZONE.w || y > LYRICS_KIND_ZONE.h) return;
  if (!paintLyricsKind()) return;
  lyricsKindEl.classList.add('show');
  clearTimeout(lyricsKindTimer);
  lyricsKindTimer = setTimeout(() => lyricsKindEl.classList.remove('show'), 1800);
}

export function setLyricsView(flag) {
  lyricsViewOn = flag;
  lyricsViewEl.hidden = !flag;
  lyricsViewBtn.classList.toggle('active', flag);
  clearInterval(lyricsViewTimer);
  updateTranslatedBadges();
  if (!flag) return;
  renderLyricsView();
  lyricsViewTimer = setInterval(() => tickLyricsView(false), 100);
}

export function initLyricsView() {
  window.lyricsOverlay.onOffset((ms) => {
    lyricsViewOffset = Number(ms) || 0;
    if (lyricsViewOn) tickLyricsView(true);
  });
  window.lyricsOverlay.getOffset().then((ms) => { lyricsViewOffset = Number(ms) || 0; }).catch(() => {});

  lyricsViewport.addEventListener('wheel', (e) => {
    if (!lyricsViewIsPlain()) return;
    e.preventDefault();
    lyricsPlainScroll -= e.deltaY;
    applyPlainScroll();
  }, { passive: false });

  document.addEventListener('mousemove', pokeLyricsKind);

  new ResizeObserver(() => { if (lyricsViewOn) { fitLyricLines(); tickLyricsView(true); } }).observe(lyricsViewport);
  window.lyricsOverlay.onData((data) => {
    lyricsViewData = data;
    updateTranslatedBadges();
    if (lyricsKindEl.classList.contains('show')) paintLyricsKind();
    if (lyricsViewOn) renderLyricsView();
  });
  window.lyrics.getData().then((data) => {
    lyricsViewData = data;
    updateTranslatedBadges();
    if (lyricsViewOn) renderLyricsView();
  }).catch(() => {});
  document.getElementById('lo-prev').addEventListener('click', prevTrack);
  document.getElementById('lo-next').addEventListener('click', nextTrack);
  loPause.addEventListener('click', togglePlayback);
}
