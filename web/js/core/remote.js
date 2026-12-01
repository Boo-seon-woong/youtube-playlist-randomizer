// 플로팅 가사 창 버튼·전역 단축키(main의 globalShortcut)에서 오는 재생 조작
import { prevTrack, nextTrack, togglePlayback, seekToFraction, seekBySeconds } from './queue.js';
import { masterVolume, setMasterVolume, toggleMute } from './volume.js';

export function initRemoteControl() {
  window.lyrics.onControl((action, value) => {
    if (action === 'previous') prevTrack();
    else if (action === 'toggle-play') togglePlayback();
    else if (action === 'next') nextTrack();
    else if (action === 'seek') seekToFraction(value);
    else if (action === 'seek-by') seekBySeconds(value);
    else if (action === 'volume-step') setMasterVolume(masterVolume + value, true); // 전역 단축키(Alt+1/Alt+2)
    else if (action === 'mute-toggle') toggleMute(); // 전역 단축키(Alt+`)
    else if (action === 'volume') setMasterVolume(value, false); // 드래그 중 실시간 반영
    else if (action === 'volume-save') setMasterVolume(value, true); // 조작을 마쳤을 때 저장
  });
}
