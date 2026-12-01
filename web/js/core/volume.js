// ── 앱 마스터 볼륨 (일반 재생·직접 재생 공통) ──
// 유튜브 볼륨은 임베드/워치페이지가 따로 기억해 모드 전환 때마다 따로 논다. 그래서 앱이
// 볼륨의 단일 기준이 된다 — 임베드는 IFrame API setVolume, 직접 재생은 주입 인터벌이
// video.volume을 100ms 주기로 강제(__appVolume). 값은 settings.json의 volume에 저장.
import { emit } from './events.js';
import { publishLyricsState } from './now-playing.js';
import { player, playerReady } from './player.js';
import { queue, queueIndex } from './queue.js';
import { fallbackActive, fallbackView, adEnforcementSeen, precisePlaybackActive, setPrecisePlayback, startFallback } from './fallback.js';
import { saveSettings } from './settings.js';

export let masterVolume = 100; // 0.00 ~ 100.00 (소숫점 둘째자리)

function clampVolume(v) {
  const n = Number(v);
  if (!isFinite(n)) return masterVolume;
  return Math.round(Math.min(100, Math.max(0, n)) * 100) / 100;
}

// 시작 시 저장값 복원
export function restoreVolume(v) { masterVolume = clampVolume(v); }

// 볼륨 표시 갱신: 플로팅 창 볼륨 슬라이더 동기화 + 화면의 슬라이더(사운드 세팅 화면이 구독)
export function paintVolume() {
  publishLyricsState({ volume: masterVolume });
  emit('volume');
}

// 체감 볼륨 커브: 슬라이더 값(0~100)을 dB 선형(로그) 커브로 출력 진폭에 매핑한다 — 1은 충분히 작고
// 100은 충분히 크게, 전 구간이 40dB에 고르게 퍼진다. 제곱 커브는 저볼륨이 0으로 반올림돼 1~7이
// 통째로 무음이 되는 데드존을 만들었다(실측 신고). 이 커브는 1부터 바로 들린다(출력 ≥1).
// UI·저장값은 그대로 선형 0~100.
export function effectiveVolume() {
  if (masterVolume <= 0) return 0;
  return 100 * Math.pow(10, (masterVolume - 100) / 50);
}

// 오디오 가드(audio-guard.js)에 현재 볼륨 상한을 보낸다 — main이 모든 유튜브 프레임에 즉시 뿌린다.
// 가드는 유튜브가 영상 요소에 쓰는 볼륨을 쓰는 순간 이 상한으로 잘라 내므로, 곡 전환 때 유튜브가
// 자기 저장 볼륨(보통 100%)을 복원해도 소리가 새지 않는다.
export let audioGuardOk = false; // 임베드 프레임에 가드가 심긴 것을 확인했는가 (player onReady에서 확인)

export function setAudioGuardOk(flag) { audioGuardOk = flag; }

export function pushAudio() {
  try { window.winctl.setAudio({ cap: effectiveVolume() / 100 }); } catch {}
}

export function applyVolume() {
  const out = effectiveVolume();
  pushAudio(); // 먼저 상한부터 — 볼륨을 내릴 때 유튜브에 전달되기 전에 이미 잘려 있게
  if (playerReady) {
    try {
      // 가드가 있으면 유튜브에는 올림값을 주고 가드가 정확한 상한(소수점까지)으로 자른다.
      // 가드가 없으면 예전처럼 반올림값 — 이때 올림을 쓰면 저볼륨에서 최대 2배가 될 수 있다.
      player.setVolume(audioGuardOk ? Math.min(100, Math.ceil(out)) : out);
      // 임베드 플레이어는 볼륨 0에서 unMute()하면 최소 볼륨 5로 되살린다(실측) — 무음은 0에서만.
      if (out < 0.5 && !(audioGuardOk && out > 0)) player.mute();
      else player.unMute();
    } catch {}
  }
  if (fallbackActive) {
    fallbackView.executeJavaScript(`window.__appVolume = ${effectiveVolume()}; 0`).catch(() => {});
  }
}

// Alt+` 음소거 토글: 0으로 내리기 전 볼륨을 기억했다가 복원한다 (0에서 켜면 직전 볼륨, 없으면 50)
let preMuteVolume = 0;

export function toggleMute() {
  if (masterVolume > 0) {
    preMuteVolume = masterVolume;
    setMasterVolume(0, true);
  } else {
    setMasterVolume(preMuteVolume > 0 ? preMuteVolume : 50, true);
  }
}

export function setMasterVolume(v, save) {
  masterVolume = clampVolume(v);
  // IFrame API는 정수 볼륨만 지원하므로, 소수점 값을 선택하면 현재 곡부터
  // HTML5 video.volume을 직접 제어하는 워치페이지 경로로 전환한다.
  if (!Number.isInteger(masterVolume) && !adEnforcementSeen && !audioGuardOk) setPrecisePlayback(true);
  paintVolume();
  if (precisePlaybackActive && !fallbackActive && queueIndex >= 0 && queue[queueIndex]) {
    startFallback(queue[queueIndex]);
  } else {
    applyVolume();
  }
  if (save) saveSettings();
}
