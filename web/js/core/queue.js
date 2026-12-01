// 자체 대기열: iframe 플레이어의 재생목록은 곡 삭제/순서 제어가 불가능하므로
// cuePlaylist로 곡 ID 목록만 얻어온 뒤, 재생은 곡 단위로 직접 제어한다.
// 곡 전환·재생/정지·이동·임베드 워치독(→ 직접 재생 전환)
import { diag } from './diag.js';
import { emit } from './events.js';
import { shuffleArray } from './util.js';
import { titleCache, durationCache } from './tracks.js';
import { lyricsPublishedState, publishLyricsState, lyricsProgressNow, setNowPlaying } from './now-playing.js';
import { player, playerReady, placeholder, setPendingQueuePlay } from './player.js';
import { fallbackActive, fallbackVideoId, fallbackView, precisePlaybackActive, startFallback, stopFallback } from './fallback.js';
import { applyVolume } from './volume.js';
import { showToast } from '../ui/toast.js';

export let queue = [];
export let queueIndex = -1;
let titleFetchInFlight = false;
export const fallbackIds = new Set(); // 임베드 차단 → 유튜브 워치페이지 직접 재생으로 전환된 곡
export const unplayableIds = new Set(); // 직접 재생조차 불가(삭제/비공개 등) → 즉시 스킵
let watchdogTimer = null;
let stallTimer = null; // 임베드가 버퍼링(state 3)에서 진행 없이 멈춘 경우의 2차 워치독

export function setQueue(ids) { queue = ids; }
export function setQueueIndex(i) { queueIndex = i; }

export function clearWatchdogs() {
  clearTimeout(watchdogTimer);
  clearTimeout(stallTimer);
}

// 다음 곡 가사 미리 찾기: 곡이 시작되고 3초 뒤(지금 곡의 가사 검색과 겹치지 않게) 다음 재생 가능한 곡을 main에 알린다.
// 제목·가수는 setNowPlaying이 쓸 값과 똑같이 넘긴다(캐시의 현지화 제목) — main은 영상 id로 캐시한다.
let lyricsPrefetchTimer = null;

function scheduleLyricsPrefetch() {
  clearTimeout(lyricsPrefetchTimer);
  lyricsPrefetchTimer = setTimeout(() => {
    if (queue.length < 2) return;
    for (let n = 1; n < Math.min(queue.length, 6); n++) {
      const id = queue[(queueIndex + n) % queue.length];
      if (unplayableIds.has(id)) continue;
      const info = titleCache.get(id);
      if (!info || !info.title) return;
      try {
        window.lyrics.prefetch({ id, title: info.title, artist: info.author || '', duration: (durationCache.get(id) || 0) * 1000 });
      } catch {}
      return;
    }
  }, 3000);
}

export function playCurrent() {
  // 임베드 프레임에 유튜브 자체 UI 숨김 CSS를 다시 심는다 (프레임이 새로 준비됐을 수 있다)
  try { window.appinfo.refreshEmbedChrome(); } catch {}
  if (queueIndex < 0 || queueIndex >= queue.length) return;
  if (!playerReady) {
    setPendingQueuePlay(true);
    return;
  }
  placeholder.hidden = true;
  const id = queue[queueIndex];
  if (unplayableIds.has(id)) {
    nextTrack();
    return;
  }
  scheduleLyricsPrefetch();
  diag('track', { id, i: queueIndex, mode: fallbackIds.has(id) || precisePlaybackActive ? 'fallback' : 'embed' });
  if (fallbackIds.has(id) || precisePlaybackActive) {
    startFallback(id);
    return;
  }
  if (fallbackActive) stopFallback(); // 전체화면 전환은 stopFallback이 처리
  player.loadVideoById(id);
  applyVolume(); // 곡 로드 후에도 앱 마스터 볼륨 유지
  emit('queue:current');
  // 워치독: onError조차 오지 않고 시작도 못 하는 곡은 8초 후 폴백으로 전환
  clearTimeout(watchdogTimer);
  watchdogTimer = setTimeout(() => {
    const state = player.getPlayerState();
    if (!fallbackActive && queue[queueIndex] === id && (state === -1 || state === 5)) {
      fallbackIds.add(id);
      emit('track:fallback', id);
      startFallback(id);
    }
  }, 8000);
  // 2차 워치독: 버퍼링(state 3)에서 15초째 진행이 전혀 없으면(스트림 차단/오류)
  // 임베드 재생을 포기하고 직접 재생으로 전환 — "아예 재생이 안 되는" 곡 방지
  clearTimeout(stallTimer);
  stallTimer = setTimeout(() => {
    if (fallbackActive || queue[queueIndex] !== id) return;
    let t = 0;
    try { t = player.getCurrentTime(); } catch {}
    if (player.getPlayerState() === 3 && t < 0.5) {
      fallbackIds.add(id);
      emit('track:fallback', id);
      startFallback(id);
    }
  }, 15000);
}

