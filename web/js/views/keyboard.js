// 앱 화면의 키보드: Esc는 맨 위에 열린 대화 상자부터 닫고(화면 이동은 뒤로 가기 — Alt+← · 마우스 뒤로 버튼), f는 전체화면(몰입 모드) 토글
import { exitImmersive, toggleImmersive } from '../core/immersive.js';
import { plDetailBackdrop, closePlaylistDetail } from './playlist-detail.js';
import { lyricsSearchBackdrop, closeLyricsSearch } from './lyrics-search.js';
import { soundBackdrop, closeSoundPanel } from './sound-panel.js';

export function initKeyboard() {
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !plDetailBackdrop.hidden) {
      closePlaylistDetail();
    } else if (e.key === 'Escape' && !lyricsSearchBackdrop.hidden) {
      closeLyricsSearch();
    } else if (e.key === 'Escape' && !soundBackdrop.hidden) {
      closeSoundPanel();
    } else if (e.key === 'Escape' && document.activeElement && document.activeElement.id === 'search-input') {
      document.activeElement.blur(); // 검색창 입력 취소
    } else if (e.key === 'Escape' && document.body.classList.contains('immersive') && !document.fullscreenElement) {
      exitImmersive();
    } else if ((e.key === 'f' || e.key === 'F') && !e.ctrlKey && !e.altKey && !e.metaKey
      && (e.target.tagName !== 'INPUT' || e.target.type === 'range')) {
      toggleImmersive(); // f: 전체화면 토글 (입력창 타이핑 중에는 무시 — 볼륨 슬라이더 포커스는 예외)
    }
  });
}
