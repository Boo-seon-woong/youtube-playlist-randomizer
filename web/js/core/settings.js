// settings.json은 테마 3색 + 마스터 볼륨 + 패널 레이아웃 + 가사 보기 글꼴/크기 + 최근 재생을 한 객체로 저장한다
// (localStorage는 서버 포트가 매번 바뀌어 오리진이 달라지므로 쓰지 않는다)
import { theme } from './theme.js';
import { masterVolume } from './volume.js';
import { layout } from './layout.js';
import { lyricsView } from './lyrics-view.js';
import { adEnforcementSeen } from './fallback.js';
import { recent } from './recent.js';

export function saveSettings() {
  window.uiSettings.save({ ...theme, volume: masterVolume, layout, lyricsView, adEnforcedV2: adEnforcementSeen, recent });
}
