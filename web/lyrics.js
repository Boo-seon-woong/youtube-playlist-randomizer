let playback = { id: '', title: '', artist: '', status: 'idle', progress: 0, duration: 0, coverUrl: '', volume: 100 };
let lyricData = null;
let lyricsSettings = {
  width: 760, height: 240, backgroundOpacity: 94, uiOpacity: 100, fontSize: 16,
  showProgressBar: true, showPlaybackControls: true,
  showPreviousButton: true, showPauseButton: true, showNextButton: true, showVolumeButton: true, showLyrics: true, machineTranslate: true, foreignMode: 'pron',
  showTrackInfo: true, coverMode: 'video', videoFit: 'cover', lyricsBackdrop: 'chips', fontFamily: 'default', showStatus: true, alwaysOnTop: true, clickThrough: false,
};

// 가사 글꼴 후보 (main의 LYRIC_FONTS와 같은 키) — 웹폰트가 안 받아지면 시스템 글꼴로 대체
const LYRIC_FONT_STACKS = {
  default: '"Pretendard", "Segoe UI", sans-serif',
  'noto-sans': '"Noto Sans KR", "Pretendard", sans-serif',
  'noto-serif': '"Noto Serif KR", "Batang", serif',
  'nanum-myeongjo': '"Nanum Myeongjo", "Batang", serif',
  'gowun-batang': '"Gowun Batang", "Batang", serif',
  'gowun-dodum': '"Gowun Dodum", "Pretendard", sans-serif',
  'ibm-plex': '"IBM Plex Sans KR", "Segoe UI", sans-serif',
};
let receivedAt = performance.now();
let panelMode = '';
let volumeDragging = false; // 슬라이더를 잡고 있는 동안은 메인에서 오는 볼륨 값으로 덮어쓰지 않는다
let draggingWindow = false; // 앨범/영상 박스를 잡고 창을 옮기는 중

const card = document.getElementById('lyrics-card');
const sideEl = document.getElementById('lyrics-side');
const coverBox = document.getElementById('lyrics-cover-box');
const cover = document.getElementById('lyrics-cover');
const videoWrap = document.getElementById('lyrics-video-wrap');
const title = document.getElementById('lyrics-title');
const artist = document.getElementById('lyrics-artist');
const trBadge = document.getElementById('lyrics-tr-badge');
const linesEl = document.getElementById('lyrics-lines');
const linesWrap = document.getElementById('lyrics-lines-wrap');
const footEl = document.getElementById('lyrics-foot');
const gripEl = document.getElementById('lyrics-grip');
const restoreCover = document.getElementById('lyrics-restore-cover');
const restoreLines = document.getElementById('lyrics-restore-lines');
const trackRow = document.getElementById('lyrics-track');
const progressRow = document.getElementById('lyrics-progress-row');
const progressTrack = document.getElementById('lyrics-progress-track');
const elapsedEl = document.getElementById('lyrics-elapsed');
const durationEl = document.getElementById('lyrics-duration');
const progressFill = document.getElementById('lyrics-progress-fill');
const playbackControls = document.getElementById('lyrics-playback-controls');
const previousButton = document.getElementById('lyrics-previous');
const pauseButton = document.getElementById('lyrics-pause');
const pauseIcon = pauseButton.querySelector('.i-pause');
const playIcon = pauseButton.querySelector('.i-play');
const nextButton = document.getElementById('lyrics-next');
const volumeButton = document.getElementById('lyrics-volume');
const volumePop = document.getElementById('lyrics-volume-pop');
const volumeSlider = document.getElementById('lyrics-volume-slider');
const volumeValue = document.getElementById('lyrics-volume-value');
const searchPanel = document.getElementById('lyrics-search-panel');
const searchForm = document.getElementById('lyrics-search-form');
const searchTitle = document.getElementById('lyrics-search-title');
const searchArtist = document.getElementById('lyrics-search-artist');
const searchStatus = document.getElementById('lyrics-search-status');
const searchResults = document.getElementById('lyrics-search-results');

// 단축키(Alt+Y)로 잠금이 바뀐 것을 창에서 바로 알 수 있게 잠깐 띄우는 알림
let lockStateKnown = false;
let flashTimer = null;

function flashMessage(text) {
  const el = document.getElementById('lyrics-flash');
  el.textContent = text;
  el.hidden = false;
  el.classList.remove('fade'); // 갱신 중에는 계속 또렷하게 — 페이드는 마지막 갱신 1.3초 뒤에만
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => {
    el.classList.add('fade');
    flashTimer = setTimeout(() => { el.hidden = true; el.classList.remove('fade'); }, 320);
  }, 1300);
}

