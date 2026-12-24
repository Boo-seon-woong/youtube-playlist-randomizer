// 코어 → 화면 알림. 코어 모듈은 화면 모듈을 import하지 않고 여기로 알리고, 화면이 init()에서 구독한다.
// 동기 호출이라 예전의 직접 호출(renderQueue() 등)과 실행 순서가 같다.
//
// 이벤트 목록
//   'library'            저장 재생목록·계정 재생목록·재생 중 표시가 바뀜 → 사이드바 다시 그리기
//   'account'            로그인 상태가 바뀜 → 상단 바 계정 표시
//   'queue'              대기열 전체가 바뀜 → 대기열 다시 그리기
//   'queue:current'      지금 곡 위치만 바뀜 → 강조 표시
//   'queue:titles'       제목 캐시가 채워짐 → 대기열 제목 갱신
//   'queue:status'(text) 대기열 머리글의 곡 수/불러오는 중 문구
//   'track:fallback'(id) / 'track:unplayable'(id)  곡 표시(직접 재생 · 재생 불가)
//   'nowplaying'(id, title, author, badge)  하단 바의 현재 곡
//   'np:badge'(text)     하단 바의 '직접 재생' 배지 문구
//   'show-player'        재생/전체화면이 시작됨 → 중앙의 곡 구성 오버레이를 닫는다
//   'sources'            새 재생목록(묶음)이 재생됨 → 추천 패널이 열려 있으면 다시 불러온다
//   'playlist:added'(pl, item)  저장 재생목록에 곡을 더함 → 그 재생목록을 보는 중이면 행 추가
//   'volume:show'        볼륨을 만지는 중(값이 그대로여도) → 화면에 볼륨 표시
//   'volume' / 'theme' / 'lyrics-view' / 'lyrics-settings' / 'adblock'  설정 화면 다시 칠하기

const handlers = new Map();

export function on(name, fn) {
  if (!handlers.has(name)) handlers.set(name, []);
  handlers.get(name).push(fn);
}

export function emit(name, ...args) {
  for (const fn of handlers.get(name) || []) fn(...args);
}
