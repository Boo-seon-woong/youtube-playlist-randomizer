// 지금 곡 상태(제목·진행 위치·재생시간·볼륨): 가사 창으로 보내는 상태이자 하단 재생 바·가사 보기가 읽는 단일 기준
import { emit } from './events.js';

export let lyricsPublishedState = {
  id: '', title: '', artist: '', status: 'idle', progress: 0, duration: 0, coverUrl: '', volume: 100,
};

let lyricsStateAt = performance.now(); // 마지막 상태 갱신 시각 — 가사 보기 오버레이의 진행 위치 보간용

export function publishLyricsState(patch = {}) {
  // 진행 위치 보간 기준 시각은 위치·재생 상태가 바뀔 때만 다시 잡는다 — 볼륨만 바뀐 갱신에서도 잡으면
  // 진행 바와 가사가 마지막 폴링 위치로 최대 1초가량 되돌아갔다(직접 재생 중 볼륨 슬라이더를 끌 때)
  lyricsPublishedState = { ...lyricsPublishedState, ...patch };
  if ('progress' in patch || 'status' in patch || 'id' in patch) lyricsStateAt = performance.now();
  try { window.lyrics.update(lyricsPublishedState); } catch {}
}

export function lyricsProgressNow() {
  const s = lyricsPublishedState;
  if (s.status !== 'playing') return s.progress;
  return Math.min(s.duration || Infinity, s.progress + performance.now() - lyricsStateAt);
}

// 하단 재생 바의 현재 곡 표시. id가 없으면 썸네일 없이 메시지만 보여준다.
export function setNowPlaying(id, title, author, badge) {
  emit('nowplaying', id, title, author, badge);
  publishLyricsState({
    id: id || '',
    title: title || '',
    artist: author || '',
    altTitle: '',
    altArtist: '',
    status: id ? 'playing' : 'idle',
    progress: 0,
    duration: 0,
    coverUrl: id ? `https://i.ytimg.com/vi/${id}/mqdefault.jpg` : '',
  });
}