function applyLyricsSettings(next) {
  const wasLocked = lyricsSettings.clickThrough;
  lyricsSettings = { ...lyricsSettings, ...(next || {}) };
  if (lockStateKnown && lyricsSettings.clickThrough !== wasLocked) {
    flashMessage(lyricsSettings.clickThrough ? '🔒 클릭 비활성화' : '🔓 클릭 활성화 · 영상·가사를 누르면 끄기 · 꺼 둔 것은 오른쪽 위에서 켜기');
  }
  if (lyricsSettings.clickThrough) document.body.classList.remove('hover'); // 잠기면 마우스가 안 들어와 leave도 안 온다
  lockStateKnown = true;
  const opacity = Math.max(0, Math.min(100, Number(lyricsSettings.backgroundOpacity) || 0)) / 100;
  document.documentElement.style.setProperty('--lyrics-bg', `rgba(24, 25, 31, ${opacity})`);
  document.documentElement.style.setProperty('--lyrics-bg-2', `rgba(24, 25, 31, ${Math.max(0, opacity * 0.85)})`);
  document.documentElement.style.setProperty('--ui-opacity', String(Math.max(0, Math.min(100, Number(lyricsSettings.uiOpacity) || 0)) / 100));
  document.documentElement.style.setProperty('--lyrics-font-size', `${lyricsSettings.fontSize}px`);
  document.documentElement.style.setProperty('--lyrics-font', LYRIC_FONT_STACKS[lyricsSettings.fontFamily] || LYRIC_FONT_STACKS.default);
  progressRow.hidden = !lyricsSettings.showProgressBar;
  previousButton.hidden = !lyricsSettings.showPreviousButton;
  pauseButton.hidden = !lyricsSettings.showPauseButton;
  nextButton.hidden = !lyricsSettings.showNextButton;
  volumeButton.hidden = !lyricsSettings.showVolumeButton;
  playbackControls.hidden = !lyricsSettings.showPlaybackControls
    || (previousButton.hidden && pauseButton.hidden && nextButton.hidden && volumeButton.hidden);
  if (volumeButton.hidden || playbackControls.hidden) closeVolumePop();
  // 왼쪽 사각형을 끄면 한 열로 쌓는다: 재생바·컨트롤을 가사 아래 줄로 옮겨, 재생바는 좌하단·제목은
  // 우상단에 따로 떨어지던 배치를 없앤다. 사각형을 다시 켜면 왼쪽 열로 되돌린다.
  const stacked = lyricsSettings.coverMode === 'none';
  document.body.classList.toggle('stacked', stacked);
  if (stacked) footEl.append(progressRow, playbackControls, volumePop);
  else sideEl.append(progressRow, playbackControls, volumePop); // coverBox 뒤로 원래 순서대로
  // 가사를 꺼도 곡 정보(제목·아티스트)는 남는다 — 남은 요소는 세로 가운데로 모은다(no-lines)
  const trackEl = document.getElementById('lyrics-track');
  trackEl.hidden = !lyricsSettings.showTrackInfo;
  linesWrap.hidden = !lyricsSettings.showLyrics;
  document.body.classList.toggle('backdrop-panel', lyricsSettings.lyricsBackdrop === 'panel');
  restoreCover.hidden = lyricsSettings.coverMode !== 'none';
  restoreLines.hidden = lyricsSettings.showLyrics;
  document.body.classList.toggle('no-lines', linesWrap.hidden);
  const footEmpty = !stacked || (progressRow.hidden && playbackControls.hidden);
  document.getElementById('lyrics-body').hidden = trackEl.hidden && linesWrap.hidden && footEmpty;
  // 잠금(클릭 통과) 중에는 눌리지 않는 버튼을 아예 감춰 눌러도 되는 것처럼 보이지 않게 한다
  document.body.classList.toggle('locked', !!lyricsSettings.clickThrough);
  // 왼쪽 열: 사각형(앨범/영상)은 창 높이에서 여백·재생바·컨트롤 높이를 뺀 크기 (예시 디자인처럼 세로를 꽉 채움)
  // — 창 크기 제한을 넓히면서 고정 상한(220) 대신 가로의 절반까지로 묶는다(가사 자리를 남기게)
  // 잠금 중엔 컨트롤이 빠지고 재생바가 얇은 선(6px)이 되니 그만큼 사각형이 커진다(lyrics.css body.locked)
  const locked = !!lyricsSettings.clickThrough;
  const coverSize = Math.max(32, Math.min(Math.round(lyricsSettings.width / 2),
    lyricsSettings.height - 16 - (progressRow.hidden ? 0 : locked ? 12 : 22) - (playbackControls.hidden || locked ? 0 : 34)));
  document.documentElement.style.setProperty('--cover-size', `${coverSize}px`);
  coverBox.hidden = lyricsSettings.coverMode === 'none';
  sideEl.hidden = stacked || (coverBox.hidden && progressRow.hidden && playbackControls.hidden);
  linesKey = ''; // 줄 수(글씨 크기·창 높이)가 바뀌었을 수 있으니 가사 줄을 다시 그린다
  ensureMiniVideo();
  render();
}