export function togglePlayback() {
  diag('toggle', { mode: fallbackActive ? 'fallback' : 'embed' });
  if (fallbackActive) {
    fallbackView.executeJavaScript(`(() => {
      const v = document.querySelector('video');
      if (!v) return false;
      if (v.paused) { window.__appWantsPlay = true; v.play(); }
      else { window.__appWantsPlay = false; v.pause(); } // 사용자가 멈춘 곡을 주입 인터벌이 되살리지 않도록
      return true;
    })()`).catch(() => {});
    return;
  }
  if (!playerReady) return;
  try {
    if (player.getPlayerState() === YT.PlayerState.PLAYING) player.pauseVideo();
    else player.playVideo();
  } catch {}
}

// 재생 불가로 판명된 곡은 건너뛰고 다음/이전 재생 가능 곡으로 이동
function stepTrack(direction) {
  if (queue.length === 0) return;
  for (let n = 1; n <= queue.length; n++) {
    const i = (queueIndex + direction * n + queue.length * n) % queue.length;
    if (!unplayableIds.has(queue[i])) {
      queueIndex = i;
      playCurrent();
      return;
    }
  }
  setNowPlaying(null, '재생 가능한 곡이 없습니다');
}

export function nextTrack() {
  stepTrack(1);
}

export function prevTrack() {
  stepTrack(-1);
}

// 셔플 버튼: 현재 곡은 유지한 채 나머지 순서를 섞는다
export function reshuffleQueue() {
  if (queue.length === 0) return;
  const current = queue[queueIndex];
  const rest = queue.filter((_, i) => i !== queueIndex);
  shuffleArray(rest);
  queue = [current, ...rest];
  queueIndex = 0;
  emit('queue');
  emit('queue:current');
}

export function removeFromQueue(i) {
  queue.splice(i, 1);
  if (queue.length === 0) {
    queueIndex = -1;
    emit('queue');
    player.stopVideo();
    return;
  }
  if (i < queueIndex) {
    queueIndex--;
  } else if (i === queueIndex) {
    if (queueIndex >= queue.length) queueIndex = 0;
    emit('queue');
    playCurrent();
    return;
  }
  emit('queue');
  emit('queue:current');
}

export async function fetchMissingTitles() {
  if (titleFetchInFlight) return;
  titleFetchInFlight = true;
  try {
    while (true) {
      const missing = queue.filter((id) => !titleCache.has(id)).slice(0, 20);
      if (missing.length === 0) break;
      const map = await window.titles.fetch(missing);
      for (const [id, info] of Object.entries(map)) titleCache.set(id, info || null);
      emit('queue:titles');
    }
  } finally {
    titleFetchInFlight = false;
  }
}

