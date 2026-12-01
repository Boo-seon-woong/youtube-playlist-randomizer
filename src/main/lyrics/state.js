// 가사 공유 상태 — 지금 곡·가사·설정을 여러 가사 모듈이 같이 읽고 쓴다(한 객체라 모듈 사이 순환 require가 없다).
// settings·data는 바뀔 때 늘 새 객체로 교체한다(제자리 수정 없음) — 창에 보낼지를 참조 비교로 정한다.
module.exports = {
  settings: null, // 플로팅 창·가사 설정 (lyrics/settings.js가 정규화해 채운다)
  state: { id: '', title: '', artist: '', status: 'idle', progress: 0, duration: 0, coverUrl: '', volume: 100 }, // 지금 곡 재생 상태
  data: null, // 지금 곡에 보이는 가사
  key: '', // 지금 곡의 캐시 키 (lyricStateKey)
  cache: new Map(), // key → 가사
  searchAlternatives: new Map(), // key → { alternatives: [후보], extras: Promise<[후보]> }
  // 저장본 → 표시 중인 연결: key → Promise<가사|null> (그동안 창에는 '가사 연결 중')
  storeConnecting: new Map(),
  store: null, // LyricsStore — 게스트 로컬 재생목록 곡만 (lyrics/index.js init에서 만든다)
  asrReady: false, // 음성 인식 실행 파일·모델이 있다
  // 볼륨은 렌더러가 소유하므로 단축키는 단계 변경만 요청하고, 새 값이 상태로 돌아오면 가사 창에 띄운다
  pendingVolumeFlash: false,
};