function openPanel(mode) {
  panelMode = mode;
  card.hidden = true;
  searchPanel.hidden = mode !== 'search';
}

function currentProgress() {
  if (playback.status !== 'playing') return playback.progress;
  return Math.min(playback.duration || Infinity, playback.progress + performance.now() - receivedAt);
}

// 곡별 가사 싱크 보정(ms, Alt+A/D) — 양수면 가사가 그만큼 빨리 넘어간다
let lyricsOffset = 0;

function currentIndex(progress) {
  if (!lyricData || !lyricData.lines || lyricData.lines.length === 0) return -1;
  let index = -1;
  for (let i = 0; i < lyricData.lines.length; i += 1) {
    if (lyricData.lines[i].time <= progress + 225 + lyricsOffset) index = i;
    else break;
  }
  return index;
}

function formatTime(ms) {
  const total = Math.max(0, Math.floor(Number(ms) / 1000) || 0);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

// 한 블록 = 같은 시각의 줄 묶음(원문·발음·번역). 줄마다 칩 배경을 두른다.
// 영어가 아닌 외국어 원문(가나·한자·키릴 등, 한글 없음)에 발음·번역 줄이 딸린 블록은 원문을 작게 — 읽는 건 발음·번역이다(사용자 요청)
const FOREIGN_RE = /[\u3040-\u30ff\u4e00-\u9fff\u0400-\u04ff\u0e00-\u0e7f]/;
function lineElement(line, className) {
  const el = document.createElement('div');
  const parts = line ? String(line.text).split('\n') : ['♪'];
  const foreign = parts.length > 1 && FOREIGN_RE.test(parts[0]) && !/[\uac00-\ud7a3]/.test(parts[0]);
  el.className = `lyric-block ${className}${line ? '' : ' empty'}${foreign ? ' foreign' : ''}`;
  parts.forEach((text, i) => {
    const chip = document.createElement('span');
    chip.className = i === 0 && foreign ? 'lyric-chip orig' : 'lyric-chip';
    chip.textContent = text;
    el.append(chip);
  });
  return el;
}

// ── 영상 작게 표시: 메인 창과 같은 곡을 음소거로 따라가는 미러 임베드 ──
// 메인 창의 영상은 교차 출처 iframe/webview 안에 있어 프레임을 가져올 수 없으므로 두 번째 임베드를 쓴다.
// 임베드가 차단된 곡(에러 150 등)은 앨범 이미지로 되돌린다.
let mini = null;
let miniReady = false;
let miniId = '';
let miniApiLoading = false;
let miniLastError = null;
const miniBlocked = new Set();

function ensureMiniVideo() {
  if (lyricsSettings.coverMode !== 'video') {
    if (mini) {
      try { mini.destroy(); } catch {}
      mini = null;
      miniReady = false;
      miniId = '';
      const holder = document.createElement('div');
      holder.id = 'lyrics-video';
      videoWrap.prepend(holder);
    }
    return;
  }
  if (mini || miniApiLoading) return;
  if (!window.YT || !window.YT.Player) {
    miniApiLoading = true;
    window.onYouTubeIframeAPIReady = () => { miniApiLoading = false; ensureMiniVideo(); };
    const script = document.createElement('script');
    script.src = 'https://www.youtube.com/iframe_api';
    document.head.append(script);
    return;
  }
  mini = new YT.Player('lyrics-video', {
    width: '100%',
    height: '100%',
    playerVars: { controls: 0, disablekb: 1, fs: 0, rel: 0, mute: 1, playsinline: 1, iv_load_policy: 3, cc_load_policy: 0, modestbranding: 1, origin: location.origin },
    events: {
      onReady: () => {
        miniReady = true;
        try { mini.mute(); mini.setVolume(0); } catch {}
        try { window.appinfo.refreshEmbedChrome(); } catch {} // 유튜브 자체 UI 제거 (메인 창과 동일 처리)
      },
      onError: (event) => {
        miniLastError = event && event.data;
        if (miniId) miniBlocked.add(miniId);
        miniId = '';
        try { mini.stopVideo(); } catch {}
      },
    },
  });
}

function miniLive() {
  return !!(mini && miniReady && playback.id && miniId === playback.id && !miniBlocked.has(playback.id));
}

// 창이 숨겨진 동안(Alt+3)은 미러를 멈춘다 — 보이지 않는 영상을 계속 디코딩·합성하지 않게. 다시 보이면 지금 위치에서 다시 띄운다.
let windowShown = true;
window.lyricsOverlay.onVisible((flag) => {
  windowShown = !!flag;
  syncMiniVideo();
  render();
});

function syncMiniVideo() {
  if (!mini || !miniReady) return;
  const id = playback.id;
  if (!id || miniBlocked.has(id) || playback.status === 'idle' || !windowShown) {
    if (miniId) { miniId = ''; try { mini.stopVideo(); } catch {} }
    return;
  }
  const target = currentProgress() / 1000;
  if (miniId !== id) {
    miniId = id;
    try { mini.loadVideoById({ videoId: id, startSeconds: target }); mini.mute(); } catch {}
    try { window.appinfo.refreshEmbedChrome(); } catch {} // 곡이 바뀔 때도 다시 심는다
    return;
  }
  let state = -1;
  let time = 0;
  try { state = mini.getPlayerState(); time = mini.getCurrentTime(); } catch {}
  const drifted = Math.abs(time - target) > 1.2;
  if (playback.status === 'playing') {
    if (drifted) try { mini.seekTo(target, true); } catch {}
    if (state !== YT.PlayerState.PLAYING && state !== YT.PlayerState.BUFFERING) try { mini.playVideo(); } catch {}
  } else {
    if (state === YT.PlayerState.PLAYING) try { mini.pauseVideo(); } catch {}
    if (drifted) try { mini.seekTo(target, true); } catch {}
  }
}

function translatedTip(data) {
  if (!data || !data.machineTranslated) return '';
  return '한글 가사를 찾지 못해 웹 번역(Bing·구글)으로 옮긴 가사입니다';
}

// 같은 값은 다시 쓰지 않는다 — 같은 글자·속성이라도 다시 쓰면 레이아웃·다시 그리기가 일어난다
function setText(el, text) { if (el.textContent !== text) el.textContent = text; }
function setHidden(el, flag) { if (el.hidden !== flag) el.hidden = flag; }
function setTitle(el, text) { if (el.title !== text) el.title = text; }
let progressWidth = '';

function render() {
  // 가사를 찾았으면 유튜브 제목 대신 가사 DB의 곡명·아티스트를 보여준다.
  // 단, 지금 표시 중인 유튜브 제목이 한글인데 DB 제목이 원어라면 한글 쪽을 유지한다
  // (한글로 잘 뜨다가 가사가 매칭되는 순간 원어로 바뀌던 문제).
  const ko = (t) => /[가-힣]/.test(String(t || ''));
  const matched = lyricData && !lyricData.unavailable && lyricData.title;
  const useDbTitle = matched && (ko(lyricData.title) || !ko(playback.title));
  setText(title, useDbTitle ? lyricData.title : (playback.title || ''));
  setText(artist, matched && (ko(lyricData.artist) || !ko(playback.artist))
    ? (lyricData.artist || playback.artist || '') : (playback.artist || ''));
  // 한글 가사를 못 찾아 번역으로 채운 경우 — 찾은 가사로 오해하지 않게 제목 옆에 표시
  setHidden(trBadge, !(lyricData && lyricData.machineTranslated));
  setTitle(trBadge, translatedTip(lyricData));
  if (cover.dataset.src !== (playback.coverUrl || '')) {
    cover.dataset.src = playback.coverUrl || '';
    cover.src = playback.coverUrl || '';
  }
  const live = miniLive();
  setHidden(videoWrap, !live);
  setHidden(cover, !playback.coverUrl || lyricsSettings.coverMode === 'none' || live);
  card.classList.toggle('paused', playback.status === 'paused');
  const progress = currentProgress();
  setText(elapsedEl, formatTime(progress));
  setText(durationEl, formatTime(playback.duration));
  // 재생바는 경과 시간 글자와 같이 1초 단위로 움직인다(창 폭에서 1초는 1px 안팎) — 상태가 올 때마다(250ms) 다시 그리지 않게
  const shown = Math.floor(progress / 1000) * 1000;
  const width = playback.duration > 0 ? `${Math.min(100, Math.max(0, shown / playback.duration * 100)).toFixed(2)}%` : '0%';
  if (width !== progressWidth) { progressWidth = width; progressFill.style.width = width; }
  // SVG 요소엔 .hidden 속성이 없다 — hidden 특성(attribute)을 직접 바꾼다
  const playing = playback.status === 'playing';
  if (pauseIcon.hasAttribute('hidden') === playing) pauseIcon.toggleAttribute('hidden', !playing);
  if (playIcon.hasAttribute('hidden') !== playing) playIcon.toggleAttribute('hidden', playing);
  setTitle(pauseButton, playback.status === 'playing' ? '일시정지' : '재생');
  if (!volumeDragging) {
    const volume = String(Math.round(playback.volume));
    if (volumeSlider.value !== volume) volumeSlider.value = volume;
    setText(volumeValue, volume);
  }

  const index = currentIndex(progress);
  renderLines(index);
  scheduleRender(progress, index);
}

// 다음 그리기 예약. 예전엔 매 프레임(rAF — 고주사율 화면이면 초당 144~165번) 전체를 다시 그려, 게임 위에 떠 있는
// 투명 창이 쉬지 않고 합성되며 게임 프레임을 깎았다. 이제 화면이 실제로 바뀌는 때만 그린다: 다음 가사 줄이
// 시작되는 순간과 경과 시간 글자가 바뀌는 순간(1초마다, 재생바도 함께). 재생 상태가 올 때(250ms마다)도 render()가 돌지만
// 바뀐 값이 없으면 아무것도 쓰지 않는다. 일시정지·대기 중에는 예약 없이 상태가 올 때만 그린다.
let renderTimer = null;
function scheduleRender(progress, index) {
  clearTimeout(renderTimer);
  renderTimer = null;
  if (panelMode || playback.status !== 'playing') return;
  let wait = 1000 - (progress % 1000);
  const lines = lyricData && !lyricData.plain && lyricData.lines;
  if (lines && index + 1 < lines.length) wait = Math.min(wait, lines[index + 1].time - 225 - lyricsOffset - progress);
  renderTimer = setTimeout(render, Math.max(20, Math.min(1000, wait + 5)));
}

// 가사 줄: 예전엔 이전·현재·다음 3블록 고정이라 창을 키우고 글씨를 줄여도 3줄뿐이었다.
// 이제 줄 영역 높이에 들어가는 만큼 현재 줄 위아래로 대칭으로 채운다(대칭이라 현재 줄이 가운데에 온다).
// 매 프레임 DOM을 새로 만들던 것도 고쳐, 현재 줄·줄 수·가사가 바뀔 때만 다시 그린다(CPU 절약).
let linesKey = '';
let lyricDataVersion = 0;

function linesPerSide() {
  const h = linesEl.clientHeight;
  if (!h) return 1;
  const fs = Number(lyricsSettings.fontSize) || 16;
  const lines = (lyricData && lyricData.lines) || [];
  // 한 블록에 줄이 여럿(원문·발음·번역)인 곡이 있으니 평균 줄 수로 블록 높이를 어림한다
  let chips = 1;
  if (lines.length) chips = lines.reduce((n, l) => n + String(l.text).split('\n').length, 0) / lines.length;
  const sideBlock = chips * (fs * 0.72 * 1.28 + 3) + 4;
  const currentBlock = chips * (fs * 1.28 + 3) + 4;
  return Math.max(1, Math.min(20, Math.floor((h - currentBlock) / 2 / sideBlock)));
}

// 싱크 없는 가사: 위쪽 시작 줄(plainTop)부터 창에 들어가는 만큼 나열 — Alt+Z/X(main)가 plainTop을 옮긴다
let plainTop = 0;

function renderPlainLines() {
  const lines = lyricData.lines;
  const fs = Number(lyricsSettings.fontSize) || 16;
  const per = fs * 0.86 * 1.28 + 3 + 4;
  const count = Math.max(1, Math.floor((linesEl.clientHeight || per) / per));
  plainTop = Math.max(0, Math.min(plainTop, Math.max(0, lines.length - 1)));
  const key = `plain|${lyricDataVersion}|${plainTop}|${count}`;
  if (key === linesKey) return;
  linesKey = key;
  linesEl.replaceChildren();
  for (const line of lines.slice(plainTop, plainTop + count)) linesEl.append(lineElement(line, 'plain'));
}

function renderLines(index) {
  const plain = !!(lyricData && lyricData.plain && lyricData.lines && lyricData.lines.length);
  document.body.classList.toggle('plain-lyrics', plain);
  document.getElementById('lyrics-plain-badge').hidden = !plain;
  if (plain) { renderPlainLines(); return; }
  const hasLines = !!(lyricData && lyricData.lines && lyricData.lines.length);
  const k = hasLines ? linesPerSide() : 0;
  const note = !hasLines ? (lyricData && lyricData.unavailable ? '가사를 찾지 못했습니다'
    : lyricData && lyricData.connecting ? '가사 연결 중…' // 저장해 둔 연결 정보로 받는 중(검색 아님)
      : lyricData ? null : (playback.status === 'idle' ? null : '가사를 찾는 중…')) : null;
  const key = `${lyricDataVersion}|${index}|${k}|${note}`;
  if (key === linesKey) return;
  // 다음 줄로 한 칸 넘어갈 때만: 바로 아래에 있던 줄이 가운데로 올라오는 것처럼 보이게 한다(아래 slideLines)
  const step = linesKey === `${lyricDataVersion}|${index - 1}|${k}|${note}` && hasLines && linesEl.children[k + 1];
  const fromTop = step ? linesEl.children[k + 1].getBoundingClientRect().top : 0;
  linesKey = key;
  linesEl.replaceChildren();
  if (!hasLines) {
    // 가사가 없으면 안내 한 줄만 (별도 상태 문구는 두지 않는다)
    linesEl.append(lineElement(note ? { text: note } : null, note ? 'current empty' : 'current'));
    return;
  }
  const lines = lyricData.lines;
  for (let d = -k; d <= k; d += 1) {
    const i = index + d;
    if (d === 0) {
      // 첫 줄 시작 전(전주)에는 ♪를 가운데 두고 다가올 줄을 아래에 보여 준다
      linesEl.append(lineElement(index >= 0 ? lines[index] : null, 'current'));
      continue;
    }
    if (i < 0 || i >= lines.length) {
      // 범위 밖은 보이지 않는 자리 채움 — 위아래 줄 수를 맞춰 현재 줄을 가운데에 고정한다
      const pad = lineElement({ text: ' ' }, d < 0 ? 'previous pad' : 'next pad'); // 옆 줄과 같은 높이
      linesEl.append(pad);
      continue;
    }
    const el = lineElement(lines[i], d < 0 ? 'previous' : 'next');
    const dist = Math.abs(d);
    if (dist > 1) {
      el.classList.add('far');
      el.style.setProperty('--far', String(Math.max(0.28, 1 - (dist - 1) * 0.16)));
    }
    linesEl.append(el);
  }
  if (step) slideLines(fromTop - linesEl.children[k].getBoundingClientRect().top);
}

// 줄이 바뀔 때 블록이 한 번에 바뀌면 눈이 현재 줄을 다시 찾아야 한다 — 새 배치를 그린 뒤 전체를 옛 자리(한 칸 아래)에서
// 0.2초 동안 제자리로 올린다. transform 애니메이션이라 합성기(GPU)만 일하고 레이아웃·다시 그리기는 없다.
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
function slideLines(shift) {
  if (!shift || Math.abs(shift) > linesEl.clientHeight || reduceMotion.matches || !windowShown) return;
  for (const el of linesEl.children) {
    el.animate([{ transform: `translateY(${shift}px)` }, { transform: 'none' }], { duration: 200, easing: 'ease-out' });
  }
}

// 미러 동기화는 rAF가 아니라 인터벌로 — 창이 가려져 rAF가 멈춰도 곡 전환·시킹을 따라간다.
// 미러가 준비되거나 막혀 영상/앨범 표시가 바뀌어야 하면 그때 한 번 그린다(매 프레임 그리기는 없앴다).
setInterval(() => {
  if (panelMode) return;
  syncMiniVideo();
  if (videoWrap.hidden === miniLive()) render();
}, 500);

// ── 재생바 클릭 → 곡의 해당 지점으로 이동 (메인 창이 seek 수행) ──
progressTrack.addEventListener('click', (event) => {
  if (!playback.duration) return;
  const rect = progressTrack.getBoundingClientRect();
  const fraction = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
  playback = { ...playback, progress: fraction * playback.duration };
  receivedAt = performance.now();
  window.lyricsOverlay.control('seek', fraction);
});

// ── 볼륨: 버튼으로 슬라이더 팝오버를 열고, 값은 앱 마스터 볼륨으로 전달 ──

function closeVolumePop() {
  volumePop.hidden = true;
  volumeButton.classList.remove('open');
}

volumeButton.addEventListener('click', () => {
  volumePop.hidden = !volumePop.hidden;
  volumeButton.classList.toggle('open', !volumePop.hidden);
});
volumeSlider.addEventListener('pointerdown', () => { volumeDragging = true; });
volumeSlider.addEventListener('input', () => {
  volumeValue.textContent = volumeSlider.value;
  playback = { ...playback, volume: Number(volumeSlider.value) };
  window.lyricsOverlay.control('volume', Number(volumeSlider.value));
});
volumeSlider.addEventListener('change', () => {
  volumeDragging = false;
  window.lyricsOverlay.control('volume-save', Number(volumeSlider.value)); // 조작을 마쳤을 때만 저장
});
volumeSlider.addEventListener('pointerup', () => { volumeDragging = false; });

async function showSearch() {
  openPanel('search');
  let parsed = { title: playback.title || '', artist: playback.artist || '' };
  try { parsed = await window.lyricsOverlay.parse(parsed); } catch {} // 정제된 제목/아티스트를 기본값으로
  searchTitle.value = parsed.title || '';
  searchArtist.value = parsed.artist || '';
  searchStatus.textContent = '';
  searchResults.replaceChildren();
  searchTitle.focus();
}

function hideSearch() {
  closePanel();
}

function closePanel() {
  panelMode = '';
  searchPanel.hidden = true;
  card.hidden = false;
  render();
}

async function searchLyrics(event) {
  event.preventDefault();
  searchStatus.textContent = '검색 중…';
  searchResults.replaceChildren();
  try {
    const candidates = await window.lyricsOverlay.search({ title: searchTitle.value, artist: searchArtist.value });
    if (!candidates || candidates.length === 0) {
      searchStatus.textContent = '동기화된 가사를 찾지 못했습니다.';
      return;
    }
    searchStatus.textContent = `${candidates.length}개 결과`;
    for (const candidate of candidates) {
      const item = document.createElement('li');
      item.className = 'lyrics-result';
      item.innerHTML = `<div class="lyrics-result-main"><div class="lyrics-result-title"></div><div class="lyrics-result-artist"></div></div><span class="lyrics-result-source"></span>`;
      item.querySelector('.lyrics-result-title').textContent = candidate.title || '(제목 없음)';
      item.querySelector('.lyrics-result-artist').textContent = candidate.artist || candidate.album || '';
      item.querySelector('.lyrics-result-source').textContent = `${candidate.source}${candidate.hasKorean ? ' · 한국어' : ' · 원어'}`;
      item.addEventListener('click', async () => {
        searchStatus.textContent = '가사 적용 중…';
        const selected = await window.lyricsOverlay.select(candidate);
        if (selected) hideSearch();
        else searchStatus.textContent = '가사를 불러오지 못했습니다.';
      });
      searchResults.append(item);
    }
  } catch {
    searchStatus.textContent = '가사 검색에 실패했습니다.';
  }
}

window.lyricsOverlay.onState((next) => {
  const changed = playback.id !== next.id || playback.title !== next.title || playback.artist !== next.artist;
  playback = next;
  receivedAt = performance.now();
  if (changed) lyricData = null;
  render();
});

window.lyricsOverlay.onData((next) => {
  if (!next || !lyricData || next.id !== lyricData.id || next.source !== lyricData.source) plainTop = 0; // 다른 곡이면 처음부터
  lyricData = next;
  lyricDataVersion += 1;
  render();
});

window.lyricsOverlay.onScroll((delta) => {
  if (!lyricData || !lyricData.plain) return;
  plainTop += Number(delta) || 0;
  render();
});

window.lyricsOverlay.onOffset((ms) => {
  lyricsOffset = Number(ms) || 0;
  render();
});
window.lyricsOverlay.getOffset().then((ms) => { lyricsOffset = Number(ms) || 0; }).catch(() => {});
// 창 크기가 바뀌면 들어가는 줄 수도 바뀐다
window.addEventListener('resize', () => { linesKey = ''; render(); });

// 탐색·새로고침·숨기기 버튼은 제거(가사 검색은 메인 창에서) — 설정 톱니만 남긴다
document.getElementById('lyrics-search-close').addEventListener('click', hideSearch);
document.getElementById('lyrics-settings').addEventListener('click', () => window.lyricsOverlay.openSettings());
previousButton.addEventListener('click', () => window.lyricsOverlay.control('previous'));
pauseButton.addEventListener('click', () => window.lyricsOverlay.control('toggle-play'));
nextButton.addEventListener('click', () => window.lyricsOverlay.control('next'));
searchForm.addEventListener('submit', searchLyrics);

// 창 이동: 앨범/영상 박스를 누르는 동안 main이 커서를 따라 창을 옮긴다 (-webkit-app-region은 setIgnoreMouseEvents와 같이 쓰면 먹지 않았다)
// 왼쪽 사각형을 꺼도 잡을 곳이 있도록 톱니 옆 ⠿ 손잡이와 곡 정보 칩도 손잡이로 쓴다
const endDrag = () => {
  if (!draggingWindow) return;
  draggingWindow = false;
  window.lyricsOverlay.drag(false);
};
for (const handle of [coverBox, gripEl, trackRow]) {
  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    try { handle.setPointerCapture(e.pointerId); } catch {}
    draggingWindow = true;
    window.lyricsOverlay.drag(true);
  });
  handle.addEventListener('pointerup', endDrag);
  handle.addEventListener('pointercancel', endDrag);
}
window.addEventListener('blur', endDrag);

