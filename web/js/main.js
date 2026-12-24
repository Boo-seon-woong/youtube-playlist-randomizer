// 렌더러 진입점 (index.html의 <script type="module">). 번들러 없이 브라우저 기본 ES 모듈로 읽는다.
//
// 구조
//   core/  재생·데이터·상태 — 임베드 플레이어, 자체 대기열, 직접 재생(웹뷰)·오디오 게이트, 볼륨, 몰입 모드,
//          저장 재생목록 모델·내 편집, 계정, 테마·배치·설정 저장, 가사 보기 오버레이. 화면 모듈을 import하지 않고
//          core/events.js로 알린다(동기 호출이라 예전 직접 호출과 순서가 같다).
//   views/ 화면 — router.js가 가운데 화면(홈·검색·보관함·재생목록·채널·설정·지금 재생)을 앞/뒤 기록과 함께 바꾼다.
//          사이드바(+드래그 앤 드롭), 대기열·추천 탭, 세부 정보·사운드 창, 하단 바, 상단 바, 키보드.
//   ui/    공용 — 아이콘, 토스트, 우클릭 메뉴, 작은 DOM 도우미.
//
// 모든 모듈은 최상위에서 DOM 요소 조회와 선언만 하고, 리스너 등록·타이머·IPC 구독은 각자의 init()에서 한다 —
// 순환 import가 있어도 평가 순서에 따른 TDZ 오류가 나지 않도록, 그리고 시작 순서를 여기서 한눈에 보도록.
// preload 브리지(store, titles, playlist, uiSettings, appinfo, winctl, lyrics, lyricsStorage, lyricsctl,
// lyricsOverlay, fallbackctl, account, ytsearch, recs)는 늘 window.x로 쓴다.
import { initPlayer } from './core/player.js';
import { initImmersive } from './core/immersive.js';
import { initFallback, restoreAdEnforcement, adEnforcementSeen, setPrecisePlayback } from './core/fallback.js';
import { initLyricsSettings } from './core/lyrics-settings.js';
import { initLyricsView, applyLyricsView } from './core/lyrics-view.js';
import { initRemoteControl } from './core/remote.js';
import { applyTheme } from './core/theme.js';
import { masterVolume, restoreVolume, pushAudio, paintVolume } from './core/volume.js';
import { restoreLayout, applyLayout } from './core/layout.js';
import { normalizeItems, setPlaylists, fetchMissingMeta } from './core/playlists.js';
import { initAccount } from './core/account.js';
import { initCtxMenu } from './ui/ctx-menu.js';
import { initKeyboard } from './views/keyboard.js';
import { initPlaylistDetail } from './views/playlist-detail.js';
import { initSidebar, renderList } from './views/sidebar.js';
import { initSidebarDnd } from './views/sidebar-dnd.js';
import { initSettingsPanel, syncSettingsUI, paintAdBlockToggle } from './views/settings-panel.js';
import { initSoundPanel } from './views/sound-panel.js';
import { initPanels } from './views/panels.js';
import { initTopbar } from './views/topbar.js';
import { initSearch } from './views/search.js';
import { initBrowse } from './views/browse.js';
import { initRecs } from './views/recs.js';
import { initQueuePanel } from './views/queue-panel.js';
import { initBottomBar } from './views/bottom-bar.js';
import { initLyricsSearch } from './views/lyrics-search.js';
import { initRouter, navigate } from './views/router.js';
import { initLibrary } from './views/library.js';
import { initHome } from './views/home.js';
import { initVolumeHud } from './views/volume-hud.js';
import { initChannel } from './views/channel.js';
import { initRecent, restoreRecent } from './core/recent.js';

// 화면 구독(events.on)을 먼저 — 코어가 알리기 전에 받을 준비가 돼 있어야 한다
initRouter();
initHome();
initLibrary();
initChannel();
initQueuePanel();
initBottomBar();
initSidebar();
initSidebarDnd();
initBrowse();
initRecs();
initTopbar();
initSoundPanel();
initVolumeHud();
initSettingsPanel();
initPlaylistDetail();
initSearch();
initLyricsSearch();
initPanels();
initKeyboard();
initCtxMenu();

// 코어
initPlayer(); // 유튜브 iframe API 준비 콜백 + 임베드 진행 위치 전달
initImmersive();
initFallback();
initLyricsSettings();
initLyricsView();
initRemoteControl();
initRecent();

(async () => {
  const saved = await window.uiSettings.load();
  if (saved && saved.accent && saved.base && saved.panel) applyTheme(saved);
  else syncSettingsUI();
  if (saved && saved.volume != null) restoreVolume(saved.volume);
  pushAudio(); // 영상이 뜨기 전에 가드 상태를 먼저 맞춰 둔다
  restoreAdEnforcement(saved); // 한 번 광고 차단 감지에 걸린 적이 있으면 처음부터 차단·조작을 하지 않는다
  paintAdBlockToggle();
  setPrecisePlayback(!Number.isInteger(masterVolume) && !adEnforcementSeen);
  paintVolume(); // 저장값이 없어도 슬라이더 채움 표시는 초기화 필요
  if (saved && saved.layout) restoreLayout(saved.layout);
  applyLayout(); // 저장값이 없어도 핸들 버튼 아이콘은 그려야 한다
  applyLyricsView(saved && saved.lyricsView);
  restoreRecent(saved && saved.recent);
  setPlaylists(normalizeItems(await window.store.load()));
  renderList();
  navigate('home'); // 보관함을 읽은 뒤 첫 화면
  fetchMissingMeta();
  initAccount(); // 저장된 세션 쿠키가 있으면 자동으로 계정 섹션 표시
})();