// 검색 결과·추천에서 곡 단위 재생
export function playVideoNow(item) {
  emit('show-player');
  titleCache.set(item.id, { title: item.title || item.id, author: item.author || '' });
  unplayableIds.delete(item.id);
  if (queue.length === 0) {
    queue = [item.id];
    queueIndex = 0;
  } else {
    // 현재 곡 다음 자리에 끼워 넣고 바로 재생 — 기존 대기열 순서는 유지
    queue.splice(queueIndex + 1, 0, item.id);
    queueIndex += 1;
  }
  emit('queue');
  playCurrent();
}

export function enqueueVideo(item) {
  titleCache.set(item.id, { title: item.title || item.id, author: item.author || '' });
  queue.push(item.id);
  emit('queue');
  showToast('대기열에 추가했습니다');
}

// Alt+Q/E를 꾹 누를 때: 현재 위치에서 몇 초 앞뒤로 (전역 단축키 자동 반복마다 호출)
export function seekBySeconds(seconds) {
  const d = lyricsPublishedState.duration;
  if (!(d > 0)) return;
  const target = Math.max(0, Math.min(d, lyricsProgressNow() + Number(seconds) * 1000));
  seekToFraction(target / d);
}

// 플로팅 창 재생바 클릭 → 곡의 해당 지점(0~1 비율)으로 이동. 임베드는 seekTo, 직접 재생은 video.currentTime.
export function seekToFraction(fraction) {
  const f = Math.max(0, Math.min(1, Number(fraction) || 0));
  if (fallbackActive) {
    // 워치페이지 폴링은 1초 주기라, 이동 결과가 돌아올 때까지 재생바가 옛 위치로 되돌아가 둔하게 느껴진다
    // → 앱이 아는 재생시간으로 즉시 반영해 두고(낙관적), 다음 폴링이 실제 값으로 정정한다.
    const known = lyricsPublishedState.duration;
    if (known > 0) publishLyricsState({ progress: known * f });
    fallbackView.executeJavaScript(`(() => {
      const v = document.querySelector('video');
      if (!v) return;
      const d = v.duration || ${known / 1000};
      if (d) v.currentTime = d * ${f};
    })()`).catch(() => {});
    return;
  }
  if (!playerReady) return;
  try {
    const d = player.getDuration();
    if (d > 0) {
      player.seekTo(d * f, true);
      publishLyricsState({ progress: d * f * 1000, duration: d * 1000 });
    }
  } catch {}
}

// 오디오 출력 자동 복구 뒤(fallback.js의 onAudioReset) 지금 곡을 같은 위치에서 다시 연다
export function reopenCurrentTrack() {
  const id = queue[queueIndex];
  if (!id) return;
  if (fallbackActive) {
    if (fallbackVideoId !== id) return;
    // 워치페이지를 새로 열면 시작 대기·광고 자리가 다시 생기므로, 페이지 안 플레이어로 같은 곡을 지금 위치에서 다시 읽힌다
    fallbackView.executeJavaScript(`(() => {
      const p = document.getElementById('movie_player');
      const v = document.querySelector('video');
      if (!p || !p.loadVideoById || !v) return false;
      const paused = v.paused;
      p.loadVideoById(${JSON.stringify(id)}, v.currentTime);
      if (paused) setTimeout(() => { const nv = document.querySelector('video'); if (nv) nv.pause(); }, 1500);
      return true;
    })()`).then((ok) => diag('reopen', { id, mode: 'fallback', ok })).catch(() => {});
    return;
  }
  if (!playerReady) return;
  try {
    const state = player.getPlayerState();
    const startSeconds = player.getCurrentTime();
    if (state === YT.PlayerState.PLAYING || state === YT.PlayerState.BUFFERING) player.loadVideoById({ videoId: id, startSeconds });
    else if (state === YT.PlayerState.PAUSED) player.cueVideoById({ videoId: id, startSeconds });
    else return;
    applyVolume();
    diag('reopen', { id, mode: 'embed', t: Math.round(startSeconds) });
  } catch {}
}