// 창 크기 조절: 테두리 손잡이를 누르는 동안 main이 커서를 따라 창 크기를 바꾼다(프레임 없는 투명 창이라 OS 테두리가 없다)
let resizingWindow = false;
const endResize = () => {
  if (!resizingWindow) return;
  resizingWindow = false;
  draggingWindow = false;
  window.lyricsOverlay.resize('');
};
for (const handle of document.querySelectorAll('.rz')) {
  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    try { handle.setPointerCapture(e.pointerId); } catch {}
    resizingWindow = true;
    draggingWindow = true;
    window.lyricsOverlay.resize(handle.dataset.edge);
  });
  handle.addEventListener('pointerup', endResize);
  handle.addEventListener('pointercancel', endResize);
}
window.addEventListener('blur', endResize);

// 3) 메인 앱 테마 색 적용 (재생바·볼륨 슬라이더·컨트롤 hover)
const applyAppTheme = (theme) => {
  if (theme && theme.accent) document.documentElement.style.setProperty('--accent', theme.accent);
};
window.lyricsOverlay.onTheme(applyAppTheme);
window.lyricsOverlay.getTheme().then(applyAppTheme).catch(() => {});

// 클릭 활성화 상태에서 커서가 창 위에 있으면 창 경계 테두리를 보여 준다(창 전체가 마우스를 받으므로 어디까지가 창인지)
document.documentElement.addEventListener('mouseenter', () => { if (!lyricsSettings.clickThrough) document.body.classList.add('hover'); });
document.documentElement.addEventListener('mouseleave', () => {
  document.body.classList.remove('hover');
  if (!volumeDragging) closeVolumePop(); // 볼륨 버튼(컨트롤)이 사라지면 팝오버도 닫는다
});
document.addEventListener('mousemove', () => { if (!lyricsSettings.clickThrough) document.body.classList.add('hover'); }, { passive: true });

