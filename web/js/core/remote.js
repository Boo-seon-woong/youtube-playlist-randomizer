// 플로팅 가사 창 버튼·전역 단축키(main의 globalShortcut)에서 오는 재생 조작
import { emit } from './events.js';
import { prevTrack, nextTrack, togglePlayback, seekToFraction, seekBySeconds } from './queue.js';
import { masterVolume, setMasterVolume, toggleMute } from './volume.js';

// 전역 단축키로 바꾼 볼륨: 값이 그대로여도(최대에서 더 올리기 등) 누르는 동안 앱 화면·플로팅 창 양쪽에 표시한다
function hotkeyVolume(change) {
  change();
  emit('volume:show');
  window.lyrics.flashVolume(masterVolume);
}

export function initRemoteControl() {
  window.lyrics.onControl((action, value) => {
    if (action === 'previous') prevTrack();
    else if (action === 'toggle-play') togglePlayback();
    else if (action === 'next') nextTrack();
    else if (action === 'seek') seekToFraction(value);
    else if (action === 'seek-by') seekBySeconds(value);
    else if (action === 'volume-step') {
      hotkeyVolume(() => { // 전역 단축키(Alt+1/Alt+2)
        const atLimit = value > 0 ? masterVolume >= 100 : masterVolume <= 0;
        if (!atLimit) setMasterVolume(masterVolume + value, true); // 끝에서는 누르고 있어도 저장을 되풀이하지 않는다
      });
    }
    else if (action === 'mute-toggle') hotkeyVolume(toggleMute); // 전역 단축키(Alt+`)
    else if (action === 'volume') { setMasterVolume(value, false); emit('volume:show'); } // 플로팅 창 슬라이더 — 드래그 중 실시간 반영
    else if (action === 'volume-save') setMasterVolume(value, true); // 조작을 마쳤을 때 저장
  });
}
