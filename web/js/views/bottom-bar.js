// ── 하단 재생 바: 현재 곡 표시, 재생 조작 버튼, 전용 진행 바 ──
// 중앙 플레이어는 마우스 상호작용을 막아 두었으므로(유튜브 자체 UI로 상태가 어긋나는 것 방지)
// 재생 지점 이동은 이 바에서만 한다. 진행 위치는 가사 창으로 보내는 상태(lyricsPublishedState)를
// 그대로 쓰고, 폴링 사이는 lyricsProgressNow()로 보간해 부드럽게 채운다.
import { on } from '../core/events.js';
import { lyricsPublishedState, lyricsProgressNow } from '../core/now-playing.js';
import { prevTrack, nextTrack, togglePlayback, reshuffleQueue, seekToFraction } from '../core/queue.js';
import { isLiked, toggleLike } from '../core/playlists.js';
import { durationCache } from '../core/tracks.js';
import { showToast } from '../ui/toast.js';
import { setText, formatClock } from '../ui/dom.js';
import { lyricsViewOn, setLyricsView } from '../core/lyrics-view.js';
import { navigate, currentRoute } from './router.js';

const npThumb = document.getElementById('np-thumb');
const npTitle = document.getElementById('np-title');
const npArtist = document.getElementById('np-artist');
const npBadge = document.getElementById('np-badge');
const npLike = document.getElementById('np-like');
let npItem = null; // 하단 바에 보이는 곡 { id, title, author } — 좋아요 대상

function paintLike() {
  const on = !!(npItem && isLiked(npItem.id));
  npLike.hidden = !npItem;
  npLike.classList.toggle('liked', on);
  npLike.setAttribute('aria-pressed', String(on));
  npLike.title = on ? '좋아요 취소' : '좋아요 (좋아요한 곡 재생목록에 담기)';
}

// 하단 재생 바의 현재 곡 표시. id가 없으면 썸네일 없이 메시지만 보여준다.
function paintNowPlaying(id, title, author, badge) {
  if (id) {
    npThumb.src = `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;
    npThumb.hidden = false;
  } else {
    npThumb.hidden = true;
  }
  npTitle.textContent = title || '';
  npTitle.title = title || '';
  npArtist.textContent = author || '';
  npBadge.hidden = !badge;
  npItem = id ? { id, title: title || '', author: author || '' } : null;
  paintLike();
}

const playBtn = document.getElementById('play-btn');
const progressTrack = document.getElementById('progress-track');
const progressFill = document.getElementById('progress-fill');
const pbElapsed = document.getElementById('pb-elapsed');
const pbDuration = document.getElementById('pb-duration');
let seekPreview = null; // 드래그 중에는 미리보기 값이 우선
function fractionFromEvent(e) {
  const rect = progressTrack.getBoundingClientRect();
  return Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
}

let progressBarWidth = '';

function paintProgressBar() {
  const duration = lyricsPublishedState.duration;
  const progress = seekPreview != null ? seekPreview * duration : lyricsProgressNow();
  const width = duration > 0 ? `${Math.min(100, Math.max(0, progress / duration * 100)).toFixed(2)}%` : '0%';
  if (width !== progressBarWidth) { progressBarWidth = width; progressFill.style.width = width; }
  setText(pbElapsed, formatClock(progress));
  setText(pbDuration, formatClock(duration));
  const playing = lyricsPublishedState.status === 'playing';
  playBtn.classList.toggle('paused', !playing);
  const tip = playing ? '일시정지' : '재생';
  if (playBtn.title !== tip) playBtn.title = tip;
}

export function initBottomBar() {
  on('nowplaying', paintNowPlaying);
  on('likes', paintLike);
  on('library', paintLike); // 좋아요한 곡 재생목록을 지우거나 곡을 뺀 경우
  npLike.addEventListener('click', (e) => {
    e.stopPropagation(); // #np 클릭은 지금 재생 화면 열기
    if (!npItem) return;
    const liked = toggleLike({ ...npItem, seconds: durationCache.get(npItem.id) || 0 });
    showToast(liked ? '좋아요한 곡에 담았습니다' : '좋아요를 취소했습니다');
  });
  on('np:badge', (text) => { npBadge.textContent = text; });

  document.getElementById('prev-btn').addEventListener('click', prevTrack);
  document.getElementById('next-btn').addEventListener('click', nextTrack);
  document.getElementById('play-btn').addEventListener('click', togglePlayback);

  progressTrack.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !lyricsPublishedState.duration) return;
    seekPreview = fractionFromEvent(e);
    document.body.classList.add('seeking');
    try { progressTrack.setPointerCapture(e.pointerId); } catch {} // 캡처 실패가 나머지 처리를 막지 않도록
    paintProgressBar();
  });
  progressTrack.addEventListener('pointermove', (e) => {
    if (seekPreview == null) return;
    seekPreview = fractionFromEvent(e);
    paintProgressBar();
  });
  const endSeek = (e) => {
    if (seekPreview == null) return;
    const fraction = seekPreview;
    seekPreview = null;
    document.body.classList.remove('seeking');
    try { progressTrack.releasePointerCapture(e.pointerId); } catch {}
    seekToFraction(fraction);
    paintProgressBar();
  };
  progressTrack.addEventListener('pointerup', endSeek);
  progressTrack.addEventListener('pointercancel', endSeek);
  setInterval(paintProgressBar, 250);
  paintProgressBar();
  document.getElementById('shuffle-btn').addEventListener('click', reshuffleQueue);
  document.getElementById('lyrics-btn').addEventListener('click', () => window.lyricsctl.toggle());
  // 가사 보기는 지금 재생 화면(영상 위)에 그려진다 — 다른 화면에서 누르면 그 화면으로 가서 켠다
  document.getElementById('lyrics-view-btn').addEventListener('click', () => {
    if (currentRoute().name !== 'nowplaying') {
      navigate('nowplaying');
      if (!lyricsViewOn) setLyricsView(true);
    } else {
      setLyricsView(!lyricsViewOn);
    }
  });
}