// 켜고 끄기(마우스): 클릭 활성화 상태에서 왼쪽 사각형(영상)이나 가사를 누르면 그것을 끈다(사용자가 즐겨 쓰는 동작 — 없애지 말 것).
// 커서가 창 위에 있는 동안 모서리에 뜨는 ✕도 같은 일을 한다(누르면 꺼진다는 것을 알리는 보조 버튼).
// 꺼 둔 것은 같은 동안 오른쪽 위에 반투명한 이름 버튼(＋ 왼쪽 영상 / ＋ 가사)으로 보이고, 누르면 다시 켠다. 곡 제목·재생바는 대상이 아니다.
// 왼쪽 사각형은 창 이동 손잡이이기도 해서, 누르고 있는 동안 한 번도 4px 넘게 움직이지 않았을 때만 '클릭'으로 본다
// (뗀 자리만 보면 창을 끌었다가 제자리로 되돌린 것도 클릭이 된다).
const setPart = (patch) => window.lyricsOverlay.saveSettings(patch).catch(() => {});
let coverPress = null;
coverBox.addEventListener('pointerdown', (e) => { coverPress = e.button === 0 ? { x: e.screenX, y: e.screenY, at: Date.now() } : null; });
coverBox.addEventListener('pointermove', (e) => {
  if (coverPress && Math.hypot(e.screenX - coverPress.x, e.screenY - coverPress.y) > 4) coverPress = null; // 창을 옮기는 중
});
coverBox.addEventListener('pointercancel', () => { coverPress = null; });
coverBox.addEventListener('pointerup', () => {
  const p = coverPress;
  coverPress = null;
  if (p && !lyricsSettings.clickThrough && Date.now() - p.at <= 500) setPart({ coverMode: 'none' });
});
linesEl.addEventListener('click', () => { if (!lyricsSettings.clickThrough) setPart({ showLyrics: false }); });
const hideCover = document.getElementById('lyrics-hide-cover');
hideCover.addEventListener('pointerdown', (e) => e.stopPropagation()); // 손잡이(사각형)의 창 이동이 시작되지 않게
hideCover.addEventListener('click', () => setPart({ coverMode: 'none' }));
document.getElementById('lyrics-hide-lines').addEventListener('click', () => setPart({ showLyrics: false }));
restoreCover.addEventListener('click', () => setPart({ coverMode: 'video' }));
restoreLines.addEventListener('click', () => setPart({ showLyrics: true }));

// 단축키로 볼륨을 바꿨을 때 새 값을 잠깐 띄운다 (게임 중에는 앱의 볼륨 슬라이더가 보이지 않는다)
window.lyricsOverlay.onFlash((text) => flashMessage(text));

// 창을 옮기거나 크기를 바꾸는 동안 창 경계 테두리를 표시 — main이 'move' 이벤트로 알려준다
window.lyricsOverlay.onDragging((flag) => document.body.classList.toggle('dragging', !!flag));

window.lyricsOverlay.onSettings(applyLyricsSettings);
window.lyricsOverlay.getSettings().then(applyLyricsSettings).catch(() => applyLyricsSettings(lyricsSettings));

render();
