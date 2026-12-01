// 유튜브 IFrame 임베드 플레이어: 생성·준비·상태 변화·진행 위치 전달
import { diag } from './diag.js';
import { emit } from './events.js';
import { titleCache } from './tracks.js';
import { lyricsPublishedState, publishLyricsState, setNowPlaying } from './now-playing.js';
import { queue, queueIndex, fallbackIds, playCurrent, nextTrack } from './queue.js';
import { playSources } from './sources.js';
import { fallbackActive, startFallback, setPrecisePlayback } from './fallback.js';
import { audioGuardOk, setAudioGuardOk, applyVolume } from './volume.js';

export let player = null;
export let playerReady = false;
let pendingPlay = null; // 플레이어 준비 전에 들어온 재생 요청
let pendingQueuePlay = false; // 플레이어 준비 전에 검색 결과 등에서 들어온 곡 단위 재생 요청

export const placeholder = document.getElementById('player-placeholder');

export function setPendingPlay(req) { pendingPlay = req; }
export function setPendingQueuePlay(flag) { pendingQueuePlay = flag; }

function onYouTubeIframeAPIReady() {
  player = new YT.Player('player', {
    // fs=0: 유튜브 자체 전체화면 버튼 제거 — 전체화면 진입은 앱의 몰입 모드로 일원화
    // controls=0: 유튜브 컨트롤 바·상단 제목줄('More videos'·YouTube 로고 포함)을 아예 띄우지 않는다.
    //   앱 전용 재생바로 재생 지점을 옮길 때마다 유튜브 UI가 나타나는 것을 막기 위함이며,
    //   중앙 플레이어는 마우스 상호작용도 차단해 두었으므로 그 컨트롤은 어차피 쓸 수 없다.
    playerVars: { rel: 0, fs: 0, controls: 0, disablekb: 1, iv_load_policy: 3, cc_load_policy: 0, modestbranding: 1 },
    events: {
      onReady: async () => {
        // 첫 곡을 틀기 전에 임베드 프레임에 오디오 가드(볼륨 상한)가 심겼는지 확인한다 —
        // 가드 없이 재생이 시작되면 유튜브의 저장 볼륨으로 잠깐 소리가 날 수 있다
        try { setAudioGuardOk(await window.winctl.audioGuard()); } catch { setAudioGuardOk(false); }
        if (audioGuardOk) setPrecisePlayback(false);
        playerReady = true;
        applyVolume(); // 저장된 마스터 볼륨을 임베드 플레이어에 반영
        if (pendingPlay) {
          const p = pendingPlay;
          pendingPlay = null;
          playSources(p.listIds, p.shuffle, p.preset, p.info);
        }
        if (pendingQueuePlay) {
          pendingQueuePlay = false;
          playCurrent();
        }
      },
      onStateChange: onPlayerStateChange,
      onError: () => {
        // 임베드 차단 곡: 유튜브 워치페이지 직접 재생으로 전환
        const id = queue[queueIndex];
        if (!id || fallbackActive) return;
        fallbackIds.add(id);
        emit('track:fallback', id);
        startFallback(id);
      },
    },
  });
}

function onPlayerStateChange(event) {
  if (event.data === YT.PlayerState.ENDED) {
    diag('ended', { id: queue[queueIndex], mode: 'embed' });
    nextTrack();
    return;
  }
  // 폴백 재생 중에는 iframe의 잔여 상태 변화(stopVideo 등)가 재생 바 표시를 덮어쓰지 않도록
  if (fallbackActive) return;
  const data = player.getVideoData();
  if (data && data.title) {
    // 임베드 플레이어의 getVideoData()는 원어 제목을 준다 — 재생목록 스크랩(hl=ko)의 한국어 현지화 제목이
    // 캐시에 있으면 그쪽을 쓴다. 폴백 전환 후에만 한국어 제목으로 바뀌던(상호작용해야 번역되던) 원인.
    const vid = data.video_id || queue[queueIndex];
    const cached = titleCache.get(vid);
    setNowPlaying(vid, (cached && cached.title) || data.title, (cached && cached.author) || data.author || '');
  }
  const state = event.data === YT.PlayerState.PLAYING ? 'playing'
    : event.data === YT.PlayerState.PAUSED ? 'paused' : lyricsPublishedState.status;
  let progress = 0;
  let duration = 0;
  try {
    progress = player.getCurrentTime() * 1000;
    duration = player.getDuration() * 1000;
  } catch {}
  publishLyricsState({ status: state, progress, duration, altTitle: (data && data.title) || '', altArtist: (data && data.author) || '' });
}

export function initPlayer() {
  // iframe API(index.html의 일반 script)가 다 읽히면 window.onYouTubeIframeAPIReady를 부른다
  window.onYouTubeIframeAPIReady = onYouTubeIframeAPIReady;
  // iframe API가 (캐시 리로드 등으로) 콜백 정의보다 먼저 로드를 끝냈으면 콜백이 불리지 않는다 → 직접 호출
  // (모듈 스크립트는 문서 파싱 뒤에 실행되므로 이 경우가 더 흔하다)
  if (window.YT && window.YT.Player && !player) window.onYouTubeIframeAPIReady();

  // 임베드 플레이어의 진행 시각을 가사 창으로 보낸다. 가사 창은 이 값을 보간해
  // Lyrs처럼 현재 줄을 부드럽게 따라간다.
  setInterval(() => {
    if (!playerReady || fallbackActive || !queue[queueIndex]) return;
    let state;
    try { state = player.getPlayerState(); } catch { return; }
    if (state !== YT.PlayerState.PLAYING && state !== YT.PlayerState.PAUSED) return;
    const data = player.getVideoData();
    let progress = 0;
    let duration = 0;
    try {
      progress = player.getCurrentTime() * 1000;
      duration = player.getDuration() * 1000;
    } catch {}
    // 제목은 곡 시작 때 정한 표시 제목(한국어 현지화 우선)을 유지한다 — 여기서 임베드의 원어 제목으로 덮으면
    // 가사 키가 갈라져 같은 곡을 두 번 찾았다. 원어 제목은 altTitle로 보내 검색어로만 쓴다.
    const vid = (data && data.video_id) || queue[queueIndex];
    // 같은 곡일 때만 이어 쓴다 — 곡이 막 바뀐 순간 새 id에 이전 곡 제목이 붙으면 새 곡을 옛 제목으로 찾는다.
    // 제목 자리에 id가 들어 있던 경우(제목 미수신)도 새로 정한다.
    const sameTrack = lyricsPublishedState.id === vid && lyricsPublishedState.title && lyricsPublishedState.title !== vid;
    const cachedInfo = titleCache.get(vid);
    publishLyricsState({
      id: vid,
      title: sameTrack ? lyricsPublishedState.title : ((cachedInfo && cachedInfo.title) || (data && data.title) || ''),
      artist: sameTrack ? lyricsPublishedState.artist : ((cachedInfo && cachedInfo.author) || (data && data.author) || ''),
      altTitle: (data && data.title) || '',
      altArtist: (data && data.author) || '',
      status: state === YT.PlayerState.PLAYING ? 'playing' : 'paused',
      progress,
      duration,
    });
  }, 250);
}
