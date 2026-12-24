# 아키텍처 및 기술 노트

## 구성 파일

v2.0.0에서 평평한 저장소를 `src/`(Electron·Node 쪽)와 `web/`(화면)로 나눴다(이전 코드는 `legacy/v1.48.0` 브랜치).
`package.json`의 `main`은 `src/main/index.js`. 루트 기준 경로(web/·models/·asr/)는 전부 `src/paths.js`(`ROOT`·`WEB_DIR`·`MODELS_DIR`·
`ASR_DIR`·`SRC_DIR`)에서 가져온다 — 동봉 자원(models·asr·아이콘)은 루트에 그대로 있다.

| 파일 | 역할 |
|---|---|
| `src/main/index.js` | 메인 프로세스 시작점 — 명령줄 스위치(백그라운드 절전 끄기 등), 앱 수명 주기, `whenReady`에서 각 모듈의 `registerIpc()`를 잇기만 한다 |
| `src/main/context.js` | 여러 모듈이 같이 보는 참조(`port`·`mainWindow`·`lyricsWindow`·`lyricsSettingsWindow`·`analysisWindow`·`webviewWC`). 값은 주인 모듈만 쓰고 나머지는 읽기만 — 모듈끼리 서로 require하지 않으려고 |
| `src/main/server.js` | 로컬 정적 서버 — **`web/`만** 제공한다(오류 153 때문에 `file://` 대신 `http://127.0.0.1:<임의 포트>`) |
| `src/main/store.js` | userData JSON: `playlists.json`·`titles.json`·`settings.json` 저장 IPC |
| `src/main/window.js` | 메인 창 만들기(임베드 프레임마다 가드·UI 숨김, 웹뷰 프리로드), 전체화면·커서 IPC |
| `src/main/embed.js` | 임베드 자체 UI 제거(`hideEmbedChrome`·`refreshEmbedChrome`, 임베드용 `AD_PRUNE_SNIPPET`)·화질 상한(`qualityCapSnippet`, `mainEmbedQuality`/`capMainEmbed`) |
| `src/main/fallback.js` | 직접 재생 웹뷰 — CDP 광고 제거 연결, `fallback:prepare`(곡 열기 준비 + 게스트 새 방문자), 신뢰 클릭, f 키 / 메인 창 추적 도메인 차단(`AD_URL_PATTERNS`) |
| `src/main/audio/guard.js`, `audio/recovery.js` | 오디오 가드 주입·상태(`buildWebviewPreload`, `pushAudioState`) / 크로미움 가짜 출력 감지·복구(`enableChromiumAudioLog`, `checkAudioLog`, `resetAudioOutputIfNeeded`) |
| `src/main/youtube/` | `innertube.js`(인증 헤더 `authHeaders`·API 키 `getInnertubeCfg`·트리 탐색 `findKey`/`findToken`), `video.js`(oEmbed 제목 + 캐시, 음악 카드·설명란), `playlist.js`(전곡 수집·`playlist:meta`·`collectPlaylistNodes`), `account.js`(로그인 창·계정 재생목록·곡 추가), `search.js`(동영상 검색·`catalog:*` IPC·추천) |
| `src/main/lyrics/` | 가사 기능 — `state.js`(공유 상태, settings·data는 늘 새 객체로 교체), `settings.js`, `window.js`(플로팅 창·설정 팝업, `sendLyricsToWindow`/`sendLyricsToMain`), `worker.js`(가사 워커 관리), `foreign.js`(발음·웹 번역 `augmentForeignLyrics`), `sync.js`(자동 싱크 엔진 연결·`othersInFront`), `capture.js`(미리 듣기 창·실시간 받기), `persist.js`(가사 저장소 연결), `activate.js`(`activateLyrics`·`applySyncResult`), `manager.js`(지금 곡 가사·미리 찾기·검색/선택/붙여넣기), `offsets.js`, `presets.js`, `controls.js`(전역 단축키·창 끌기/크기), `index.js`(초기화·IPC·단축키·종료 전 저장 — main index.js는 이것만 부른다) |
| `src/preload.js` | contextBridge — 렌더러에 `store` / `titles` / `playlist` / `uiSettings` / `appinfo` / `winctl` / `lyrics` / `lyricsStorage` / `lyricsctl` / `lyricsOverlay` / `fallbackctl` / `account` / `ytsearch` / `recs` API 노출(렌더러는 늘 `window.x`로 쓴다) |
| `src/worker/lyrics-worker.js` | 가사 워커(예전 `mt-worker.js`) — 일본어 발음(`pron`)·자동 싱크 음성 인식/정렬(`asr`/`align`) 유틸리티 프로세스, IDLE 우선순위, 5분 유휴면 종료 |
| `src/inject/audio-guard.js`, `src/inject/analysis-capture.js` | 유튜브 프레임에 심는 코드 — 볼륨 상한·소리 받기 / 미리 듣기 소리 받기 |
| `src/lib/` | Electron 비의존 순수 Node 모듈(요청 함수는 main이 넘긴다): `lyrics-search.js`·`lyrics-sources.js`(가사 검색·출처), `lyrics-align.js`(정렬), `lyrics-store.js`(가사 저장소), `lyrics-sync.js`(`SyncEngine`), `web-translate.js`(웹 번역), `pronounce.js`(일본어 발음), `asr.js`(whisper 실행기), `playlist-recs.js`(재생목록 단위 추천 — 두 가수를 함께 담은 공개 재생목록에 같이 실린 곡), `ad-netprune.js`(직접 재생 광고 제거 — 웹뷰에 CDP Fetch를 걸어 워치페이지 HTML·`/player` 응답의 광고를 페이지가 받기 전에 '광고 없음' 자리표시로 바꾼다, 페이지 안 무조작·유튜브 감지기 0건 실측; 게스트 새 방문자 `resetGuestVisitor`), `youtube-catalog.js`(유튜브식 검색·채널·재생목록 정보) |
| `web/js/` (렌더러, 브라우저 기본 ES 모듈 — 번들러 없음) | 진입점 `main.js`가 각 모듈의 `init()`을 순서대로 부르고 시작 시 저장값을 복원한다(최상위에서는 DOM 조회·선언만 — 순환 import에서도 TDZ 오류가 없게). `core/` = 재생·데이터·상태(임베드 `player.js`, 자체 대기열 `queue.js`, 재생목록→대기열 `sources.js`, 직접 재생·오디오 게이트·차단 안내 `fallback.js`, `volume.js`, `immersive.js`, 저장 재생목록·내 편집 `playlists.js`, `account.js`, `theme.js`/`layout.js`/`settings.js`, 최근 재생 `recent.js`, 가사 보기 오버레이 `lyrics-view.js`, 플로팅 가사 창 설정 상태 `lyrics-settings.js`, 지금 곡 상태 `now-playing.js`) — 화면 모듈을 import하지 않고 `core/events.js`(동기 on/emit)로 알린다. `views/` = 화면 전환 `router.js` + 페이지(`home.js`·`search.js`·`library.js`(+`library-items.js`)·재생목록 `browse.js`·`channel.js`·설정 `settings-panel.js`) + 사이드바(+`sidebar-dnd.js`)·대기열/추천 탭·세부 정보·사운드 창·재생목록에 추가 메뉴·하단/상단 바·키보드·가사 검색. `ui/` = 아이콘·토스트·우클릭 메뉴·DOM 도우미. 가변 상태는 소유 모듈 하나가 `export let`(읽기 전용 실시간 바인딩)으로 내보내고, 다른 모듈은 그 모듈의 setter로만 바꾼다 |
| `web/index.html`, `web/app.css`, `web/styles.css` | 메인 창 — Spotify를 참고한 다크 테마: 상단 바(뒤로/앞으로·검색·계정) + 왼쪽 사이드바(메뉴·보관함 트리·설정) / 가운데 페이지 / 오른쪽 대기열·추천 탭 + 하단 전폭 재생 바 |
| `web/lyrics.html`, `lyrics.css`, `lyrics.js` | 투명 플로팅 가사 창(일반 script) — 왼쪽 미러 영상(임베드가 막힌 곡은 썸네일, 곡 정보 오버레이·재생바·재생/볼륨 컨트롤) + 오른쪽 이전/현재/다음 블록(줄마다 칩 배경), 마우스를 올리면 설정(톱니) 버튼만(검색·재시도·숨기기는 제거 — 가사 검색은 메인 창, 표시 토글은 Alt+3/설정), 드래그 위치 저장 |
| `web/lyrics-settings.html/.css/.js`, `web/analysis.html` | 플로팅 창 톱니로 여는 설정 팝업 / 미리 듣기 임베드를 띄우는 숨은 창 페이지 |

## 화면 구성 — 내비게이션 (v2.0.0)

세 패널(저장 목록 / 플레이어 / 대기열) 구성을 **페이지를 오가는 구성**으로 바꿨다. 가운데 영역은 `views/router.js`가 바꾸는
페이지(`<section class="page" data-page="…">` — 홈 `home`·검색 `search`·보관함 `library`·재생목록 `playlist`·채널 `channel`·
설정 `settings`·지금 재생 `nowplaying`)이고, 각 화면 모듈이 `registerPage(name, show)`로 등록한다.

- `navigate(name, params, {replace})`가 뒤로/앞으로 기록(최대 50개, 페이지별 스크롤 위치 기억)을 쌓고 `body.route-<name>`을 붙인 뒤
  `applyLayout()`을 부른다. 같은 화면을 다시 열면 기록을 늘리지 않고 다시 그린다. 뒤로/앞으로 = 상단 바 버튼·**Alt+←/→**·마우스
  뒤로/앞으로 버튼(3/4). Esc는 화면 이동이 아니라 맨 위 대화 상자 닫기.
- 왼쪽 사이드바 위쪽 메뉴(홈·검색·보관함·지금 재생), 아래에 보관함 트리(아래 "사이드바 폴더"), 맨 아래 설정. 오른쪽 패널은
  **재생 대기열 / 추천 탭**(추천은 예전 하단 토글 패널). 설정은 예전 모달 → 설정 페이지, 곡 구성·검색은 예전 플레이어 위
  오버레이 → 페이지.
- **영상은 '지금 재생' 페이지나 전체화면(몰입)일 때만 보인다** — `videoVisible()`(core/layout.js) = `body.route-nowplaying` 또는
  `body.immersive`. 영상 레이어 `#player-wrap`은 페이지가 아니라 고정 레이어다(DOM에서 옮기면 iframe이 다시 로드된다). 그 밖의
  화면에서는 `body.video-hidden`이 `#player-wrap`을 0×0으로 접고(`display:none`이면 직접 재생 웹뷰가 끊긴다), 직접 재생 웹뷰는
  `position:fixed` 640×360·`opacity:0`·`z-index:-1`로 그려 둔다(크기 0이면 광고 건너뛰기 버튼도 크기 0 — v1.46.1 교훈). 접혀 있는
  동안 임베드는 144p 상한(아래 "자원 사용 줄이기"). 재생을 시작하거나 다른 화면을 봐도 영상은 저절로 드러나지 않는다(사용자 결정
  2026-10-13) — '지금 재생'으로 가는 것은 사용자 클릭(메뉴·하단 바 영상 버튼·홈 카드·가사 보기 버튼)뿐. 예전 '영상 최소화'
  (`layout.centerMin`, 최소화 버튼, `body.center-min`)는 이것으로 대체됐고 저장값은 `restoreLayout`이 버린다. `centerCollapsed()`는
  `!videoVisible()`로 남아 있다.
- **홈**(`views/home.js`): 지금 재생 중인 곡 카드(영상 보기·가사 보기), 최근 재생한 재생목록·폴더(`core/recent.js` — 재생목록
  `{kind:'playlist', listId, name, thumb}`, 폴더 `{kind:'folder', name, path}`, settings.json `recent`), 내 보관함 바로가기, 처음 쓰는
  사람에겐 시작 안내.
- **보관함**(`views/library.js`, 공용 `library-items.js`): 저장한 재생목록·폴더를 카드 그리드로. 폴더를 누르면 그 안으로 들어가고
  경로(브레드크럼)를 보여 준다. 카드를 폴더 카드나 경로의 상위 폴더 위로 끌어 놓으면 그 폴더로 옮긴다(순서 바꾸기는 사이드바 트리에서).
  폴더 표지 = 하위 재생목록 썸네일 2×2 콜라주 + 폴더 색(`folder.color`, 8가지 `FOLDER_COLORS`, 우클릭으로 고름, playlists.json에 저장).
  사이드바 트리·보관함 그리드·홈이 같은 표지를 쓴다.

## 유튜브식 검색 · 채널 (v2.0.0)

- 엔진 `src/lib/youtube-catalog.js`(`createCatalog({innertube})` → `search(query, {type, continuation})`·`channel(id, {tab,
  continuation})`·`playlistInfo(listId)`; 순수 Node — 요청은 main이 넘기는 `innertube(endpoint, body)`로만, 로그인 상태면 main이
  인증 헤더를 섞는다). main `src/main/youtube/search.js`가 `catalog:search`/`catalog:channel`/`catalog:playlist` IPC로, preload가
  `ytsearch.search/channel/playlistInfo`로 노출. 파서는 픽스처(`test/fixtures/catalog/`)로 `test/youtube-catalog.test.js`가 시험한다.
- 검색 페이지(`views/search.js`): 탭 전체·노래·동영상·재생목록·채널, 끝까지 내리면 이어받기(continuation). **유튜브 기본(필터 없는)
  검색은 거의 영상만 주므로 '전체'는 `type:'all'` + 재생목록 검색 + 채널 검색을 동시에 보내 섞는다.** 같은 검색어·탭으로 돌아오면
  (뒤로 가기) 다시 받지 않는다.
- 채널 페이지(`views/channel.js`): 검색 결과·곡의 게시자 이름에서 들어온다. 탭 동영상(최신순)·인기·발표곡·재생목록·홈 — 채널에 없는
  탭은 숨긴다('- Topic' 채널은 홈 탭뿐). 채널 탭의 영상에는 게시자 이름이 비어 있어 `header.name`으로 채운다.
- 검색·채널에서 찾은 재생목록은 재생목록 페이지로 열고 보관함에 저장할 수 있다(`savePlaylistToLibrary` — 링크만, 이미 있으면 알리기만).
  **`thumb`는 11자 영상 id로만 저장한다** — 검색 결과의 thumb는 이미지 주소라 쓰지 않고 `firstVideoId`나 id 꼴인 값만. 유튜브 자동
  믹스(`RD…`)는 저장할 수 없다(`canSaveList`).

## 사이드바 폴더 (playlists.json 구조)

저장된 재생목록은 Windows 탐색기처럼 드래그로 폴더에 정리할 수 있다.
폴더 안에 폴더를 넣을 수 있으며 중첩 깊이 제한은 없다 (`items`가 재귀 구조).

```json
[
  { "type": "playlist", "name": "이름", "url": "https://…list=PL…", "listId": "PL…" },
  { "type": "folder", "name": "폴더명", "open": true, "color": "#…", "items": [ /* playlist 또는 folder 항목들 */ ] }
]
```

- **새 폴더는 우클릭 컨텍스트 메뉴로 원하는 위치에 바로 만든다** (`createFolder(arr, index)`):
  폴더 행 → 그 폴더 안, 재생목록 행 → 같은 위치(바로 아래), 목록 빈 공간·상단 + 버튼 → 최상위.
  어느 경로든 만들자마자 인라인 이름 입력으로 들어간다. 재생목록 행 메뉴에는 재생/셔플/수정/삭제도 있다.
- HTML5 드래그 앤 드롭은 **드롭 위치로 의미가 갈린다** (`dropZoneFor`):
  행의 **위/아래 가장자리 25%**에 놓으면 단순 **순서 이동**(그 행의 앞/뒤에 삽입 — 같은 배열이든
  다른 폴더든 대상 행이 속한 위치로 이동, 삽입선으로 표시), 행 **가운데 50%**에 완전히 겹치면
  **병합** — 재생목록→재생목록 = 그 자리에 새 폴더로 묶기(즉시 이름 입력),
  재생목록/폴더→폴더 = 그 폴더 안으로 이동(폴더 중첩). 목록 빈 공간 = 루트로 이동.
  폴더→재생목록은 가장자리(순서 이동)만 허용된다. 순서 이동 삽입 시 **source를 먼저 제거한 뒤
  target 위치를 다시 찾아야** 같은 배열 안에서 인덱스가 밀리지 않는다.
  폴더를 자기 자신·자기 하위 폴더 안으로 넣는 순환은 `folderContains`로 차단한다.
- 렌더링은 재귀(`renderList` 안 `renderInto`)이며 들여쓰기는 깊이×24px 인라인 margin.
- 폴더 열림/닫힘 상태는 별도 caret 없이 **아이콘 모양(닫힌 폴더 ↔ 열린 폴더)**으로 표시한다
  (caret 컬럼을 두면 같은 깊이의 재생목록 행과 정렬이 어긋난다).
- `type` 없는 구버전 항목은 로드 시 `type:"playlist"`로 자동 마이그레이션 (`normalizeItems`, 재귀).
- 폴더 삭제 시 안의 항목은 한 단계 위(부모 배열의 그 자리)로 이동한다 (비파괴).
- 이름/링크는 연필 버튼의 인라인 폼으로 수정하며, 링크 수정 시 `listId`를 다시 추출한다.
- (v2.0.0) 사이드바 행을 누르면 재생목록 페이지가 열리고, 폴더 행에는 색(`color`, 선택)과 보관함과 같은 표지가 붙는다.
  같은 데이터를 보관함 페이지가 카드 그리드로도 보여 준다(위 "화면 구성"). 데이터 모델은 `web/js/core/playlists.js`,
  트리 그리기는 `views/sidebar.js`, 드래그 앤 드롭은 `views/sidebar-dnd.js`(보관함 카드·경로도 같은 `makeDropTarget`을 쓴다).

### 재생목록 썸네일·곡 수 (`thumb` / `count` 필드)

각 재생목록 행에 첫 영상 썸네일(`i.ytimg.com/vi/<thumb>/mqdefault.jpg`)과
부제("재생목록 · N곡")를 표시한다. `playlist:meta` IPC(`fetchPlaylistMeta`)가 재생목록 페이지 **첫 페이지만** 요청해
첫 곡 ID와 총 곡 수를 얻고, 값은 `playlists.json`의 `thumb`/`count`에 캐시된다.

- 없는 항목만 앱 시작·추가 시 백그라운드로 수집하고, 재생 시 전곡 수집 결과로 최신화.
- 링크 수정으로 `listId`가 바뀌면 `thumb`/`count`를 비워 재수집한다.
- **곡 수 텍스트("동영상 N개")는 ytInitialData의 header 서브트리에서 문자열 완전일치로만
  찾는다** (`findVideoCountText`). 페이지 HTML 전체를 정규식으로 긁으면 UI 언어팩의
  "동영상 1개..." 같은 가짜 매치가 먼저 걸린다 (실제로 겪은 버그).

## 재생목록 페이지 (사이드바 클릭 ≠ 재생)

사이드바·보관함의 재생목록을 클릭하면 바로 재생하지 않고 **재생목록 페이지**(`views/browse.js`, `#browse-panel` —
v2.0.0부터 라우터 페이지 `playlist`, 예전엔 플레이어 위 오버레이)에 곡 구성만 보여준다(`openPlaylistPage` → `navigate('playlist')`
→ `openBrowse`). 검색·채널에서 고른 유튜브 재생목록도 같은 페이지로 연다. 재생 중인 대기열(셔플 순서 포함)을 덮어쓰지 않고
다른 재생목록을 살펴보기 위한 것으로, 오른쪽 대기열 탭은 항상 "지금 재생 중인 것"만 가리킨다.

- `openBrowse(pl)`이 재생과 같은 스트리밍 수집(`fetchFirst` → `fetchMore` 반복)으로 곡을 받아
  도착하는 대로 행을 이어 붙인다(`appendBrowseRows` — 배치마다 전체 재렌더 없음). `browseToken`으로
  닫기/다른 목록 열기 시 진행 중인 수집을 중단한다.
- (v1.x) 오버레이는 `#search-panel`과 같은 z-index 층에 DOM상 앞에 두어 검색 패널이 위에 그려졌다. v2.0.0에서는 둘 다
  페이지라 해당 없음. 영상 레이어는 페이지와 별개로 그대로 있으므로 재생은 끊기지 않는다.
- 화면의 **재생 / 셔플 재생** 버튼, 또는 곡 행 클릭(그 곡부터 순서대로)이 `playFromBrowse` →
  `playPlaylist(listId, shuffle, preset)`를 부른다. 전곡을 이미 받았으면 `preset.items`로 넘겨
  **재수집 없이** 즉시 대기열을 만들고, `preset.startId`로 시작 곡을 정한다. v2.0.0부터 재생을 시작해도
  **보고 있는 페이지는 그대로**다(영상은 '지금 재생'에서만 — 위 "화면 구성"). (v1.x에서는 `playPlaylist`·대기열 곡 클릭·
  검색/추천의 "지금 재생"·몰입 진입이 `closeBrowse()`로 오버레이를 닫아 중앙을 영상으로 되돌렸다.)
- 행의 셔플 아이콘과 우클릭 메뉴의 재생/셔플 재생은 예전처럼 즉시 재생하는 지름길로 남겨 두었다.

## 링크 없는 재생목록 · 유튜브 재생목록 합치기 · 좋아요 (2026-12)

사용자 요청: "재생목록을 만드는 데 유튜브 링크가 필수가 아니었으면" + "나중에 링크를 넣어 그 유튜브 재생목록과 합치기" + 좋아요.

- **링크 없는 재생목록**: 사이드바 추가 폼·우클릭 "새 재생목록"·추가 메뉴의 "새 재생목록 만들어 담기"에서 링크를 비우면
  `{type:'playlist', name, listId:'local-<랜덤>', count}`(`newLocalListId`, 판별 `isLocalOnly`). 곡은 전부 내 편집
  `edits.added`에 담긴다 — 받을 원본이 없으니 `fetchFirstPage`가 빈 첫 페이지를 돌려주고 재생·곡 구성·폴더 재생은 그대로
  `addedTail`로 곡을 붙인다(별도 경로 없음). `count`/`thumb`은 원본 수집(`fetchMissingMeta` — 로컬은 건너뜀) 대신
  `refreshLocalMeta`가 편집에서 바로 센다. 곡 구성의 "내가 더함" 표시·편집 요약·델타 복사·"편집 초기화"는 숨긴다(곡 전부가 내 곡).
- **합치기**(사용자 결정: 기존 '내 편집' 방식을 쓰되 링크 전에 담은 곡이 앞): 링크 없는 재생목록의 이름/링크 수정에서 링크를
  넣으면 `linkYouTubePlaylist` — `edits.added` → `edits.head`로 옮기고 `listId`/`url`을 유튜브 재생목록 것으로 바꾼다.
  `withHead`가 첫 페이지 앞에 head를 붙이고 `dropRemoved`가 원본 페이지에서 head 곡을 거른다(중복 방지). 그 뒤에 더한 곡은
  평소처럼 `added`(끝). 이미 보관함에 있는 유튜브 재생목록은 합치지 않는다(같은 listId 두 항목 방지). 키가 바뀌므로
  `playlist:relinked` 이벤트로 최근 재생(`recent.js`)·재생 중 표시/곡 출처(`renameSource`, sources.js)·열린 곡 구성을 옮긴다.
  가사 저장소는 head도 `<listId>#added` 가상 목록에 넣는다(`editIds`, lyrics-store.js). 옛 `local-…` 목록은 같은 저장에서
  빠지지만 정리(gc)가 3초 뒤라 그사이 새 가상 목록이 곡을 이어받아 가사가 지워지지 않는다.
- **좋아요**(사용자 결정: 앱 안에만 — 유튜브 계정에 보내지 않음): `liked:true`인 링크 없는 재생목록 "좋아요한 곡" 하나.
  처음 누를 때 보관함 맨 위에 생기고(`toggleLike`), 최근 누른 곡이 맨 위. 하단 재생 바 현재 곡 옆 ♡(`#np-like`)와
  검색·곡 구성·대기열 곡 메뉴의 "좋아요/좋아요 취소"(`songMenuExtras`, add-to-playlist.js). 행의 삭제 버튼은 없고(실수 방지)
  우클릭 삭제만. 상태 변경은 `likes` 이벤트.

## 재생 구조: 자체 대기열

유튜브 iframe 플레이어의 내장 재생목록은 곡 삭제·순서 제어가 불가능하고 200곡까지만
노출된다. 그래서 앱은 **곡 ID 배열(대기열)을 직접 관리**하고, 재생은 곡 단위
`loadVideoById()`로 제어한다:

- 곡 종료(`ENDED`) → 다음 곡, 마지막 곡 이후 처음부터 반복
- `onError` → 폴백 재생으로 전환 (아래 참고)
- 워치독 2단: 8초째 시작 못 함(state -1/5) 또는 **15초째 버퍼링(state 3)에서 진행 0**
  → 폴백 재생으로 전환 ("아예 재생이 안 되는 곡" 방지)
- 셔플 = 배열 Fisher–Yates 셔플, 삭제 = `splice`
- **끼워 듣기(2026-12, 사용자 신고 — 검색한 곡을 재생하면 당연하다는 듯 듣던 재생목록에 섞였다)**: 검색·추천·곡 구성의
  "지금 재생"(`playVideoNow`)은 그 곡을 현재 곡 바로 뒤에 **임시로** 넣고(`interlude = {id, at, returnId, resumeSec}` — 자리는 id가 아니라 위치 `at`으로 안다(같은 곡이 대기열에 또 있어도 맞는 줄이 빠지게; 앞쪽에 넣을 때는 `insertIntoQueue`가 `queueIndex`·`at`을 민다), 대기열에
  "끼워 듣기" 표시) 바로 튼다. 끝나거나 다음/이전으로 넘기면(`stepTrack` → `endInterlude`) 그 곡을 대기열에서 빼고 듣던 곡을
  멈춘 지점 2초 전부터 이어 튼다(임베드 `loadVideoById({startSeconds})`, 직접 재생 `&t=`). 대기열의 다른 곡을 고르면 조용히 뺀다.
  끼워 듣는 중 또 "지금 재생"이면 그 자리를 바꾼다. 대기열에 남기려면 "다음에 재생"(`playNextVideo`)·"대기열에 추가".
  대기열이 비어 있으면 그 곡만으로 대기열을 만든다.

## 전곡 수집 (200곡 제한 우회, 스트리밍 로드)

`getPlaylist()`는 앞 200곡만 반환하므로, 재생목록 웹페이지의 `ytInitialData`를 파싱하고
InnerTube `youtubei/v1/browse` continuation을 따라가 전곡(ID·제목·아티스트)을 가져온다.
API 키 불필요 (페이지에 내장된 공개 키 사용).

**전곡 완료를 기다리지 않는다** — 첫 페이지(~100곡)가 도착하면 그 즉시 대기열을 만들어
재생/셔플을 시작하고(`playlist:fetchFirst`), 나머지는 continuation을 백그라운드로 반복 호출해
(`playlist:fetchMore`) 도착하는 대로 대기열에 이어 붙인다. 453곡 기준 클릭→재생이
약 3초→1.7초로 단축 (재생목록이 길수록 격차 커짐, 100곡당 continuation ~0.5초).

- 셔플 재생 중 뒤늦게 도착한 곡은 **아직 재생하지 않은 구간에 무작위 삽입**된다.
- 로드 도중 다른 재생목록을 시작하면 `loadToken` 불일치로 이어받기 루프가 중단된다.
- 곡 수 배지/썸네일 메타는 전곡 확보 후에 갱신·저장한다.
- 대기열 썸네일은 `loading=lazy`라 원래 비동기 — 로드 속도의 병목은 continuation 대기였다.
- 2026-08 현재 페이지는 신형 **`lockupViewModel`** 구조를 사용한다
  (`contentId`, `lockupMetadataViewModel.title.content`,
  `metadataRows[0].metadataParts[0].text.content`). 구형 `playlistVideoRenderer`도 병행 지원.
- continuation 토큰은
  `continuationItemViewModel.continuationCommand.innertubeCommand.continuationCommand.token`처럼
  중첩 위치가 자주 바뀌므로 **심층 탐색으로 찾는다** (경로 하드코딩 금지).
- **수집 범위는 "영상 항목이 들어 있는 첫 배열"로 제한한다** (`collectPlaylistNodes`). 재생목록
  응답에는 곡 목록 말고도 "맞춤 동영상" 같은 섹션이 함께 실려 있고 섹션마다 자기 continuation
  토큰을 갖는다. 예전처럼 트리 전체를 훑으면 두 가지가 어긋났다(2026-08 실측):
  1. 섹션의 추천 영상이 재생목록 곡으로 딸려 들어와 **실제보다 곡이 많아짐**
  2. **100곡 이하 재생목록은 곡 목록 토큰이 아예 없어서**(한 페이지에 다 실리므로) 처음 발견한
     섹션 토큰을 다음 페이지로 오인해 따라갔다 — 25곡·50곡·100곡짜리 공개 재생목록에서 확인.
     추천 곡이 뒤에 붙고, 반대로 토큰 순서가 바뀌면 남은 곡을 못 받아 **실제보다 적어짐**.
  규칙은 배열 단위라 `lockupViewModel`/`playlistVideoRenderer` 어느 쪽이든, 경로가 바뀌어도 동작한다.
  검증(공개 재생목록 8종): 25/25, 50/50, 100/100, 117/118, 380/382, 448/449 — 남는 1~2곡 차이는
  유튜브가 목록에 아예 렌더하지 않는 비공개·삭제 곡이다(응답에 없으므로 앱에서 더 할 수 있는 게 없다).
  같은 곡이 연속으로 두 번 들어 있는 재생목록도 실재하므로(448곡 중 3건) **중복 제거는 하지 않는다**.
- 첫 페이지 수집 실패 시 iframe `cuePlaylist` → `getPlaylist()` 방식(최대 200곡)으로 자동 폴백.

## 구글 계정 연동 (게스트 모드 ↔ 로그인)

기본 상태는 **게스트 모드**다 — 로컬 `playlists.json`의 링크만으로 동작하며 상단 바에
"게스트 모드" 배지와 **로그인** 버튼이 보인다. 로그인해도 로컬 목록은 그대로 유지되고,
그 **위에** 계정 섹션("내 YouTube 플레이리스트")이 추가로 표시될 뿐이다.

- **로그인 방식**: OAuth/API 키 없이, 별도 `BrowserWindow`로 구글 로그인 페이지를 띄워
  사용자가 직접 로그인하게 한다. 구글은 임베디드 브라우저 로그인을 차단하는데 **크롬 UA
  위장으로는 부족**하다(Sec-CH-UA·크롬 전용 API 검사 — 실측). 그래서 로그인 흐름 전체에
  **Firefox UA + Sec-CH-UA 헤더 제거**(accounts.*는 항상, 나머지 구글 도메인은 로그인 창
  요청만) + `AutomationControlled` 비활성화를 적용한다. 그래도 구글이 간헐적으로 거부할 수
  있으며(구글 공식 안내는 OAuth/PWA 전환 — GCP 클라이언트 ID가 필요해 본 앱 설계와 충돌),
  재시도하면 성공한다. `SAPISID` 쿠키가 생기면 성공으로 판단하고 1.5초 뒤 창을 닫는다.
- **로그인 유지**: 쿠키는 기본 세션에 저장되어 재시작 후에도 유지된다. 크로미움의 지연
  저장 때문에 로그인 직후 앱을 닫으면 유실될 수 있어 **로그인 성공 직후와 종료 전에
  `cookies.flushStore()`로 즉시 디스크에 기록**한다 — 한 번 성공하면 계속 로그인 상태.
- **인증 호출**: 이후의 유튜브 요청은 웹 클라이언트와 동일한
  `Authorization: SAPISIDHASH <ts>_<SHA1(ts + SAPISID + origin)>` + `Cookie` + `X-Origin`
  헤더로 인증한다(`authHeaders()`). 이 헤더는 **기존 재생목록 수집·메타 조회에도 항상
  섞어 보내므로**, 로그인하면 비공개 재생목록(나중에 볼 동영상 WL, 좋아요 LL 포함)도 재생된다.
- **계정 재생목록**: `feed/playlists` 페이지의 ytInitialData + `browse` continuation으로
  전체 목록(제목·썸네일·곡 수)을 수집한다. 신형 `lockupViewModel`(LOCKUP_CONTENT_TYPE_PLAYLIST)과
  구형 `gridPlaylistRenderer` 병행 지원. 계정 목록은 **playlists.json에 저장하지 않고**
  실행/로그인 때마다 새로 불러온다(원본이 유튜브 계정이므로). 사이드바에서 드래그·수정·삭제
  대상이 아니며 재생/셔플만 가능. 계정 폴더는 **접힌 상태로 시작한다**(`accountOpen = false`) —
  앱을 켜거나 로그인한 직후에 로컬 목록이 먼저 보이게 하기 위해서다. 헤더 행을 누르면 펼쳐지고,
  이 상태는 저장하지 않으므로 다시 실행하면 또 접혀 있다.
- **검색**: 상단 바 검색창 → 검색 페이지(InnerTube `search`, 비로그인도 동작 — v2.0.0부터 유튜브식으로 영상·채널·재생목록을
  함께, 위 "유튜브식 검색"). 곡 단위로 **지금 재생**(끼워 듣기 — 아래 "자체 대기열") / **다음에 재생** / **대기열에
  추가** / **재생목록에 추가**(저장한 재생목록 = 내 편집, 로그인 시 계정 재생목록) / **좋아요**를 지원한다.
- **곡 추가**: InnerTube `browse/edit_playlist`(`ACTION_ADD_VIDEO`) — 유튜브 웹의
  "재생목록에 저장"과 동일한 엔드포인트. 좋아요 목록(LL)은 이 API로 추가할 수 없어 대상에서 제외.
- **로그아웃**: 세션 쿠키 전체 삭제(`clearStorageData`) → 게스트 모드로 복귀.
- InnerTube API 키/클라이언트 버전은 유튜브 홈 페이지에서 1회 추출해 캐시(`getInnertubeCfg`).

## 추천 곡 (재생목록 단위, v1.42.0 — 게스트도 동작)

오른쪽 패널의 **'추천' 탭**(v2.0.0 — 예전엔 하단 재생 바의 별 버튼으로 여닫는 하단 패널). **지금 재생 중인 재생목록(폴더 재생이면 폴더 안 전부)의 곡과
잘 어울리는 곡**을 보여준다(`views/recs.js`). 엔진은 `src/lib/playlist-recs.js`(Electron 비의존 순수 Node — 재생목록
검색·수집 함수는 `src/main/youtube/search.js`가 넘긴다), 렌더러는 대기열 곡 `{id,title,author,seconds}`를 `recs:fetch`로 보낸다.

- **방식 — 재생목록 동시 등장**(Spotify식 item-item 협업 필터링을 유튜브 공개 재생목록으로):
  1. 우리 재생목록에서 **서로 다른 두 가수**를 뽑아(곡 수의 제곱근 가중 무작위, 12쌍) "가수A 가수B"로 재생목록을
     검색한다(InnerTube `search`, 재생목록 필터 `EgIQAw%3D%3D`, 익명). 두 가수를 함께 담은 재생목록은 취향이 겹치는
     사람이 만든 것일 가능성이 높다. 가수 하나·곡 하나로 검색하면 그 가수 전곡 모음만 나온다(실측).
     찾은 재생목록이 8개 미만이면(가수가 적은 연주곡 모음 등) 가수 단독 검색으로 넓힌다.
  2. 재생목록마다 가중치 = (우리 곡 겹침 + 2×우리 가수 겹침) / √길이 × (0.5 + 가수 겹침 비율), 가수 3명 미만 모음은 ×0.3.
     그 재생목록의 나머지 곡에 가중치를 더하고, 여러 재생목록에 함께 실린 곡은 `×(1 + 0.6×(목록 수−1))`로 가산한다
     ('목록 수'를 정렬 기준 자체로 두면 가중치 낮은 엉뚱한 목록 둘이 이겼다 — 실측).
  3. 같은 가수는 2곡(가수 판정 = 채널 이름 + 제목 "가수 - 곡" 앞부분의 단어가 하나라도 겹침 — 한 가수가 공식 채널·
     소속사·가사 채널·Topic으로 흩어져 채널 이름만으로는 한로로가 6곡 나왔다), 한 재생목록에서 5곡까지, 새 가수 1/3 이상.
  4. 이미 있는 곡(같은 영상·같은 정제 제목·같은 가수의 업로드 차이·남의 커버·반주판)과 1분 미만·12분 초과·모음·메들리는 뺀다.
  - 동시 요청은 4개로 제한한다 — 검색 18개를 한꺼번에 보내면 결과가 통째로 비었다(실측).
- **새로고침**: 다른 가수 조합으로 다시 찾고, 이 재생목록 묶음에서 이미 보여 준 곡(`recsShown`)과 대기열 곡은 뺀다.
- **고른 근거 (2026-10-11, 사용자 예시 재생목록 3개 — J-pop/보컬로이드 481곡, 한국 인디·서브컬처 56곡, 피아노·첼로 연주곡 17곡)**:
  - 예전 '맞춤 동영상'(재생목록 browse 섹션): 사실상 소유자·로그인 전용 — 게스트는 늘 비어 있었다. 제거.
  - 유튜브 믹스(`RD<영상>`, 비로그인 가능): 씨앗 가수 곡이 23~24/25 — 발견이 없다.
  - YouTube Music 라디오(`RDAMVM`, WEB_REMIX): 비로그인은 첫 곡 1개만 오고 이어받기가 비어 있다(방문자 쿠키·visitorData를
    넣어도 같음).
  - 이 방식: 세 재생목록 모두 결이 맞는 곡 14~20개(같은 장면의 새 가수 포함 — 예: 한국 인디 → Warak·LUCY·MEANSHOCK·Hebi,
    J-pop → MARETU·sasakure.UK·Camellia·Dannie May), 4~6초. 시제품·측정 스크립트는 /root/recstest.
- 카드: 클릭=지금 재생(끼워 듣기 — 끝나면 듣던 곡으로), 호버 버튼=대기열 추가 / 재생목록 추가.

## 폴더 재생 (v1.42.0)

폴더 행의 재생/셔플 버튼(hover)과 우클릭 메뉴 "폴더 전체 재생 / 폴더 전체 셔플 재생"은 폴더 안(하위 폴더까지)의 재생목록을
한 대기열로 튼다(`playFolder` → `playSources(listIds, …)`; 단일 재생목록 `playPlaylist`도 같은 함수). 재생목록마다 첫 페이지를
**동시에** 받아 합치고(셔플이면 전체를 섞음) 바로 재생한 뒤, 나머지 페이지는 재생목록 순서대로 이어받아 셔플이면 안 들은
구간에 무작위 삽입, 아니면 그 재생목록의 마지막 곡 뒤에 끼운다(폴더 순서 유지). 첫 페이지를 못 받은 재생목록은 한 번 더
받아 끼운다(동시 요청 중 하나가 일시적으로 실패해 17곡이 빠진 적이 있다). 폴더 재생 중에는 폴더 행과 안의 재생목록 행이
`active`로 표시되고(`activeFolder` / `activeSources`), 추천도 폴더 안 전곡 기준이다.

## 내 편집 — 재생목록 미러 (v1.43.0)

저장한(로컬) 재생목록에 곡을 **더하고 빼기**. 원본 유튜브 재생목록은 건드리지 않고 항목에 우리 쪽 변경만 저장한다:
`playlists.json` 항목의 `edits = { added: [{id,title,author,seconds}], removed: [videoId] }`. 재생(`playSources`)·곡 구성
(`openBrowse`)·폴더 재생 때마다 원본을 새로 받아 **뺀 곡은 거르고**(`dropRemoved`, 페이지마다) **더한 곡은 원본 끝까지 받은 뒤
끝에 붙인다**(`addedTail` — 원본에 그사이 생긴 곡은 중복으로 붙이지 않음). 그래서 원본의 변경(곡 추가·삭제)은 그대로 반영되고
우리 변경은 유지된다. 로그인 없이 되고 남의 공개 재생목록에도 쓸 수 있다(계정 재생목록 섹션은 저장하지 않으므로 대상 아님).

- 빼기: 곡 구성 행의 hover − 버튼, 대기열 행 우클릭 "…에서 빼기"(대기열 곡이 어느 재생목록에서 왔는지 `trackSource`로 안다 —
  폴더 재생에서도 정확한 재생목록에서 뺀다). 더한 곡을 빼면 `added`에서 지우고, 원본 곡이면 `removed`에 기록한다.
- 더하기: 검색 결과·추천 카드·대기열 우클릭의 "재생목록에 추가" 메뉴 — 저장한 재생목록(내 편집) + 로그인했으면 계정 재생목록
  (기존 `browse/edit_playlist` ACTION_ADD_VIDEO, 유튜브에 실제로). 예전엔 이 메뉴가 로그인했을 때만 있었다.
- **추가 메뉴 = 폴더 구조(v1.47.0, 사용자 요청 — 재생목록 20개 이상이 한 줄로 쏟아져 찾기 힘듦)**: `openAddToPlaylistMenu`가
  사이드바와 같은 폴더 트리로 그린다(폴더 행을 누르면 메뉴를 닫지 않고 그 자리에서 펼치기/접기 — `openCtxMenu` 항목의
  `keepOpen`·`depth`; 펼침 상태는 메뉴 안에서만, 사이드바 `folder.open`은 그대로; 재생목록이 없는 폴더는 숨김; 처음엔 지금
  듣는 재생목록이 든 폴더 경로만 펼침). 계정 재생목록은 접힌 "유튜브 계정 재생목록 (n)" 묶음으로. 맨 위
  **"지금 듣고 있는 재생목록에 추가 — 이름"** = 지금 곡을 가져온 재생목록(`trackSource`, 폴더 재생이면 그 곡의 재생목록;
  없으면 `activeListId`), 저장한 것이면 내 편집, 계정 재생목록이면 유튜브에 실제로. 대기열 곡을 자기 재생목록에 더하려 하면
  "이미 있는 곡" 안내만.
- 표시: 곡 구성 머리줄 "N곡 · 내 편집 +a −r" + "편집 초기화"(edits 삭제 → 원본 그대로), 더한 곡 행에 "내가 더함", 사이드바 행 "· 내 편집".
- **세부 정보(v1.44.0, 사이드바 재생목록 우클릭)**: 더한 곡·뺀 곡 목록과 곡별 되돌리기(빼기/되살리기 — `restoreRemoved`),
  "내 편집 모두 지우기", 이 재생목록 곡의 가사 저장 용량·지우기(`lyrics-storage:usage/clear`).
- **델타 텍스트 내보내기(v1.45.0)**: 세부 정보의 "델타를 텍스트로 복사"(`playlistDeltaText`) — 다른 프로그램(로그인한 크롬으로
  내 유튜브 재생목록에 직접 적용)이 읽을 줄 단위 텍스트를 클립보드에 넣는다. `#` 머리 주석(재생목록 이름·원본 URL·규칙) →
  `list <listId>` → `+ <영상ID>`(더한 곡, 더한 순서 = 앱이 끝에 붙이는 순서) → `- <영상ID>`(뺀 곡). 줄 끝 `  # 제목 — 가수`는
  사람용 주석. 영상 ID는 `[A-Za-z0-9_-]{11}`이라 공백으로 잘라 둘째 칸만 읽으면 된다. 의미는 앱 동작 그대로: `+`는 이미 있으면
  건너뛰고 끝에 추가(`addedTail`), `-`는 그 영상을 전부 제거(`dropRemoved` — 같은 영상이 두 번 있으면 둘 다).
- **델타 적용 확장(`delta-extension/`, 앱과 별개의 크롬 확장)**: 로그인한 크롬의 유튜브 재생목록 페이지에 "델타 적용" 버튼을
  띄운다. 델타를 붙여넣거나 .txt를 고르면 지금 연 재생목록(델타의 `list`와 다르면 확인 창)을 `browse VL<id>` + continuation으로
  끝까지 읽어 줄마다 상태(추가 필요/✓ 들어 있음, 제거 필요(n개)/✓ 빠져 있음)를 보이고, 곡별 [추가]/[제거]와 [전체 적용]
  (400ms 간격 순차)으로 `browse/edit_playlist`를 부른다 — 추가 `ACTION_ADD_VIDEO`, 제거는 칸마다 `setVideoId`로
  `ACTION_REMOVE_VIDEO`(없으면 `ACTION_REMOVE_VIDEO_BY_VIDEO_ID`). 적용 뒤 재생목록을 다시 읽어 실제 반영으로 상태를 매긴다.
  `world: MAIN` content script라 그 탭의 쿠키·`ytcfg`(INNERTUBE_CONTEXT, SESSION_INDEX, DELEGATED_SESSION_ID)로 SAPISIDHASH 인증,
  유튜브의 Trusted Types 때문에 DOM은 innerHTML 없이 만든다. 파서 `delta-parse.js`는 `test/delta-parse.test.js`.
  수집 규칙은 앱 `collectPlaylistNodes`와 같고(영상이 든 첫 배열만), 재생 불가 곡도 지울 수 있게 남긴다. 비로그인 실측: 484곡
  헤더 재생목록에서 482곡, 중복·추천 섞임 없음. 패키징(`package:win`)에서는 뺀다.
- **대기열 편집 ≠ 재생목록 편집**: 대기열 행의 휴지통·"대기열에서만 빼기"는 이번 재생만, "재생목록에 더하기/빼기 (저장됨)"은 edits에
  기록돼 다음 재생·재시작에도 유지된다 — 메뉴에서 구분해 보인다.
- **v1.44.0 버그 — "내 편집이 하나도 적용 안 됨"(사용자 신고)**: 대기열 우클릭 → "재생목록에 추가…"는 메뉴 항목이 새 메뉴를 여는데,
  항목의 click이 문서로 번져 `document` click → `closeCtxMenu`가 방금 연 메뉴를 같은 클릭에 닫았다 — 고를 수 없으니 저장될 것도
  없었다(사용자 playlists.json에 edits 0개). `openCtxMenu` 항목에서 `stopPropagation`. 그리고 이어받기 페이지가 도중에 실패하거나
  첫 페이지 재시도 경로로 들어온 재생목록은 더한 곡을 끝내 붙이지 않던 것도 고쳤다(`tailDone`).
- 가사 저장소: 더한 곡은 재생목록 수집으로 들어오지 않으므로 `<listId>#added` 가상 목록으로 색인에 넣는다(`addedLists`,
  `setAddedLists` — 시작할 때와 playlists.json 저장 때). 편집을 지우면 가상 목록도 사라져 가사 정리 대상이 된다.
- **실제 유튜브 재생목록에서 빼기는 하지 않았다**: 게스트 화면의 재생목록 응답(신형 lockupViewModel)에는 `ACTION_REMOVE_VIDEO`에
  필요한 `setVideoId`가 0개다(실측). 로그인한 소유 재생목록 응답에는 있을 수 있지만, 사용자 계정의 실제 재생목록을 바꾸는 시험이라
  사용자 확인 없이 하지 않았다 — 추가는 기존 API로 이미 된다.

## 개발 중 확인된 유튜브 제약 (경험적 사실)

- **오류 153**: referer 없는 `file://`에서 임베드 재생이 차단된다.
  → UI를 `http://127.0.0.1:<random port>` 내장 정적 서버(`src/main/server.js`, `web/`만 제공)로 서빙.
- **`loadPlaylist(ID배열)`은 현행 플레이어가 조용히 무시한다.** 배열 기반 재생목록 로드에
  의존하지 말 것.
- **재생목록 응답에는 곡 목록 외의 섹션(맞춤 동영상 등)이 함께 실리고, 각 섹션이 continuation
  토큰을 갖는다.** 특히 **100곡 이하 재생목록에는 곡 목록 토큰이 없다** — 트리 전체에서 첫 토큰을
  집으면 섹션 토큰을 따라가 재생목록에 없는 곡이 붙는다. 항목·토큰 모두 "영상 항목이 든 첫 배열"로
  범위를 좁혀야 한다.
- **유튜브 헤더의 "동영상 N개"는 목록에 렌더되지 않는 비공개·삭제 곡까지 센다** (실측 118 vs 117,
  382 vs 380). 앱이 받은 곡 수가 그보다 1~2개 적은 것은 정상이다.
- **oEmbed는 임베드 차단 영상에도 200을 반환**하므로 사전 감지에 쓸 수 없다.
  임베드 차단(오류 150)은 실제 로드 시 `onError`로만 확실히 알 수 있다 (반복 로드에도 재발화).
- Linux/WSLg에서 GPU 합성이 영상을 창 밖에 그리거나 검게 만든다
  → `app.disableHardwareAcceleration()` (Linux에서만).
- `hidden` 속성은 명시적 CSS `display` 규칙에 진다 → `[hidden] { display: none; }` 오버라이드 필요.
- **contextBridge 전역과 같은 이름의 최상위 `let`은 SyntaxError를 낸다** ("Identifier 'account'
  has already been declared") — 렌더러 스크립트 전체가 실행되지 않는다. 브리지 이름과 렌더러
  상태 변수 이름을 겹치지 않게 할 것 (`window.account` ↔ `accountState`). v2.0.0의 `web/js/`는 ES 모듈이라 최상위 선언이
  모듈 범위(전역과 안 겹침)지만, 일반 script인 `web/lyrics.js`·`web/lyrics-settings.js`에는 그대로 해당한다 — 관례는 유지
  (브리지는 늘 `window.x`로 쓴다).
- **iframe API 로드 경쟁**: 캐시된 리로드에서는 `www-widgetapi`가 렌더러 모듈(web/js/core/player.js `initPlayer`)보다 먼저 실행을
  끝내 `onYouTubeIframeAPIReady`가 영영 불리지 않을 수 있다 → 콜백 정의 직후
  `window.YT && YT.Player`면 직접 호출하는 가드 필요.
- **광고 도메인을 워치페이지(webview)에서까지 차단하면 유튜브가 광고 차단으로 감지**해
  "광고 차단 프로그램은 YouTube에서 허용되지 않습니다" 팝업으로 재생을 정지시킨다
  → 차단은 임베드(메인 창)에만 적용하고 웹뷰 요청은 통과시킨다(광고는 주입 스크립트가 소화).
- **임베드가 버퍼링(state 3)에서 진행 0인 채 영영 멈추는 곡**이 있다(스트림 차단/오류) —
  `onError`도 오지 않아 상태 기반 워치독(-1/5)에 안 걸린다 → 15초 진행 없으면 폴백 전환.

## 폴백 재생 (임베드 차단 곡)

임베드가 차단된 곡(오류 150)은 `<webview>`로 **유튜브 워치페이지를 직접 열어** 재생한다.
브라우저로 youtube.com을 보는 것과 동일한 경로라 차단이 적용되지 않는다. 웹뷰는 계정과 분리된
**메모리 전용 게스트 파티션**(`guest-playback`)에서 연다 — 아래 "v1.41.0" 항목 참고.

- 종료 감지: 1초 폴링으로 페이지 `<video>`의 `ended` / URL의 videoId 변경(자동재생 이탈)을
  감시. `.ad-showing`(광고 중)일 때는 종료 판정 보류 — 광고 종료를 곡 종료로 오인 방지.
- 페이지 상단바·댓글·추천 영역은 `insertCSS`로 숨기고, 플레이어(`#movie_player`)는
  `position: fixed` + `100vw/100vh`로 **웹뷰 뷰포트 전체에 고정**한다. 페이지 배치 크기
  그대로면 몰입(전체화면) 시 화면을 꽉 채우지 못한다. 크기 강제 후에는 주입 스크립트가
  `resize` 이벤트를 디스패치해 유튜브가 영상/컨트롤 크기를 다시 계산하게 한다.
- 워치페이지에서도 10초간 재생 시작 실패(삭제/비공개) → 재생 불가로 표시하고 스킵.
- 100ms 인터벌 주입 스크립트: 프리미엄 팝업·"계속 시청" 확인창 자동 처리, 볼륨 강제, 재생 상태 보고.
  구식 '광고 강제 스킵'(설정 `ls-adblock`, 기본 꺼짐)을 켰을 때만 `.ad-showing` 감지 시 무음 + 16배속 +
  광고 끝으로 점프하고 `.ad-showing .html5-main-video { visibility: hidden }`으로 광고 영상을 가린다 —
  플레이어가 프리롤 시청 비율(40% 미만)로 이걸 감지하므로 기본값이 아니다.
- 스킵 버튼(네트워크 단계 제거를 빠져나온 광고 — 서버가 스트림에 끼워 넣는 광고 등): 클래스 셀렉터와
  플레이어 안 버튼의 텍스트/aria-label("건너뛰기"/"Skip")로 찾아 좌표를 `__skipRect`에 남기면, 광고가
  보이는 동안 렌더러가 300ms 폴링으로 소비해 main이 `webContents.sendInputEvent`로 **신뢰된 실제 마우스
  클릭**을 보낸다. 페이지 안 `click()`은 쓰지 않는다(구식 강제 스킵에서만) — 플레이어가 건너뛰기 클릭의
  `isTrusted`를 검사해 거짓이면 이상 감지로 보고한다(base.js 실측). 클릭 직전 `elementFromPoint`로 그
  좌표가 여전히 스킵 버튼인지 재검증해 낡은 좌표 오클릭을 막는다. DOM 셀렉터 기반이므로 마크업 변경 시 갱신 필요.
- **광고 도메인 차단은 메인 창 요청에만 적용한다.** `onBeforeRequest`가 `details.webContentsId`가
  메인 창과 같을 때만 취소한다(앱 UI + 임베드). 예전 조건은 "웹뷰가 아니면 취소"라는 반대 형태였는데,
  워치페이지의 광고 요청 중 서비스 워커/워커에서 나가는 것들은 `webContentsId`가 비어 있어 그 조건에
  걸려 차단됐고, 그 결과 유튜브가 세션을 광고 차단으로 판정해 **닫을 수 없는 전면 차단 화면**
  ("서비스 약관을 위반하는 광고 차단 프로그램")으로 직접 재생을 통째로 막았다(2026-09-20 사용자 보고).
  그 뒤 방식은 요청 차단이 아니라 응답 프루닝이었다(v1.30.0, Brave·uBO와 같은 방식): 페이지 안 프리로드
  (`adprune-preload.js`, `contextIsolation:false`)가 인라인 `var ytInitialPlayerResponse`를 전역 접근자로,
  `/youtubei/v1/player` 응답을 `JSON.parse`·`Response.prototype.json` 후킹으로 잡아 광고 필드를 지웠다.
  **v1.41.0에서 이 페이지 안 방식을 버렸다** — 유튜브 감지기에 매 페이지 걸렸다(아래 v1.41.0 항목).
  임베드 프레임에는 같은 코드(`src/main/embed.js`의 `AD_PRUNE_SNIPPET`)를 `hideEmbedChrome`에서 그대로 주입한다 —
  임베드 플레이어(`player_embed_es6`)에는 아래의 13개 감지기 묶음이 없다(시험 JSON·미끼 선택자 0건, 실측).
  광고 송출 도메인은 `AD_URL_PATTERNS`에서 **제거**했다(analytics·moat만 남음) — 막는 것이 감지의 원인이다.
  **옛 요소 이름의 감지 판정은 요소의 존재가 아니라 "보이는지"로 해야 한다.** `yt-playability-error-supported-renderers`는
  아무 문제가 없어도 숨겨진 채 DOM에 상주한다(실제 워치페이지 측정: `enfInDom: true, enfVisible: false`).
  존재만 보고 판단하던 첫 구현은 멀쩡한 곡을 "차단됨"으로 오판해 건너뛰었다(사용자 보고). 그래서 옛 이름은
  ① 실제로 렌더링돼 있고(`getClientRects().length > 0 && offsetParent`) ② 음악이 재생 중이 아니며
  (`__playReported !== true`) ③ 연속 2틱(약 200ms) 유지될 때만 확정한다. 오탐으로 저장된 설정을 되돌리기 위해
  저장 키도 `adEnforced` → `adEnforcedV2`로 바꿨다. (지금의 안내 요소 이름은 v1.41.0 항목 참고.)
- **(경위) 네트워크 범위만 고친 뒤에도 차단이 계속됐다(사용자 재보고) — 워치페이지는 **페이지 안에서의
  광고 조작**도 함께 본다. 그래서 `__ymp_enforced:1`이 오면 앱은 회피를 강화하는 대신 **광고에 손대는 것을
  전부, 영구히 그만둔다**(`handleAdBlockEnforcement`): 메인의 `adBlockEnabled=false`, 광고 숨김 CSS 제거
  (`removeInsertedCSS(adCssKey)` — 이 때문에 광고 CSS를 레이아웃 CSS와 분리해 넣는다), `__adEvade=false`로
  페이지 내 무음·16배속·끝점프·스킵 클릭과 호스트의 `pollSkipClick`까지 중단, `precisePlaybackActive`도 해제해
  정밀 볼륨 때문에 멀쩡한 곡이 워치페이지로 가지 않게 한다. 이 상태는 settings.json의 `adEnforced`로 남아
  다음 실행에서 다시 무장하지 않으며, 설정의 `ls-adblock` 체크박스로 노출된다(다시 켜면 재시작 후 적용).
  (v1.41.0부터 이 '영구히 그만둠'은 구식 강제 스킵을 켜 둔 경우에만 일어난다.)
  **v1.30.2:** 계정 세션의 직접 재생에서만 차단되고 게스트에서는 재생되는 사용자 관측에 따라, 차단 감지 시
  같은 곡을 메모리 전용 `guest-playback` partition에서 재시도했다. 그러나 감지 조건(옛 요소 이름 + 재생이
  멈췄을 것)이 지금의 팝업(영상이 뒤에서 계속 재생되는 `ytd-enforcement-message-view-model`)을 잡지 못해
  재시도가 한 번도 일어나지 않았다(2026-10-07 사용자 보고: 화면을 가리는 팝업). v1.41.0에서 대체.
- **v1.41.0 — 네트워크 단계 광고 제거 + 게스트 신원 (2026-10-07, 실측 근거)**
  - **왜 감지됐나**: 유튜브 www 앱(ytmainappweb)은 페이지마다 클라이언트 감지기 13개를 돌려 결과
    (`biscottiBasedDetection {detected, source}`)를 `/youtubei/v1/log_event`로 보낸다. 하나라도 감지되면 서버가 미리
    넣어 둔 안내문(`auxiliaryUi…enforcementMessageViewModel`, 표시된 신원에만 옴)을 `LOCKED_MODAL` 팝업이나
    플레이어 안 차단 화면으로 띄운다. 앱의 옛 방식은 **매 페이지 4개에 걸렸다**(하네스로 업로드를 가로채 실측):
    `e.h_` — 미끼 `<div id="player-ads">` 등을 만들어 숨겨지는지 보는데 앱이 `#player-ads`·`#masthead-ad`·
    `ytd-ad-slot-renderer`를 항상 숨겼다 / `j.s_` — 광고 필드가 든 시험 JSON의 `JSON.parse` 왕복 / `f.i_` — `data:` 요청을
    `/player`로 위장한 `Response.json` 왕복 / `r.s_`. 화면 배치 CSS(#masthead-container·#secondary 숨김, #movie_player
    고정)만으로는 0건. 그 밖의 감지기: Object.prototype 함정(`o.p_`), Array.push 가로채기(`o.a_`), 알려진 주입
    스크립트 문자열(`s.i_`), 응답 무결성(`trackingParam`에 담긴 경로·값과 대조 — 안내문 필드를 고치면 재생 차단),
    플레이어 쪽 이상 감지(건너뛰기 클릭 `isTrusted`, 프리롤 시청 40% 미만, SABR 문맥 유형 5인데 프리롤 자리 없음).
  - **광고 제거를 페이지 밖으로**(`src/lib/ad-netprune.js`, 연결은 `src/main/fallback.js`): main이 웹뷰 webContents에 CDP `Fetch`(Fetch 도메인만 — 페이지에서
    보이지 않음)를 걸어 워치페이지 HTML의 인라인 `ytInitialPlayerResponse`와 `/youtubei/v1/player` 응답을 **페이지가 받기
    전에** 고친다. 실제 광고는 유튜브가 광고 없을 때 보내는 자리표시(`clientForecastingAdRenderer`)로 바꾸고 프리롤
    자리(`AD_PLACEMENT_KIND_START`)는 남긴다(SABR 유형 5 대조 통과), `adSlots`는 지우고 `playerAds`·
    `adBreakHeartbeatParams`는 둔다(uBO와 같음). 인라인 JSON은 `<`·`>`를 `<`·`>`로 되돌려 넣는다.
    웹뷰 프리로드에는 오디오 가드만 남겼다. 광고 요소 숨김 CSS도 뺐다.
  - **서비스 워커 함정**: 첫 방문 뒤 유튜브 서비스 워커가 다음 워치페이지 탐색을 대신 응답해 페이지 쪽 가로채기를
    건너뛴다(두 번째 곡부터 광고가 그대로 나옴, 실측). CDP `Network.setBypassServiceWorker`는 응답하지 않았다.
    그래서 렌더러가 곡을 열기 직전 `fallback:prepare`로 ① 가로채기 준비 완료를 기다리고 ② 그 세션의
    `https://www.youtube.com` 서비스 워커 등록만 지운다(`loadFallbackPage`). 페이지에서는 워커 등록이 평소처럼 성공한다.
    기다리는 동안 이전 곡 페이지는 about:blank로 내리고, 폴링은 이 곡의 페이지를 실제로 본 뒤에만(`fallbackSeenId`)
    '다른 영상으로 넘어감'을 판정한다(전체 HTML을 받은 뒤에 넘기므로 커밋이 늦어 이전 곡을 읽을 수 있다).
  - **게스트 신원**: 직접 재생은 늘 `guest-playback`(메모리 전용 — 실행마다 새 방문자)에서 연다. 계정(또는 오래 쓴
    방문자)이 이미 표시돼 있으면 서버가 안내문을 미리 넣어 보내므로, 감지를 없애도 그 신원에서는 팝업이 남는다.
    연령 제한처럼 게스트로는 `LOGIN_REQUIRED`인 곡만, 로그인돼 있으면 계정 세션(`accountFallbackIds`)으로 다시 연다.
  - **안내가 떠도 화면을 가리지 않게**: `ytd-enforcement-message-view-model`/`yt-enforcement-message-view-model`과 그걸 담은
    `tp-yt-paper-dialog`, `tp-yt-iron-overlay-backdrop`를 CSS로 늘 가린다. 주입 스크립트는 이 요소가 **내용을 가진 채**
    있으면(띄울 때만 만들어진다 — 재생 여부와 무관, 영상이 뒤에서 계속 재생되는 팝업도 잡는다) 연속 2틱 뒤
    `__ymp_enforced:1`을 보내고, 호스트는 `guestIdentity`를 올려 새 파티션(`guest-playback-N` = 새 신원)으로 같은 곡을
    다시 연다. 곡당 2번까지, 그래도 막히면 다음 곡(`enforcementRetries`). 임베드로 되는 곡(정밀 볼륨으로 왔던 곡)은 임베드로.
  - **검증**: 하네스(`/root/adtest/harness.js`, Xvfb·소리 끔·새 파티션, `log_event` 업로드를 가로채 감지 결과 집계)로
    실제 광고가 잡힌 곡을 포함해 40여 번 열어 **광고 0건·오류 화면 0건·감지 0건**(앱의 프리로드·CSS·주입 스크립트
    원문을 넣은 모드 포함, 13개 감지기 91건 기록 모두 '감지 안 됨'). 옛 방식은 같은 조건에서 매 페이지 4개 감지.
    실제 앱(격리 프로필)에서 10곡 연속 재생·곡 전환·안내 흉내 → 새 신원 전환 확인. 광고가 잡혔던 곡은 본편이
    몇 초 늦게 시작한다(5~10초, 광고를 그대로 두면 15~30초 — v2.0.0에서 3~4초로, 아래 항목). 단위 시험은 DEVELOPMENT.md
    "단위 시험"(`node --test test/`로 돌리면 test/lyrics-eval의 평가 스크립트까지 실행되니 주의).
  - **v2.0.0 — 광고가 잡힌 곡의 시작 지연(약 7초) 해소: 게스트 세션은 곡마다 새 방문자 (2026-12, SABR 응답 해독 실측)**.
    응답의 광고를 걷어내도 광고가 배정된 곡은 본편이 약 7.2초 늦게 시작했다. 원인은 서버다: 워치페이지를 만들 때 프리롤을 배정하면
    첫 `videoplayback`(SABR) 응답에 미디어 대신 `SABR_CONTEXT_UPDATE`(문맥 유형 5, 대기 4000ms) +
    `NEXT_REQUEST_POLICY.backoff_time_ms=4000`을 보내고, 광고 영상 스트림을 받아 가기 전엔 본편을 주지 않는다 — 광고 없이 재생하는
    클라이언트는 매번 4초를 그냥 기다린다. **클라이언트에서 backoff를 지우면 오히려 나빠졌다(10.8초)** — 서버가 4초가 찰 때까지 빈
    응답만 준다. 광고를 본 기록이 없는 방문자는 곡마다 광고가 배정되지만, **쿠키 없는 첫 방문 페이지에는 프리롤이 배정되지 않았다**
    (7곡×2회 모두 linear 0, 유형 5 대기 0건, 감지기 0건). 그래서 `fallback:prepare`가 기본 세션이 아닌 세션이면
    `resetGuestVisitor(ses)`(`src/lib/ad-netprune.js` — **쿠키만** 지운다, HTTP 캐시는 남겨 페이지 로드는 그대로 빠르다)를 부른다 →
    실측 3~4초. **계정 세션(기본 세션 — `LOGIN_REQUIRED` 곡)에는 절대 쓰지 않는다** — 로그인이 풀린다.
  - 유지비용: 유튜브가 인라인 응답 이름(`var ytInitialPlayerResponse = `)이나 응답 구조를 바꾸면 조용히 통과(광고가
    다시 보임, 소리는 오디오 게이트가 막음)한다. 감지기 목록이 바뀌면 하네스로 다시 잰다.
- **오디오 게이트(호스트 단) — "실제 음악이 재생 중"일 때만 소리를 연다.** 페이지 안에서 광고 클래스를
  보고 `video.muted`를 켜는 방식은 클래스가 붙기까지의 찰나·광고 묶음 사이·주입 전 프리롤에서 소리가
  샜다. 그래서 웹뷰 오디오를 `setAudioMuted(true)`로 **기본 차단**하고, 주입 스크립트가
  `console.log('__ymp_playing:1')`(광고 아님 + 영상 재생 중 + readyState≥2 + currentTime>0.2)을 보낼 때만
  250ms 뒤에 연다. 재생/정지/emptied/loadstart 이벤트와 100ms 인터벌 양쪽에서 상태 변화를 보고한다.
  정지·로딩·광고 구간은 전부 '재생 아님'이라 조용하다. 페이지 안 `video.muted`는 이중 안전장치로 유지.
- **광고 차단 감지 팝업 대응**: 감지를 일으키지 않는 것이 1차(네트워크 단계 제거 + 페이지 안 무조작 + 게스트 신원),
  그래도 뜨면 CSS로 가리고 새 게스트 신원으로 다시 연다(위 v1.41.0). 팝업의 닫기 버튼 자동 클릭은 구식 강제
  스킵을 켰을 때만 남아 있다 — 지금의 팝업에는 닫기 버튼이 없다(사용자 스크린샷: '광고 허용'·'Premium'만).

## 메뉴 막대 숨김 · 유튜브 자막 숨김 (v1.42.0)

- 메인 창은 `autoHideMenuBar: false` + `setMenuBarVisibility(false)` — 메뉴 막대는 늘 숨기고 기본 메뉴(F11 전체화면,
  Ctrl+R 등 단축키)는 그대로 둔다. `autoHideMenuBar: true`였을 때는 Alt를 누를 때마다 File/Edit/View/Window 막대가 튀어나와
  화면이 밀렸다(Alt+1~5 전역 단축키를 쓰는 앱이라 자주 걸림, 사용자 지적). Xvfb에서 예전 설정은 Alt 후 막대가 보이고 새 설정은
  안 보이는 것, F11이 여전히 전체화면으로 바뀌는 것을 확인했다.
- 유튜브 자막(`.ytp-caption-window-container`, `.caption-window`)은 임베드(`hideEmbedChrome`, 계보 숨김에서 자막 예외도 뺐다)·
  직접 재생 웹뷰·가사 창 미러 모두에서 숨긴다(+ `cc_load_policy: 0`) — 가사는 앱이 보여 준다. 직접 재생 화면의 채널 오버레이
  (구독 워터마크, "앨범 다운로드" 같은 제안 칩, 카드, 끝 화면)도 임베드와 같게 숨긴다(광고 미끼 요소가 아니다).

## 몰입 모드 (앱이 직접 관리하는 전체화면)

전체화면은 앱이 소유한다: 컨트롤 바의 **전체화면** 버튼 또는 **f 키** → **창 전체화면 +
사이드바 숨김(body.immersive)**. 유튜브 자체(요소) 전체화면은 소유자가 iframe/webview라
임베드↔폴백 전환 때 풀리기 쉬워 진입 경로를 아예 막았다 — 임베드는 `fs=0`으로 버튼 제거,
폴백 워치페이지는 CSS로 `.ytp-fullscreen-button` 숨김. 몰입 모드는 임베드↔폴백을 오가도
유지되며, f/Esc 또는 우상단 버튼으로 해제한다.

- **f 키 토글**: 앱 화면에서는 렌더러 `keydown`(입력창 타이핑 중에는 무시), 폴백 워치페이지
  안에서는 main의 `before-input-event`가 f를 가로채(`preventDefault`로 유튜브 자체 전체화면
  단축키 선점) 렌더러에 토글을 전달한다. 임베드 iframe 내부에 포커스가 있을 때는 크로스오리진
  OOPIF라 가로채지 못해 f가 동작하지 않을 수 있다 (그 경우도 요소 전체화면은
  fullscreenchange 흡수로 몰입 모드가 된다).
- **해제 버튼 자동 숨김**: 몰입 모드에서 마우스가 2.5초간 멈추면 `.idle`로 투명해진다.
  마우스가 iframe/webview 위에 있으면 DOM mousemove가 호스트에 오지 않으므로, 커서 화면
  좌표를 IPC(`window:cursor`, `screen.getCursorScreenPoint`)로 500ms 폴링해 감지한다.

- 남은 경로(워치페이지 키보드 `f`, 더블클릭 등)로 요소 전체화면이 시작되면
  `fullscreenchange` 리스너가 즉시 `absorbElementFullscreen()`으로 몰입 모드에 흡수한다.
- 웹뷰가 요소 전체화면을 쥔 채 `display:none`으로 숨겨지면 전체화면이 통째로 풀리기
  때문에, `stopFallback()`은 숨기기 **전에** 흡수를 호출한다.
- `exitFullscreen()`은 비동기다. 완료를 기다리지 않고 창 전체화면을 걸면 해제 완료 시점에
  창 상태까지 되돌아가 간헐적으로 전체화면이 풀린다 → `then()`으로 순서를 보장한다.

## 전용 재생바 · 중앙 플레이어 마우스 차단

중앙(플레이어) 영역은 마우스 상호작용을 막는다 — 임베드 iframe과 폴백 웹뷰에 `pointer-events: none`,
그 위에 투명 `#player-guard`(z-index 2)까지 덧대 입력을 삼킨다(크로스 프로세스 iframe의 히트 테스트가
환경에 따라 달라질 수 있어 한 겹 더). 유튜브 자체 UI를 눌러 상태가 앱과 어긋나거나 'YouTube에서 보기'로
새는 것을 막기 위함이다. 대신 하단 바에 **앱 전용 재생바**(클릭·드래그로 이동)와 **재생/일시정지 버튼**을 둔다.

- 진행 위치는 가사 창으로 보내는 상태(`lyricsPublishedState`)를 그대로 쓰고, 폴링 사이는
  `lyricsProgressNow()`로 보간해 250ms마다 다시 그린다. 이동은 플로팅 창과 같은 `seekToFraction`
  (임베드 `seekTo` / 직접 재생 `video.currentTime`). 드래그 중에는 미리보기(`seekPreview`)가 우선이라
  손을 놓기 전까지 바가 튀지 않는다.
- 임베드는 `controls: 0` — 유튜브 컨트롤 바·상단 제목줄을 아예 띄우지 않는다.
- **임베드 자체 UI 제거(프레임 안 주입)**: `controls: 0`으로도 임베드는 **`seekTo()` 순간 제목줄·
  '동영상 더보기' 오버레이·공유/나중에 볼 동영상 버튼·일시정지 베젤을 수백 ms 띄운다**(사용자 스크린샷.
  개발 머신에서는 재현되지 않는다 — 유튜브 플레이어 실험 플래그가 세션마다 다르다). 렌더러는 교차
  출처라 손댈 수 없지만 **메인 프로세스는 `webFrameMain`으로 그 프레임 안에서 스크립트를 실행할 수 있다**.
  주입 내용은 두 겹이다(`hideEmbedChrome`):
  1. 알려진 `.ytp-*` 클래스(제목줄·pause overlay·bezel·워터마크 등)를 `display:none`으로 죽이는 스타일
  2. **클래스 이름·구조에 의존하지 않는 처리** — `<video>`로 이어지는 조상 체인만 남기고 그 각 단계의
     형제 요소를 전부 `display:none`으로 만든다(자막·스피너·오류 표시, head/script류는 예외).
     결과적으로 영상 말고 그려지는 것이 남지 않으며, 크롬이 `#movie_player` 밖에 있어도 잡힌다.
     `MutationObserver`가 유튜브의 재생성·style 되돌림을 즉시 다시 숨긴다.
  **가사 창의 '영상 작게 표시' 미러 임베드도 같은 처리를 받는다** — `lyricsWindow`의 `did-frame-finish-load`에
  같은 훅을 걸고, `lyrics.js`가 미러 준비(onReady)·곡 전환 때 `refreshEmbedChrome`을 부른다.
  주입 대상은 `youtube.com`/`youtube-nocookie.com` 프레임 전부(중첩 프레임 대비), 시점은 프레임 로드
  (`did-frame-finish-load`) + 곡이 바뀔 때마다(`embed:refresh-chrome` IPC).
  검증(메인 창·가사 창 미러 두 프레임 모두): 주입·감시자 적용됨, 영상 재생 중, **남아 있는 표시 요소는
  자막 컨테이너 하나뿐**(의도적으로 유지), 시킹 중 표시된 오버레이 0건.
  (앨범 아트로 플레이어를 덮는 방식은 사용자가 거부 — 되돌렸다.)
- **직접 재생 시킹 반응성**: 워치페이지 폴링이 1초 주기라 이동 결과가 돌아올 때까지 바가 옛 위치로
  되돌아가 둔했다 → 앱이 아는 재생시간으로 **즉시 낙관적 반영**하고 다음 폴링이 정정한다
  (실측: 놓은 직후 1:57 유지 → 1.5초 뒤 1:58).
- 광고 스킵 클릭은 `webContents.sendInputEvent`로 웹뷰에 직접 넣으므로 위 차단과 무관하게 동작한다.
  다만 폴백 웹뷰도 클릭이 막히므로, 주입 스크립트가 자동으로 닫지 못하는 유튜브 대화상자는 손으로
  누를 수 없다는 점은 감수한다.

## 하단 재생 바 (현재 곡 표시)

화면 하단 전폭 바(`views/bottom-bar.js`)에 현재 곡 썸네일·제목·아티스트와 셔플/이전/재생·일시정지/다음 버튼·진행 바,
오른쪽에 가사 보기/플로팅 가사 창/대기열 패널/사운드 세팅(+볼륨 슬라이더)/지금 재생(영상)/전체화면 버튼을 표시한다
(v2.0.0 — 추천은 대기열 패널의 탭, 설정은 사이드바 맨 아래 '설정' 페이지로 옮겼다).

- 표시 갱신은 `setNowPlaying(id, title, author, badge)`(core/now-playing.js) 단일 진입점 — 임베드 재생은
  `onStateChange`의 `getVideoData()`로, 폴백 재생은 `startFallback`이 titleCache로 채운다
  (폴백은 "직접 재생" 배지 표시).
- **폴백 재생 중에는 iframe의 잔여 상태 변화를 무시한다** (`fallbackActive` 가드) —
  `stopVideo()` 등이 발화시키는 onStateChange가 폴백 곡 표시·배지를 덮어쓰는 것 방지.

## 디자인 설정 (테마 커스터마이징 — 설정 페이지)

설정 페이지(사이드바 맨 아래 '설정', `views/settings-panel.js` — v2.0.0 이전엔 하단 재생 바 톱니 버튼의 모달)에서 테마를 바꾼다 (Slack의 테마 설정 참고).

- 저장 값은 **기본 3색뿐**: `settings.json` = `{ accent, base, panel }` (+ 사운드 세팅의
  `volume` — 아래 섹션). 나머지 표면 색(hover·active·input·tile)은 styles.css의
  `color-mix()`가 패널 색에서 파생하므로 어떤 색을 골라도 단계가 자동으로 맞는다.
- 적용은 렌더러 `applyTheme()`(core/theme.js)이 `documentElement` 인라인 스타일로 `--accent`/`--bg-base`/`--panel`을
  덮어쓰는 방식. 프리셋 6종 + `input[type=color]` 3개(input 이벤트로 실시간 미리보기,
  change에서 저장) + 기본 테마 복원 버튼.
- 포인트 색은 **대기 상태에서도 보이도록** 저장 버튼(CTA)·사이드바 헤더 아이콘·입력창 포커스
  테두리·대기열 곡 수 pill에 쓰고, 재생 중에는 활성 재생목록·현재 곡 강조에 쓴다.
  포인트 색 위 글자색은 `--on-accent` — `applyTheme()`이 포인트 색 상대 명도(< 0.2 → 흰색,
  아니면 검정)로 정한다. 배경/패널만 바꾸는 테마와 달리 포인트 색만 달라도 구분돼야 한다.
- **localStorage를 쓰지 않는 이유**: UI 서버 포트가 실행마다 랜덤이라 오리진이 바뀌어
  localStorage가 유지되지 않는다 → `settings:load/save` IPC로 파일에 저장.

## 패널 접기 / 폭 조절 (사이드바·대기열)

`#app`은 `사이드바 | .resizer | #content(페이지 + 영상 레이어 #player-wrap) | .resizer | 대기열·추천`의 flex 행이고, 패널 사이 8px
간격 자체가 폭 조절 핸들(`.resizer`)이다. 핸들 가운데의 알약 버튼(`.resizer-btn`, ‹ ›)이
접기/펼치기 토글 — 접힌 상태에서도 핸들과 버튼은 남아 있어 언제든 다시 펼칠 수 있다.

- 상태는 `layout = { sidebarWidth, queueWidth, sidebarCollapsed, queueCollapsed, sidebarRail, queueRail, addFormOpen }` 하나로(core/layout.js),
  `settings.json`의 `layout`에 저장 (테마·볼륨과 한 객체). `applyLayout()`이 인라인 `width`와
  `body.sidebar-collapsed` / `body.queue-collapsed` 클래스, 버튼 아이콘·툴팁을 갱신한다.
- 드래그는 Pointer Events + `setPointerCapture`. **드래그 중 `body.resizing`이 `#content`의
  `pointer-events`를 끈다** — 마우스가 임베드 iframe/폴백 webview 위를 지나면 이벤트가 그쪽으로
  넘어가 드래그가 끊기기 때문. 폭은 `PANEL_LIMITS`(사이드바 200~520, 대기열 220~560)와
  창 폭의 45%로 클램프되어 플레이어가 짓눌리지 않는다. 접힌 패널의 핸들은 드래그를 무시한다.
- 몰입 모드에서는 핸들도 함께 숨긴다 (`body.immersive .resizer`).
- **(v1.45.0~v1.48.0, v2.0.0에서 대체) 영상 최소화** (`layout.centerMin`, 하단 바 최소화 버튼) — 지금은 영상이 '지금 재생'
  페이지에서만 보이고 그 밖에선 `body.video-hidden`으로 접힌다(위 "화면 구성"). 아래 교훈(폭 0 vs `display:none`, 웹뷰 640×360
  고정, 재생이 영상을 드러내지 않을 것)은 그대로 이어받았다. 예전 동작: 좌우 패널을 접듯 중앙을 화면 구성에서
  없앤다. `body.center-min`에서 `#content`를 **폭 0**(`flex: 0 0 0; overflow: hidden`)으로 접고
  대기열(사이드바가 접혔으면 사이드바)이 `flex: 1`로 그 자리를 채운다. 두 핸들이 나란히 붙으므로
  각 4px로 줄여 경계 하나처럼 보이게 하고 접기 버튼은 위(사이드바 ‹)·아래(대기열 ›)로 어긋나게 둔다.
  **`display: none`이 아니라 폭 0인 이유**: 직접 재생 webview는 레이아웃에서 빠지면 게스트가 끊긴다 —
  폭 0이면 임베드·폴백 모두 소리가 이어진다(임베드는 실측으로 확인). 단 직접 재생 웹뷰는 폭 0이면 광고 건너뛰기 버튼이 크기 0이라
  최소화 중에도 투명 640×360 고정 배치로 그린다(v1.46.1 — 아래 "오디오 출력 자동 복구" 참고). **최소화를 푸는 건 최소화 버튼뿐**(v1.45.0, 사용자 요청 —
  예전엔 곡 구성·검색·전체화면이 `setCenterMin(false)`로 설정째 풀어 재생목록을 틀면 영상이 다시 나왔다). 곡 구성·검색
  오버레이와 몰입 모드는 플레이어 영역 안에 그려지므로 `centerCollapsed()`(= centerMin && 두 오버레이 닫힘 && 몰입 아님)가
  그동안만 `body.center-min`을 떼어 펼친다 — 오버레이는 불투명하게 영상을 덮고, 닫히거나 곡 구성에서 재생을 시작하면(패널이
  닫힘) 다시 접힌다. 오버레이 열기/닫기·몰입 진입/해제마다 `applyLayout()`.
  최소화 중 재생목록을 틀 수 있도록 사이드바 행에 재생/셔플 버튼(hover 표시)이 있다.

- **창 크기에 맞춘 배치 (v1.42.0)**: `applyLayout()`이 먼저 `computeAutoRail()`로 중앙(영상) 폭을 계산해
  `CENTER_TARGET`(480px)보다 좁으면 대기열 → 사이드바 순으로 **자동 레일**(썸네일만, `autoRail`)로 줄인다. 저장하지 않는
  일시 상태라 창을 넓히면 사용자가 정한 폭으로 돌아오고, 자동 레일인 패널을 직접 끌어 넓히면 그 창 폭 이하에서는 다시
  줄이지 않는다(`autoRailOff`). 창 `resize`마다(rAF 묶음) 다시 배치한다. 재생목록 추가 입력란(이름·링크·저장·바로 재생,
  높이 약 190px)은 사이드바 머리줄 **+ 버튼**으로 펼치고 접는다(`layout.addFormOpen`, 목록이 비면 늘 펼침).
  좁은 창(≤1280px)에서는 하단 바 오른쪽 버튼·볼륨 슬라이더를 줄이고, ≤1040px에서는 볼륨 슬라이더를 숨기고(스피커 버튼 =
  사운드 세팅) 상단 브랜드 글자를 숨긴다 — 오른쪽 버튼 묶음이 고정 폭이라 곡 제목이 "바흐 - 편…"까지 잘렸다. 낮은 창
  (≤720px)은 상단·하단 바 높이를 줄인다. 대기열 레일의 가로 스크롤바(세로 스크롤바 폭만큼 넘침)도 없앴다.
- **아주 작은 창 (v1.48.0, 사용자 신고 — 창을 작게 하면 문서 전체에 가로·세로 스크롤바가 생겨 화면이 끌려 다님)**: 실측으로
  높이 약 280px·폭 약 230px 아래에서 사이드바(머리줄 + 추가 입력란)·상단 바·하단 바의 최소 크기가 창을 넘었다.
  `html, body { overflow: hidden }`으로 페이지는 절대 스크롤하지 않고, 사이드바·대기열은 `min-height:0; overflow:hidden`으로
  줄어든 뒤 잘린다(목록·대기열은 패널 안에서만 스크롤). ≤760px 폭이면 하단 바를 두 줄(윗줄 재생 버튼·진행 바, 아랫줄 지금 곡 +
  오른쪽 버튼 28px, 넘치면 줄바꿈)로 — 한 줄이면 560px에서 오른쪽 버튼이 진행 바와 겹쳤다. 게스트 배지·계정 이름 숨김,
  로그인 버튼 줄바꿈 금지. ≤480px 높이는 바·패널 여백을 더 줄인다. 패널 제목은 한 줄(`white-space:nowrap`).
  검증(Xvfb): 1420×800~240×180 전 구간 문서 크기 = 창 크기, 스크롤 가능한 요소는 목록뿐.

## 사운드 세팅 (앱 마스터 볼륨)

**볼륨 표시(2026-12-24, 사용자 요청)**: 단축키(Alt+1/2/`)로 볼륨을 만지면 앱 화면 위쪽(`#volume-hud`, views/volume-hud.js — 전체화면
영상 위에서도)과 플로팅 가사 창 양쪽에 값을 띄운다. 기준은 '값이 바뀌었나'가 아니라 '조작 중인가' — 최대에서 더 올려도 자동 반복
콜백마다 `volume:show`(앱)·`lyrics:volume-flash`(플로팅)를 보내므로 누르는 동안 계속 보인다. 하단 바 슬라이더는 잡고 있는 동안 표시.
예전엔 main이 상태의 볼륨이 달라졌을 때만 플로팅 창에 띄웠다(`pendingVolumeFlash`, 제거).

유튜브 볼륨은 임베드 플레이어와 워치페이지가 **따로 기억해** 일반 재생↔직접 재생 전환 때마다
따로 논다 → 앱이 볼륨의 단일 기준이 된다. 하단 재생 바의 슬라이더(스피커 버튼 왼쪽) 또는
스피커 버튼 → 사운드 세팅 모달에서 조절한다.

- 값은 `masterVolume` (0.00 ~ 100.00, 소숫점 둘째자리) 하나 — `settings.json`의 `volume`으로
  저장되어 재시작 후에도 유지. 슬라이더는 input(실시간 반영)/change(저장) 분리.
- **임베드**: IFrame API `player.setVolume(masterVolume)` — onReady·곡 로드(`playCurrent`)·
  볼륨 변경 시 재적용. API는 정수 볼륨만 지원하므로 소수점 값을 선택하면 현재 곡부터
  **직접 재생(워치페이지) 경로로 자동 전환**해 HTML5 `video.volume`에 값을 그대로 적용한다.
- **체감 볼륨 커브**: 출력 = 100 × 10^((슬라이더−100)/50) — dB 선형(로그) 매핑, 전 구간 40dB.
  제곱 커브는 저볼륨이 0으로 반올림돼 슬라이더 1~7이 통째로 무음이 되는 데드존을 만들었다(실측 신고) —
  로그 커브는 1부터 출력 ≥1이라 바로 들린다. UI·저장값은 선형 그대로. 임베드(IFrame API)는 정수 볼륨만
  받아 인접한 낮은 정수끼리는 같은 출력으로 반올림될 수 있고(물리적 한계), 직접 재생은 float라 모든
  단계가 구분된다. 무음은 슬라이더 0에서만(mute(); unMute가 볼륨 5로 되살리는 quirk 회피).
  **볼륨 0에서 `unMute()`를 호출하면 플레이어가 최소 볼륨 5로 되살아난다(실측)** —
  임베드에서는 정확히 0일 때만 `player.mute()`를 호출하고, 0보다 큰 값은 `unMute()`한다.
- **직접 재생(폴백)**: dom-ready와 볼륨 변경 시 `window.__appVolume`을 주입하고, 광고 스킵용
  100ms 인터벌이 광고 중이 아닐 때 `video.volume`을 `__appVolume/100`으로 **계속 강제**한다
  — 워치페이지 자체 볼륨 슬라이더 조작도 앱 볼륨으로 되돌아온다 (소숫점까지 정확).
  광고 중 무음 처리는 `muted`라 볼륨 강제와 충돌하지 않는다. **인터벌만으로는 폴백 전환 순간에
  큰 소리가 샌다**(실측): 유튜브가 재생 시작 직후 자기 기억 볼륨(보통 100%)을 복원하는데 인터벌은
  최대 100ms 뒤에야 되돌리기 때문이다. 그래서 볼륨 적용을 `window.__applyVolume()`으로 빼
  ① `volumechange` 리스너에서 같은 이벤트 턴에 즉시 되돌리고, ② 호스트 오디오 게이트를 여는 신호인
  `__reportPlaying()` 직전에도 적용한다 — 소리를 여는 시점에는 항상 앱 볼륨이 맞춰져 있다.
- 사운드 세팅 모달은 EQ 그래프 스타일(세로 눈금 + 포인트색 라인/면 그라디언트 + 링 노브)
  — 정밀 조절용 `step 0.01` 슬라이더와 소숫점 둘째자리 실수 직접 입력 필드 제공.
  하단 바 슬라이더는 `step 1`(빠른 조절용). f 키 전체화면 토글은 INPUT 포커스를 무시하지만
  볼륨 슬라이더(`type=range`)는 예외로 허용.

## 플로팅 가사

하단 재생 바의 책 버튼은 별도 `BrowserWindow`를 열어 항상 위 가사 창을 표시한다.
현재 곡의 제목·아티스트·재생 위치·재생시간은 렌더러(`web/js/core/player.js`·`fallback.js`)가 250ms 주기로 전달하고, 가사 창은
다음 기준시각까지 진행 위치를 보간해 현재 줄을 갱신한다.

- **테두리 크기 조절 (v1.42.0)**: 프레임 없는 투명 창이라 OS 테두리가 없고, 히트박스 모드(`setIgnoreMouseEvents(true,{forward})`)
  에서는 가장자리가 마우스를 받지도 않는다. 그래서 창 이동과 같은 방식으로 직접 한다 — `lyrics.html`의 보이지 않는 손잡이
  (`.rz.hit`, 가장자리 6px 띠 4개 + 모서리 14px 4개, 잠금 중엔 숨김)를 누르면 `lyrics:resize`('n'·'se' 등)를 보내고, main의
  `beginLyricsResize`가 16ms마다 커서를 읽어 반대쪽 변을 고정한 채 `setBounds`한다(폭 120~3840·높이 60~2160 = 크기 슬라이더
  범위). 놓으면 `updateLyricsSettings({width,height})`로 저장해 설정의 크기 슬라이더도 따라온다. Xvfb에서 xdotool로 실제
  커서를 움직여 오른쪽·위쪽·왼쪽 변 모두 이동량만큼 정확히 바뀌는 것을 확인했다.

- **창 디자인**: 카드 패널 없이 완전 투명 배경. 왼쪽에 정사각형(앨범 이미지 또는 미러 영상, 하단 그라디언트 위에
  제목·아티스트, 그 아래 옵션인 재생바·이전/일시정지/다음·볼륨), 오른쪽에 이전·현재·다음 블록을 왼쪽 정렬로 세로 나열한다.
  `showLyrics` 토글은 가사 줄(`#lyrics-lines`)만 끈다 — 곡 정보(제목·아티스트)는 `showTrackInfo`가
  따로 관장해 가사를 꺼도 남는다(사용자 요청). 둘 다 꺼졌을 때만 오른쪽 열(`#lyrics-body`)을 접어
  왼쪽 사각형만 남긴다. `#lyrics-lines`는
  overflow:hidden — 가운데 정렬된 가사가 칸보다 길면 위로 넘쳐 곡 정보를 덮었다(z-index도 곡 정보가 위).
  줄마다 어두운 칩 배경을 따로 두르며(배경 불투명도 설정이 칩의 알파), 현재 블록은 크고 흰 글씨,
  이전/다음은 0.72배 크기의 옅은 글씨. 줄 간격·칩 여백은 촘촘하게(gap 4px, padding 1px 7px, line-height 1.28)
  — 한 화면에 더 많은 줄이 보이도록. 위아래 페이드 마스크·사각형 그림자·상태 문구(출처/언어)는
  사용자 요청으로 제거했다. 곡 정보 제목은 가사보다 1pt 크고 볼드. 앨범 아트 크기는
  창 높이에서 여백·재생바·컨트롤 높이를 뺀 값(80~220px)으로 `lyrics.js`가 계산한다.
- **표시 항목 토글은 전부 `hidden` 속성으로 동작한다.** `lyrics.css`에 `[hidden] { display: none !important; }`가
  반드시 있어야 한다 — `#lyrics-progress-row { display: flex }` 같은 명시 규칙이 `hidden`을 이겨 재생바·재생
  컨트롤·상태 문구 토글이 통째로 먹히지 않았던 버그가 있었다(메인 창 `styles.css`에도 같은 이유의 오버라이드가 있다).
- **재생바 클릭 시킹**: 트랙을 클릭하면 클릭 위치 비율을 `lyrics:control('seek', 0~1)`로 보내고, 렌더러의
  `seekToFraction`이 임베드는 `player.seekTo`, 직접 재생은 웹뷰 `video.currentTime`으로 이동시킨다. 얇은 선
  위아래로 패딩을 둬(`background-clip: content-box`) 클릭 영역을 12px로 넓혔다.
- **볼륨**: 컨트롤 줄의 스피커 버튼이 작은 슬라이더 팝오버를 열고, 값은 `lyrics:control('volume', 0~100)`으로
  앱 마스터 볼륨(`setMasterVolume`)에 그대로 반영된다. 반대로 메인 창에서 볼륨이 바뀌면 `paintVolumeUI`가
  `publishLyricsState({volume})`로 현재 값을 내려보내 슬라이더가 따라간다(드래그 중에는 덮어쓰지 않음).
- **왼쪽 사각형(`coverMode`)**: `none`(숨김) / `video`(영상 작게 표시). 앨범 이미지 모드 `art`는 v1.44.0에서 없앴다(사용자 지시 —
  임베드로 틀 수 있으면 늘 미니 영상; 예전 설정·프리셋의 `art`는 `video`로). `video`는 메인 창의
  영상을 가져올 수 없으므로(교차 출처 iframe·webview) **음소거된 두 번째 임베드 플레이어를 띄워 같은 곡·같은
  위치로 500ms마다 맞추는 미러**다(1.2초 이상 어긋나면 `seekTo`). 임베드가 차단된 곡(에러 150 — 직접 재생으로
  넘어가는 곡들)은 미러를 만들 수 없어 썸네일로 대신한다. 동기화를 rAF가 아닌 `setInterval`로
  도는 이유는, 창이 가려지면 rAF가 멈춰 미러가 곡 전환을 따라가지 못하기 때문이다.
  화면 맞춤은 `videoFit` 설정으로 고른다 — 기본 `cover`는 **세로(상하)를 기준으로 정사각형을 가득 채우고
  좌우를 잘라낸다** — iframe은 사각형 크기 그대로 두고 main `applyMirrorFit`(src/main/lyrics/window.js)이 임베드 안에
  `video { object-fit: cover }`를 심는다. 예전처럼 iframe을 `높이 × 16/9`로 넓혀 `overflow: hidden`으로 자르면, 윈도우에서
  영상이 하드웨어 오버레이로 올라갈 때 잘림이 무시돼 영상이 사각형 밖으로 삐져나왔다(사용자 PC에서만 — 개발 PC GPU에선 재현 안 됨).
  같은 이유로 미러 iframe은 `opacity: 0.999`(불투명도 1이 아니면 오버레이 후보에서 빠져 둥근 모서리 잘림을 받는다). `contain`은 예전처럼
  영상 전체가 보이도록 맞춘다(위아래 여백). 미러 임베드도 메인 창과 같은 유튜브 UI 제거 처리를 받는다.
- **곡 정보는 가사 상단에 고정**: 제목·아티스트 칩은 `#lyrics-body` 맨 위에 고정하고(`flex: 0 0 auto`), 가사
  블록만 남은 공간 가운데에 놓는다 — 곡이 진행돼도 곡 정보가 밀리지 않는다. 가사를 찾았으면 유튜브 제목
  대신 **가사 DB의 곡명·아티스트**를 보여준다.
- **창 이동은 수동 드래그**: `-webkit-app-region: drag`는 `setIgnoreMouseEvents(true, {forward})` 히트박스
  모드와 같이 쓰면 먹지 않는다(실측 신고). 렌더러가 앨범/영상 박스의 pointerdown/up을 `lyrics:drag`로 알리면
  main이 16ms마다 `screen.getCursorScreenPoint()`를 읽어 창을 옮긴다. 이때 `setPosition`이 아니라
  **`setBounds`에 폭·높이를 설정값으로 함께 넣는다** — Windows DPI 배율(125% 등)에서 프레임 없는 투명 창을
  `setPosition`으로 옮기면 크기가 조금씩 커진다(실측 신고). 드래그 중에는 커서가 박스 밖으로 살짝 나가도
  히트 상태를 놓지 않으며(`draggingWindow`), 왼쪽 열 전체(`#lyrics-side`)를 히트 영역으로 잡아 틈에서 놓치지 않는다.
  **`-webkit-app-region: drag`는 플로팅 창 어디에도 남기면 안 된다** — 영상 미러 위의 투명 막에 남아 있던 것이
  영상 모드에서만 드래그가 안 되던 원인(누르는 순간 OS 창 이동으로 넘어가 pointerdown이 렌더러에 오지 않는다).
  Alt+4로 잠금을 풀 때는 **우선 마우스를 통째로 받게 해** 즉시 잡을 수 있게 하고, 커서가 상호작용 요소 밖이면
  렌더러가 첫 mousemove에서 통과 모드로 되돌린다(히트 알림 왕복을 기다리지 않는다). 히트 알림은 상태가 바뀔 때만 보낸다. 이때 `setPosition`이 아니라
  **`setBounds`에 폭·높이를 설정값으로 함께 넣는다** — Windows DPI 배율(125% 등)에서 프레임 없는 투명 창을
  `setPosition`으로 옮기면 크기가 조금씩 커진다(실측 신고). 드래그 중에는 커서가 박스 밖으로 살짝 나가도
  히트 상태를 놓지 않으며(`draggingWindow`), 왼쪽 열 전체(`#lyrics-side`)를 히트 영역으로 잡아 틈에서 놓치지 않는다.
  **`-webkit-app-region: drag`는 플로팅 창 어디에도 남기면 안 된다** — 영상 미러 위의 투명 막에 남아 있던 것이
  영상 모드에서만 드래그가 안 되던 원인(누르는 순간 OS 창 이동으로 넘어가 pointerdown이 렌더러에 오지 않는다).
  Alt+4로 잠금을 풀 때는 **우선 마우스를 통째로 받게 해** 즉시 잡을 수 있게 하고, 커서가 상호작용 요소 밖이면
  렌더러가 첫 mousemove에서 통과 모드로 되돌린다(히트 알림 왕복을 기다리지 않는다). 히트 알림은 상태가 바뀔 때만 보낸다.
- **테마 색 공유**: 메인 창 `applyTheme`가 `app:theme`으로 포인트·배경·패널 색을 보내고, main이 가사 창·설정
  팝업에 `lyrics:theme`으로 뿌린다. 창이 뜰 때는 `did-finish-load` 시점에 아직 `isLoading()`이라 push가
  빠질 수 있어, 각 창이 시작하며 `lyrics:theme:get`으로 직접 가져온다 — 재생바·볼륨 슬라이더·체크박스는 포인트 색, 설정 팝업 카드는 패널 색.
- **글꼴은 하나**: 플로팅 창의 `fontFamily` 설정을 메인 창 가사 보기(`--lv-font`)도 같이 쓴다.
- **현지화 제목 우선**: 임베드 `getVideoData()`는 원어 제목을 주지만 재생목록 스크랩(hl=ko)의 `titleCache`엔
  한국어 현지화 제목이 있다 — 상태 변화 때도 캐시를 우선해, 폴백 전환/상호작용 후에야 한국어로 바뀌던
  불일치를 없앴다.
- **(옛 기능 — v2.0.0에서 내장 모델 번역 전부 제거, 지금은 웹 번역뿐) 내장 기계 번역**(`machineTranslateLyrics`): 한국어 가사를 못 찾은 곡에서만, 동봉된 M2M100-418M
  (양자화 ONNX, `models/` 611MB)을 transformers.js로 돌려 각 줄 아래에 한국어를 병기한다(외부 요청 없음 —
  `env.allowRemoteModels=false`). 원어는 가나/한자/키릴 감지로 추정(ja/zh/ru, 그 외 en). 백그라운드로
  4줄마다 화면 갱신, 결과는 `userData/mt-cache/<source>-<id>.json`에 저장돼 재생마다 재번역하지
  않는다. `machineTranslate` 설정(기본 켬)으로 끌 수 있다. 상태 표기는 "한글 번역 없음 · 기계 번역".
  **경량화(게임 프레임 드랍 방지)**: 추론은 별도 유틸리티 프로세스 `mt-worker.js`(지금의 `src/worker/lyrics-worker.js` —
  발음·자동 싱크만 맡고 관리 함수는 `src/main/lyrics/worker.js`의 `getLyricsWorker`/`runWorkerJob`/`scheduleLyricsWorkerStop`)에서 돈다
  (`utilityProcess.fork`, main의 `getMtWorker`/`runMtJob` — 잡 `{id, lines[], src}` → 줄마다 `{type:'line'}`,
  끝에 `{type:'done'}`). 메인 프로세스 안에서 BELOW_NORMAL+2스레드로 돌리는 1차 시도로는 게임 프레임이
  30%+ 떨어졌다 — 워커는 시작 시 스스로 IDLE 우선순위(`os.setPriority(PRIORITY_LOW)`, Windows
  IDLE_PRIORITY_CLASS)로 내려가 전면 앱이 항상 CPU를 먼저 가져가고, ORT 세션도 `intraOpNumThreads:1`+
  스피닝 off로 1스레드에 묶으며(기본값은 전 코어) 줄 사이 100ms 휴지를 둔다(줄당 수 초로 느려지지만
  폴백 기능이라 무방). 워커가 살아 있는 동안 모델이 600MB+ RAM을 점유하므로 마지막 번역 후 5분 유휴가
  지나면 프로세스째 kill한다(`scheduleMtWorkerStop`) — 다음 사용 때 재기동+재로드(~20초).
  패키징: 의존성 트리(onnxruntime-node는 N-API라 Electron ABI 무관, sharp는 win32 프리빌트 강제 설치)와
  models/가 함께 동봉된다 — 자세한 절차는 DEVELOPMENT.md.
- **한국어 곡명 표기**(`preferKoreanLabel`): 고른 가사의 제목이 원어면, ① 채택된 같은 곡 후보 중 한글 제목
  등록본, ② 없으면 영상 제목의 한글 표기(괄호 병기 등) 순으로 표기만 바꾼다. 번역 모델 없이 가능한 범위 —
  영상 제목·DB 어디에도 한글 표기가 없는 곡(공식 원어 제목뿐)은 원어 그대로 남는다.
  표기용 DB 제목은 `cleanLyricLabel`로 "[가사/해석/발음]" 같은 꼬리표를 뗀다. 플로팅 창은 유튜브 제목이
  한글인데 DB 제목이 원어면 한글 쪽을 유지한다(매칭 순간 원어로 바뀌던 문제).
- **Alt+1/2 꾹 누르기 가속**: 자동 반복 중에는 걸음을 ±4, 1.5초 이상이면 ±8로 키운다(첫 입력은 ±1 즉시). 볼륨 플래시는 갱신 중 애니메이션을 재시작하지 않는다 — 시작점(투명)에 묶여 안 보였다.
- **Alt+` 음소거 토글**: 렌더러 `toggleMute()`가 직전 볼륨을 기억해 0↔복원(없으면 50). 가사 창에는 🔇/🔊 플래시.
- **저작권 음악 정보 폴백**: 영상 제목으로 못 찾으면 InnerTube `next` 응답의 `videoAttributeViewModel`
  (설명란 '음악' 카드: 곡명 `title`, 아티스트 `subtitle`)로 한 번 더 검색한다(`fetchVideoMusicInfo`, 캐시).
- **Alt+Q/E는 즉시 이전/다음 곡**(판정 대기 없음). 되감기/빨리 감기는 **Alt+W를 누른 채 Q/E를 꾹** 누르는
  코드. 전역 단축키는 키를 뗀 순간을 모르지만 누르고 있으면 OS 자동 반복으로 콜백이 계속 오므로: Alt+W 콜백이
  **최근 1초 안**에 왔으면 W를 누르고 있는 것으로 본다(W의 첫 자동 반복은 키 반복 지연 500ms~1초 뒤에야
  오므로 350ms로 잡았을 땐 그 사이에 누른 Q/E가 단발로 새어 "전혀 안 된다"고 느껴졌다) → 그때 오는 Q/E는
  슬라이드(100ms마다 ±2초); 시작되면 Q/E 자동 반복이 250ms 안에 이어지는 동안 계속. 코드가 아닌데 Q/E를
  붙잡고 있으면 자동 반복을 무시해 곡을 연달아 넘기지 않는다. Alt+W 자체의 재생/일시정지는 250ms 뒤 확정 —
  그 안에 Q/E가 따라오면 토글하지 않으며, 1초 안의 두 번째 Alt+W는 자동 반복으로 간주돼 무시된다.
- **마우스 히트박스 = 창 전체 (v1.44.0)**: 클릭 활성화 상태면 창 전체가 마우스를 받는다(`setIgnoreMouseEvents(false)`). 예전의
  '상호작용 요소(.hit) 위에서만 받기'(`lyrics:hit`, forward 모드)는 사용자 요청으로 되돌렸다. 대신 커서가 창 위에 있으면
  (`body.hover`) 창 경계 점선 테두리와 오른쪽 위 손잡이·톱니가 보인다. 잠금이면 통째로 무시(그대로).
- **마우스로 켜고 끄기 (v1.44.0)**: 클릭 활성화 상태에서 왼쪽 사각형(영상)을 누르면 `coverMode: 'none'`, 가사를 누르면
  `showLyrics: false`. 사각형은 창 이동 손잡이이기도 해서 누르는 동안 한 번이라도 4px 넘게 움직이면 이동으로 본다. 커서가 창 위에
  있으면 모서리에 뜨는 ✕(`.hide-part`)도 같은 일을 하는 보조 버튼이다. (영역 클릭을 없애고 ✕만 남긴 적이 있으나 사용자가
  편하게 쓰던 동작이라 되살렸다 — 없애지 말 것.) 꺼 둔 것은 커서가 창 위에 있을 때만 오른쪽 위에 반투명한 "＋ 왼쪽 영상 / ＋ 가사"로 보이고
  누르면 다시 켠다. 곡 제목·재생바는 대상 아님. (한때 Alt+F 초점 토글을 만들었으나 사용자가 파기 — 꺼진 객체엔 초점을 줄 수 없다.)
- **재생 컨트롤은 누를 수 있을 때만 (v2.0.1)**: 잠금(클릭 통과) 중엔 컨트롤을 빼고 재생바는 시간 글자 없는 3px 선만 —
  그만큼 사각형이 커진다(`applyLyricsSettings`의 coverSize). 잠금을 풀어도 커서가 창 위에 있을 때(`body.hover`)만 보이고,
  평소엔 자리는 둔 채 투명(커서를 올려도 배치가 흔들리지 않게). 버튼은 볼륨·톱니와 같은 선 아이콘(SVG — 재생/일시정지는
  `hidden` 특성을 직접 바꾼다, SVG 요소엔 `.hidden` 속성이 없다).
- **줄 바뀜 미끄러짐 (v2.0.1)**: 한 칸 넘어갈 때만 새 배치를 그린 뒤 블록 전체를 옛 자리(바로 아래 줄이 있던 높이)에서
  0.2초 동안 올린다(`slideLines` — Web Animations transform, 합성기만 일한다; 창이 숨었거나 '동작 줄이기' 설정이면 생략).
- **가사 배경 `lyricsBackdrop` (v2.0.1)**: `chips`(기본, 줄마다 칩) | `panel`(가사 칸 전체에 판 하나 + 위아래 페이드 마스크 —
  줄 길이마다 들쭉날쭉한 칩 끝이 없다). 예전에 사용자 요청으로 뺀 페이드 마스크는 `panel`을 고를 때만 쓴다.
- **재생바 길이 = 왼쪽 사각형 한 변**: 사각형이 꺼져 한 열로 쌓여도(`stacked`) `--cover-size` 그대로(불필요하게 길지 않게).
- **크기 슬라이더로 리사이즈할 때도 테두리**: `updateLyricsSettings`가 폭/높이 변화를 보면
  `pulseLyricsOutline()`으로 드래그 때와 같은 점선 테두리를 0.7초 띄운다.
- **설정 팝업**: 플로팅 창의 톱니는 메인 창을 열지 않고 `lyrics-settings.html`(프레임 없는 반투명 카드,
  플로팅 창과 같은 분위기)을 플로팅 창 옆에 띄운다. 팝업 밖(다른 창·프로그램)을 누르면 포커스를 잃는 순간 닫힌다(`blur`, v1.44.0) —
  톱니를 다시 눌러 닫은 경우 그 클릭으로 다시 열리지 않게 400ms 안의 재열기는 무시. 값은 main이 소유하며 메인 창의 설정 페이지 섹션과
  팝업 양쪽에 `lyrics:settings`로 뿌려 항상 같다.
- **글꼴**: `fontFamily`(default/noto-sans/ibm-plex/gowun-dodum/noto-serif/nanum-myeongjo/gowun-batang) —
  Google Fonts 웹폰트라 오프라인이면 시스템 글꼴로 대체된다. 가사 보기(영상 위 가사)는 별도로
  `settings.json`의 `lyricsView: {font, scale}`(글꼴·크기 60~180%)를 쓴다.
- **드래그 중 테두리** (v1.44.0부터는 커서가 창 위에 있을 때도): 창이 완전히 투명해 어디를 잡을 수 있는지 알기 어렵다. 드래그는
  `-webkit-app-region`이 OS로 넘겨 렌더러가 알 수 없으므로, main이 `BrowserWindow`의 `move` 이벤트로
  판단해 `lyrics:dragging`을 보낸다(상태가 바뀔 때만 — `move`는 초당 수십 번 온다. 멈춘 뒤 260ms,
  `moved` 뒤 120ms에 해제). 창 쪽은 `body.dragging`으로 `#lyrics-shell::after`(점선 테두리)를 띄운다.
- **잠금(클릭 통과) 모드**: 게임처럼 마우스를 쓰는 프로그램 위에 띄울 때, 조준이 가사 창 위로 가면
  포인터가 창에 걸려 게임 밖으로 나가는 문제가 있다. 설정의 "클릭 통과 (잠금)"을 켜면
  `BrowserWindow.setIgnoreMouseEvents(true)`로 창 전체를 히트 테스트에서 빼 클릭·이동이 아래 창으로
  그대로 전달된다. `{forward: true}`는 쓰지 않는다 — 마우스 이동까지 받으면 눌리지도 않는 버튼이
  hover로 떠서 혼란스럽다. 창 쪽은 `body.locked`로 동작 버튼/볼륨 팝오버를 감춰 잠긴 상태임을 보여준다.
  **잠금 중에는 창을 드래그하거나 누를 수 없으므로 해제는 메인 창의 설정 페이지(또는 Alt+4)에서 한다.**
  검증(Windows, 실측): 잠금 켜기 전 창 중앙 좌표의 `WindowFromPoint`는 가사 창(`YouTube Music Lyrics`),
  켠 뒤에는 그 아래 창(`Program Manager`)을 돌려준다 — 해제하면 다시 가사 창.
- **전역 단축키(Alt+1~5)**: `globalShortcut`으로 등록한 OS 핫키. Alt+1/Alt+2는 마스터 볼륨 ∓1
  (볼륨은 렌더러가 소유하므로 `lyrics:control('volume-step', ±1)`로 요청하고, 새 값이 상태로 돌아오면
  `lyrics:flash`로 가사 창에 `🔊 볼륨 N`을 띄운다 — 게임 중에는 앱 슬라이더가 보이지 않는다),
  Alt+3은 가사 창 표시/숨김, Alt+4는 클릭 통과 토글, Alt+5는 **가리기 해제 전용**(`keepLyricsOnTop`),
  Alt+Q/W/E는 이전 곡·재생/일시정지·다음 곡(메인 창의 `lyrics:control`로 전달).
  Alt+3(창 표시/숨김)은 `showInactive`/`hide`라 **포커스를 건드리지 않는다**. Alt+4(잠금 토글)만
  **조작 주체까지 옮긴다** — 전체화면 게임은 마우스 커서를 잡고 있어서 잠금만 풀어도 포커스가 게임에 있는 한 커서가
  보이지 않아 가사 창을 누를 수 없기 때문이다: 잠금 해제 시 `lyricsWindow.focus()`(게임이 커서를
  놓아준다), 다시 잠글 때 `blur()`로 원래 쓰던 창으로 돌려준다. 참고로 Windows는 백그라운드 프로세스의
  `SetForegroundWindow`를 막지만(디버거로 부른 `focus()`가 게임에서 무시되는 것을 실측), **핫키를 받은
  프로세스는 이 제한에서 면제**되므로 실제 키 입력 경로에서는 동작한다.
  등록은 조합당 배타적이라 다른 프로그램이 선점하면 실패하며, 그 결과를 `lyrics:shortcuts` IPC로
  설정 패널 안내문에 빨간 글씨로 표시한다(조용한 실패 금지). 잠금이 바뀌면 가사 창 위에
  `🔒 클릭 통과 ON/OFF`를 1.6초 띄운다 — 게임 중에는 설정 창을 볼 수 없기 때문. 앱이 여러 개
  떠 있으면 먼저 뜬 인스턴스가 핫키를 가져간다. **주의: 등록된 조합은 게임에 전달되지 않는다.**
- **불투명도 2종**: `backgroundOpacity`는 가사 줄 칩과 버튼 배경(`--lyrics-bg`), `uiOpacity`는 왼쪽 열 전체와
  상태 문구(`--ui-opacity`)에 적용된다 — 가사는 진하게 두고 앨범·재생바만 흐리게 하는 식의 조합이 가능하다.
- **줄 묶음**: `parseLrc`는 같은 시각에 붙은 여러 줄(ALSong의 원문·발음·번역)을 한 항목으로 합쳐 `text`를
  줄바꿈으로 잇는다. 창은 첫 줄을 원문(크게), 나머지를 발음/번역으로 그리므로 3줄짜리 블록 하나가
  한 시점에 대응한다 — 묶지 않으면 현재 줄이 번역 줄, 이전 줄이 발음 줄로 어긋난다.

- 렌더러가 넘기는 제목·아티스트는 유튜브 **영상 제목과 채널명**이다(`[MV] IU(아이유) _ Good Day(좋은 날)`,
  `BTS (방탄소년단) 'Dynamite' Official MV` / `1theK (원더케이)`, `IU - Topic`). ALSong 검색은 제목·아티스트
  모두 부분 문자열 매칭이라 이 원문을 그대로 넣으면 DB에 가사가 있어도 0건이 된다(실측). 그래서
  `buildLyricQueries`가 `[MV]`·`Official MV`·`(가사/해석)`·`【オリジナル曲】`·`(Feat. …)`·`歌ってみた`·이모지 같은
  태그를 걷어내고, 따옴표 제목(`'Dynamite'`, `「アイドル」`)이나 구분자로 아티스트/제목을 나눈다 —
  `-` `_` `|`는 "아티스트 - 제목", ` / `(및 공백 없는 `flos/R Sound Design`)는 일본 관례대로 "제목 / 아티스트",
  `설명문🔥: 아티스트 - 제목`(번역 채널 관례)은 콜론 앞을 버린다. 선두 `【Ado】`·`[레오루]`와 말미 `【Eve】` 라벨은
  아티스트 후보로만 쓴다. 괄호 병기(`Good Day(좋은 날)` → `좋은 날`, `Good Day`; 한글 우선)와 채널명
  (`- Topic`, `Official`, `VEVO`, `외 2명` 제거, `feat.`/`&`/`×` 뒤는 잘라 첫 아티스트만)에서 후보를 뽑아
  **제목×아티스트 → 나머지 조합(뒤집은 Title - Artist 순서 등) → 제목 단독** 순으로 첫 결과가 나올 때까지
  검색한다. 아티스트 이름을 제목으로 검색하지는 않는다(엉뚱한 곡만 걸림). 수동 검색(`lyrics:search`)도
  같은 정제를 거친다.
- **채택 기준(2026-08 개선)**: 후보는 `lyricMatchScore`를 통과해야만 쓴다 — 제목 유사도(정규화 후 동일=1,
  포함 관계면 짧은/긴 길이 비율) ≥ 0.8 이면서 아티스트가 일치하거나, 주 제목과 정확히 같을 것.
  주 제목 정확 일치라도 아티스트가 다르면(동명이곡) 재생시간이 맞을 때만(±15%) 받는다.
  괄호 병기 같은 보조 제목 변형은 아티스트까지 맞아야 한다("keep me going (BIRDBRAIN)"의 BIRDBRAIN이
  다른 가수의 BIRDBRAIN을 잡던 문제). 정렬도 **채택 여부 → 제목 유사도 → 아티스트 → 한글 → 재생시간**
  순으로 바꿨다 — 예전엔 한글 여부가 최우선이라 이름만 비슷한 다른 곡의 한글 가사가 진짜 곡을 이겼다.
  ALSong 검색은 첫 결과에서 멈추지 않고 채택 후보가 나올 때까지 최대 6조합을 모아 병합한다.
  잡음 처리 추가: `전체듣기/전곡/Full Album/정규 N집`, 말미 발매일 `- 2015.03.20`, 세로선 대용 `ㅣ`
  (`ㅈㅣㅂ`처럼 자모로 쓴 제목은 예외), 맨 앞의 따옴표 인용구("가사 한 줄" 제목 [앨범]).
  측정(사용자 재생목록 55곡): 오답 7 → 0, 미검출 8 → 4(남은 것은 앨범 전체 영상). 이름만 비슷한 곡을
  보여주느니 "찾지 못함"이 낫다는 원칙.
- **제목/아티스트 파싱 규칙(사용자 신고 사례로 보강)**:
  - **채널명 규칙**: 구분자 어느 쪽이든 채널명과 같거나 서로 포함하는 조각이 아티스트다 —
    "그 아이 시크릿 - Eve MV"(채널 Eve)는 "아티스트 - 제목" 관례와 반대. 한 글자 한자 예명("遊" ⊂ 宮下遊)도 인정.
  - **문자 체계 분리**: "춤 踊"처럼 구분자 없이 한글 표기와 원어 표기를 나란히 쓴 제목은 체계별로 나눠
    "춤", "踊" 두 변형을 만든다. 괄호 병기 안의 "/" 대안("해바라기(ひまわり / Himawari)")도 각각 변형으로.
  - **뒤집은 조합의 제목(=아티스트 후보)은 검색에만 쓰고 채택 판정용 제목 목록에는 넣지 않는다** —
    "Ado"가 제목으로 취급돼 제목이 "…Ado…"인 쓰레기 항목이 채택되던 문제.
  - **가수 미상 항목은 채택하지 않는다** — `<알 수 없음>`뿐 아니라 가수 칸이 제목과 같거나 40자를 넘는 것
    (유튜브 제목을 통째로 올린 쓰레기 항목)도 포함.
  - **DB 항목 제목도 같은 정제를 거쳐 비교한다**(`candidateTitleVariants`): "Chenomio -フィクションです。feat.重音テト"
    처럼 "아티스트 - 제목 feat.X" 꼴로 올라온 항목은 아티스트 조각·feat·잡음을 뗀 핵심 제목으로도 맞춰 본다
    (수동 검색으론 나오는데 자동으론 못 찾던 사례). 같은 곡이 여럿이면 제목이 깔끔한 항목을 앞에 둔다.
  - **일본 곡 판정**: 원제목에 가나가 있으면 일본 곡으로 보고, 제목만 같은 후보는 제목·아티스트·가사에
    가나가 있을 때만 받는다(동명의 한국 곡 "해바라기 — 박상민" 배제). 정렬에도 반영.
  - "Covered by X"는 제거(부른 사람은 채널명으로 충분), 아티스트 조각 앞의 설명 문장("함께서 즐거웠어요.
    요네즈 켄시")은 버린다.
  - 검색창 기본값은 유튜브 제목이 아니라 **정제한 제목/아티스트**(`lyrics:parse`).
  - 한계: DB에 한국어 표기 제목이 없는 곡(예: "래그트레인"만 있고 "ラグトレイン"로 등록된 경우)은 못 찾는다 —
    표기 변환 사전이 없다.
- (v1.x 초기 — 지금은 `src/lib/lyrics-search.js`가 여러 출처를 동시에 조회한다, 아래 "가사 검색 재설계") `main.js`가 이 후보 조합으로 **ALSong SOAP API를 먼저 검색**한다. 검색 결과(최대 100건)는 가사 본문을
  받기 전에 제목·아티스트 일치도로 정렬해 상위 16건만 상세 가사를 병렬로 받고 한글 포함 여부를 확인한다
  (제목 단독 검색은 여러 가수의 곡이 섞여 오므로 자르기 전에 정렬해야 한다).
- ALSong 후보는 한글 포함 여부를 최우선으로 하고, 제목·가수 일치도와 가사 마지막 시각(재생시간
  근사치)을 차례로 비교해 선택한다. 따라서 ALSong 검색 결과의 첫 항목을 무조건 사용하지 않는다.
- ALSong에 한글 가사가 없을 때만 LRCLIB의 syncedLyrics를 원어 fallback으로 조회하며, 창 하단에
  `한글 번역 없음 · 원어 가사`를 표시한다.
- **다른 topmost 창에 가려질 때**: 작업 표시줄·알림 플라이아웃도 topmost라 같은 밴드 안에서 z-order가
  밀리면 가사 창을 덮는다(사용자 실측 스크린샷). 폴링으로 계속 감시하지 않고 **창을 보이게 할 때와
  Alt+5를 누른 직후에만** `keepLyricsOnTop()`으로 다시 올린다(다른 단축키는 이 동작을 하지 않는다)
  (`isAlwaysOnTop()`이 false면 `setAlwaysOnTop` 재설정 + `moveTop()`; 둘 다 `SWP_NOACTIVATE`라
  포커스를 건드리지 않는다). 검증: 가사 창 위를 덮는 TopMost 창을 띄운 뒤 `WindowFromPoint`가 그 창을
  가리키는 상태에서, 앱의 이 경로를 실행하자 다시 가사 창을 가리켰다(덮은 창은 계속 살아 있는 상태).
- **항상 위 표시(Windows)**: `setAlwaysOnTop(true)`의 기본 level `'floating'`은 Windows에서 창을 작업 표시줄
  뒤에 두려고 z-order를 재배치하며, 이때 TOPMOST가 풀려 `isAlwaysOnTop()`이 false가 되고 창이 메인 창 뒤로
  숨는다(Electron 41 실측 — "플로팅 창이 아예 안 뜨는" 증상). 그래서 win32에서는 `'screen-saver'` level로
  호출한다(`LYRICS_TOP_LEVEL`). 표시·숨김·설정 토글 후에도 최상위가 유지됨을 확인.
- 검색 버튼으로 ALSong/LRCLIB 결과를 직접 선택할 수 있고, 현재 창의 위치는
  `%APPDATA%/YouTube Music Player/lyrics-window.json`에 저장된다.
- 창 설정 UI는 메인 창 **설정 페이지를 아래로 스크롤하면 나오는 "플로팅 가사 창" 섹션**이다
  (`#lyrics-settings`, `views/settings-panel.js` — v2.0.0 이전엔 디자인 설정 모달 아래쪽). 플로팅 창의 톱니(`lyrics:settings:open`)는
  이제 메인 창이 아니라 별도 설정 팝업을 연다(`showLyricsSettingsWindow`, 위 "설정 팝업"). 렌더러는 아직 `lyrics:open-settings`를
  받으면 설정 페이지로 이동(`navigate('settings')`)해 그 섹션까지 스크롤하지만, 지금 main에는 이 메시지를 보내는 곳이 없다. 값은 `lyricsOverlay.saveSettings`/`resetSettings` IPC로 main이
  `%APPDATA%/YouTube Music Player/lyrics-settings.json`에 저장하고, 바뀐 설정을 가사 창과 메인 창 양쪽에
  `lyrics:settings`로 브로드캐스트한다. 가로·세로 크기는 `BrowserWindow.setBounds()`로 즉시 반영하며,
  가로·세로는 숫자 입력과 슬라이더가 양방향으로 물려 있고(드래그 중 실시간 리사이즈), 가사 배경 불투명도·
  인터페이스 불투명도·글씨 크기·왼쪽 사각형 모드·곡 정보/상태 문구, 재생바와 재생 컨트롤·이전/일시정지/다음·
  볼륨 버튼, 항상 위 표시를 각각 조절할 수 있다. 슬라이더는 값이 초당 수십 번 바뀌므로 main의
  `saveLyricsSettings`/`saveLyricsBounds`는 250ms 디바운스 후 한 번만 디스크에 쓴다(종료 시 flush). 가사 창의 컨트롤은 IPC를 통해 메인 재생 대기열의
  이전/다음/일시정지 동작을 호출한다.

## 좌우 패널 레일(반 최소화)

패널 사이 핸들을 드래그해 폭이 `RAIL_ENTER`(150px)보다 좁아지면 `layout.sidebarRail`/`queueRail`이 켜지고
패널이 `RAIL_WIDTH`(76px)로 고정되며 `body.sidebar-rail`/`queue-rail`이 붙는다 — 목록의 썸네일 타일(52px)만
남고 헤더·입력폼·이름·부가 버튼은 숨는다. 다시 넓게 끌면 그 자리에서 평소 상태로 돌아온다(폭은 포인터를
그대로 따라간다). 접기 버튼(`resizer-btn`)은 예전처럼 **완전히 숨기는** 동작이고, 레일은 **드래그로만**
들어간다 — 접었다 펴면 레일 상태로 돌아온다. 상태는 `settings.json`의 `layout`에 저장된다.

- 레일에서는 이름이 보이지 않으므로 행의 `title`(툴팁)에 재생목록/곡 이름을 넣는다.
- 재생목록 행의 재생 버튼만 `.pl-play`로 표시해 레일에서 **타일 위에 겹쳐** 보여준다(호버) — 재생목록을
  열지 않고도(예전 중앙 최소화 중에도) 재생을 시작할 수 있어야 하기 때문. 나머지 버튼(셔플·수정·삭제)은 우클릭 메뉴로.
- 현재 재생 중인 대기열 항목과 활성 재생목록은 타일에 포인트색 외곽선으로 표시한다.
- (v1.x) 중앙 최소화(`body.center-min`)와 겹칠 때는 레일 패널이 좁은 폭을 유지하고 남는 폭을 반대쪽 패널이
  가져갔다(둘 다 레일이면 둘 다 좁게). v2.0.0에는 중앙 최소화가 없다 — 가운데는 늘 페이지가 채운다.

## 백그라운드 스로틀링 차단 (최소화해도 재생이 멈추지 않도록)

크로미움은 숨겨진 페이지의 타이머를 1초 간격으로 늦추고, 5분이 지나면 1분 간격까지 늦춘다
(Intensive Wake Up Throttling). **실측**: 창을 숨긴 뒤 렌더러의 250ms 인터벌이 60초 동안 60회 →
그다음 30초 동안 1회로 떨어졌고, 재생 상태가 `paused`로 굳어 진행 위치가 멈췄다. 앱은 곡 종료 감지(1초 폴링),
직접 재생의 광고 스킵(100ms 인터벌), 가사 창으로 보내는 진행 위치(250ms)를 전부 타이머에 의존하므로
"최소화하고 다른 프로그램을 쓰면 노래가 멈추는" 증상이 그대로 나타난다. 음소거 영상(가사 창 미러)은
아예 일시정지된다. 그래서 `src/main/index.js` 최상단에서

```
disable-background-timer-throttling / disable-renderer-backgrounding /
disable-backgrounding-occluded-windows / disable-features=IntensiveWakeUpThrottling,CalculateNativeWinOcclusion
```

네 가지를 끄고, 메인 창·가사 창은 `webPreferences.backgroundThrottling: false`, 폴백 웹뷰는 생성 시
`wc.setBackgroundThrottling(false)`를 호출한다. `CalculateNativeWinOcclusion`까지 끄는 이유는 Windows에서
**다른 창에 가리기만 해도** 같은 경로로 렌더러가 백그라운드 처리되기 때문이다. 적용 후 실측: 창을 숨긴 채
250ms 인터벌이 30초마다 정확히 120회(=4/s), 재생 상태 `playing` 유지, 웹뷰 타이머도 동일.

**타이머를 살려도 남는 문제 — 숨김 상태에서는 워치페이지가 자동재생을 시작하지 않는다.** 곡이 끝나
다음 곡의 워치페이지를 새로 띄우면 `video`는 `readyState 4`로 준비되지만 `paused` 상태로 남는다
(실측: 그 상태에서 `video.play()`를 직접 부르면 에러 없이 즉시 재생된다 — 즉 크로미움이 막는 게 아니라
유튜브 페이지가 스스로 시작하지 않는 것). 그래서 주입 인터벌이 `window.__appWantsPlay`(앱이 보는 "재생 중이어야
하는 상태")를 보고 **아직 시작되지 않은 영상(재생 위치 1.5초 미만)만** `play()`로 밀어준다. 사용자가 곡 도중에
멈춘 것을 되살리지 않기 위한 위치 조건이며, 앱의 일시정지 버튼(`togglePlayback`)은 `__appWantsPlay=false`로
의도를 남긴다. 참고로 **볼륨 0(무음)으로 숨겨두면** 크로미움이 들리지 않는 영상을 백그라운드에서
일시정지시키므로(실측) 무음 감상은 이 보정으로도 이어지지 않는다 — 실제 사용(소리 있는 재생)에는 해당 없음.

## 가사 보기 (영상 위 오버레이)

하단 재생 바의 가사 보기 버튼(책 버튼 옆)은 영상 위에 `#lyrics-overlay`(`web/js/core/lyrics-view.js`)를 띄운다 — v2.0.0부터 영상은
'지금 재생' 페이지에서만 보이므로 다른 페이지에서 누르면 먼저 '지금 재생'으로 이동해 켠다(홈의 지금 재생 카드 '가사'도 같다) — 오른쪽 84% 폭에
전체 가사를 오른쪽 정렬로 세로 나열하고(한 줄은 꺾지 않고 한 줄로 — 그래도 넘치면 그 줄만 글씨를 줄여 맞춘다 `fitLyricLines`, v1.44.0), 현재 블록을 세로 중앙에 맞춰 `translateY` 전환으로 부드럽게 이동한다.
현재 블록은 밝고 선명하게, 멀어질수록 옅고 흐리게(`d1`/`d2`/`d3`/`far` 클래스 — blur 필터), 원문은 크게·발음은
작게·번역(마지막 보조 줄)은 중간 크기.

- 가사 데이터는 main이 `lyrics:data`로 **메인 창에도** 보낸다(`sendLyricsToMain` — 객체가 바뀔 때만; 창 재로드
  시엔 `lyrics:data:get`으로 받아온다). 플로팅 창을 열지 않아도 main은 곡이 바뀔 때마다 가사를 찾아두므로
  오버레이만 켜도 즉시 표시된다. 진행 위치는 렌더러 자신이 발행하는 `lyricsPublishedState`를 마지막 갱신
  시각(`lyricsStateAt`)부터 보간한다(임베드 250ms, 직접 재생 1s 주기).
- 영상 위 **가사 검색 / 가사 다시 찾기** 버튼(예전엔 하단 재생 바)으로 메인 창에서도 ALSong/LRCLIB 결과를
  골라 적용할 수 있다(`#lyrics-search-modal`, 플로팅 창의 검색과 같은 IPC).
- 오버레이는 `pointer-events: none`이라 영상 클릭·유튜브 컨트롤을 가리지 않는다. z-index는 폴백 웹뷰와 같은
  2(DOM 순서상 위)(v1.x에선 곡 구성/검색 오버레이(3)보다 아래 — v2.0.0에선 둘 다 페이지). 몰입 모드에서는 하단 재생 바가 사라지므로 왼쪽 아래에
  썸네일·제목·아티스트·이전/일시정지/다음·경과 시간 블록(`#lyrics-overlay-info`)을 함께 그린다
  (일반 모드에서는 하단 바가 같은 정보를 보여주므로 숨김). 표시 여부는 저장하지 않는다.

## 곡 제목·아티스트

- 1순위: 전곡 수집 시 페이지에서 한 번에 확보 (즉시 표시)
- 폴백: 유튜브 oEmbed(`youtube.com/oembed`) 곡별 조회 + `titles.json` 디스크 캐시
- 썸네일: `https://i.ytimg.com/vi/<id>/mqdefault.jpg`

## Windows 패키징

- `electron-packager` (win32/x64)는 WSL에서 wine 없이 동작하지만 exe 아이콘은 넣지 못함
  → Windows용 `rcedit-x64.exe`를 WSL interop으로 실행해 `--set-icon`.
  interop에서 cmd 따옴표가 잘 깨지므로 `.bat` 파일로 우회하는 것이 안전하다.
- `ELECTRON_RUN_AS_NODE=1 "YouTube Music Player.exe" script.js`로 패키징된 런타임에서
  Node 스크립트를 실행해 Windows 환경 검증에 활용 가능.
- 앱 로고(2026-08 교체): 녹색(#1DB954) 라운드 사각 타일 + 검정 사운드바 3개(왼쪽부터 낮아지며
  재생 방향을 암시), 플랫·무그라데이션. Python PIL로 4096px에 그려 LANCZOS 다운스케일 →
  `icon.png`(256) + `icon.ico`(16~256 멀티사이즈 PNG 엔트리). 상단 바의 브랜드 마크는 같은
  사운드바 모티프의 인라인 SVG로, 색은 테마 포인트 색(`--accent`)을 따른다.

## 오디오 가드 · 이퀄라이저 · 플로팅 가사 배치 (2026-10-04)

- **볼륨 누출 원천 차단 (`src/inject/audio-guard.js`, main 쪽은 `src/main/audio/guard.js`)**: 앱 볼륨 1에서도 곡이 바뀔 때 순간적으로 100% 소리가 났다(사용자 보고, 청력 위험).
  유튜브가 영상 시작 때 자기 저장 볼륨을 복원하는데, 앱의 모든 보정(`setVolume`, 100ms 인터벌, `volumechange` —
  이 이벤트도 큐에 들어가는 비동기다)은 이미 소리가 난 **뒤**에 돈다. 그래서 영상 요소의 `volume` setter 자체를
  가로채 `min(요청값, cap)`만 실제로 적용한다 — 쓰는 순간 동기적으로 잘리므로 틈이 없다. getter는 요청값을 돌려줘
  유튜브가 계속 다시 쓰려 들지 않게 하고, `play()` 직전에도 상한을 걸어 기본 볼륨 1.0인 새 요소를 막는다.
  주입 위치: 메인 창 임베드 iframe(`did-frame-finish-load`·곡마다 `refreshEmbedChrome`에서 `webFrameMain.executeJavaScript`),
  직접 재생 웹뷰(`buildWebviewPreload`가 `userData/webview-preload.js`로 써 둔 프리로드 — v1.41.0부터 가드만 담는다,
  샌드박스라 로컬 파일 require가 안 되기 때문. 초기 상한은 `sendSync('audio:state')`로 페이지 스크립트보다 먼저 받는다).
  렌더러는 `onReady`에서 `audio:guard`로 임베드에 가드가 심긴 것을 확인한 뒤에야 재생을 허용하고, 가드가 있으면
  임베드에 올림값을 줘 가드가 소수점까지 정확한 상한으로 자르게 한다 — 그래서 정밀 볼륨 때문에 곡을 워치페이지로
  보낼 필요가 없어졌다(`precisePlaybackActive` 꺼짐). 가드가 없으면 예전 반올림 경로 그대로.
- **이퀄라이저**: v1.46.0에서 제거 — 아래 "재생이 Web Audio에 묶이던 문제" 참고.
- **플로팅 가사 배치**: 왼쪽 사각형을 끄면 `body.stacked` — 재생바·컨트롤을 `#lyrics-foot`(가사 아래)로 옮겨
  [곡 정보][가사][재생바·컨트롤] 한 열로 쌓는다(재생바는 좌하단·제목은 우상단에 떨어지던 배치 해소). 가사를 끄면
  `body.no-lines`로 남은 요소를 세로 가운데로 모은다. 창 이동 손잡이는 사각형 외에 톱니 옆 ⠿와 곡 정보 칩.
  레이아웃 프리셋: 크기·모양·표시 항목만 이름 붙여 최대 10개(`lyrics-presets.json`, 설정 팝업에서 저장/적용/삭제).
- **가사 줄 수 자동**: 3블록 고정을 없애고 줄 영역 높이에 들어가는 만큼 현재 줄 위아래로 대칭으로 채운다
  (범위 밖은 보이지 않는 자리 채움으로 현재 줄을 가운데에 고정, 멀수록 옅게). 매 프레임 DOM을 다시 만들던 것도
  현재 줄·줄 수·가사가 바뀔 때만 다시 그리도록 고쳤다(v1.39.0부터는 매 프레임 그리기 자체가 없다 — 아래 "자원 사용 줄이기"). 실측: 760×240/16px → 7줄, 760×520/12px → 22줄.
- **가사 싱크 보정 (Alt+A/D)**: 곡(영상 id)별로 ±250ms씩, `lyrics-offsets.json`에 저장. 플로팅 창과 메인 창 가사 보기
  모두 현재 줄을 고를 때 `progress + 225 + offset`을 쓴다. Alt+A = 가사 빠르게, Alt+D = 늦게.

## 소리 경로 전수 점검 — 볼륨과 무관하게 100으로 튀던 소리 (v1.43.1, 2026-10-11)

사용자 신고: "중간중간 마스터 볼륨과 무관하게 소리가 100으로 튄다"(볼륨 1~10 사용자에겐 청력 위험). 오디오 가드(위)는
메인 임베드·직접 재생 웹뷰만 지키고 있었고, **가드가 없는 소리 경로**가 남아 있었다.

- **원인 — 미리 듣기(자동 싱크용 숨은 분석 임베드)**: 메인 창 안 화면 밖 iframe(`autoplay=1`, URL에 `ymp=analysis`)이었고,
  가드는 이 프레임을 일부러 건너뛴다(소리를 받아야 하니까). 소리 받기 코드(`src/inject/analysis-capture.js` — `createMediaElementSource`로
  요소 소리를 스피커 대신 그래프로 돌린다)는 main이 1초 주기 폴링으로 심는데, **그 전에 임베드가 유튜브 자체 음량으로 1배속
  자동 재생을 시작했다**. 실측(격리 인스턴스): 뜬 지 약 0.6초에 `paused=false · muted=false · volume 0.496`(앱 볼륨 무관),
  주입 전까지 계속. 미리 듣기는 곡이 바뀔 때와 **곡 중간**(지금 곡 싱크가 끝나면 다음 곡 미리 받기)에 시작되므로 "중간중간"과 맞다.
- **수정**: 미리 듣기를 전용 숨은 창(`analysisWindow`, `show:false`·`focusable:false`·`skipTaskbar`)으로 옮기고 만들자마자
  `webContents.setAudioMuted(true)` — 페이지가 무엇을 하든(자동 재생, 광고용 다른 요소, 주입 실패) 스피커로는 아무것도 안 나간다.
  창 단위 음소거는 출력만 막고 Web Audio 처리는 그대로라 소리 받기는 같다(실측: 음소거 중 5초에 53조각, 5.5배속, 평균 진폭 4860).
  임베드는 리퍼러가 필요해(오류 153) 내장 서버의 `analysis.html?v=…&start=…`가 iframe을 띄운다. 받기가 끝나면 창을 닫고
  (메인 창이 닫힐 때도 — 숨은 창이 남으면 `window-all-closed`가 안 와 앱이 안 끝난다), 광고 도메인 차단도 이 창에 그대로 건다.
- **같이 막은 것**: 가사 창도 창 단위 음소거(소리를 낼 일이 없는데 미러 영상은 유튜브 `mute()`에만 기대고 있었다).
  직접 재생 웹뷰는 `web-contents-created`에서 태어날 때부터 음소거 — 렌더러는 새로 만든 웹뷰가 붙기 전에 게이트를 닫으려다
  실패(무시)하고 있었다. 이제 게이트는 닫힌 채 시작해 '음악 재생 중' 보고 때만 열린다(가드 상한은 그대로).
- **점검 결과 — 소리가 날 수 있는 곳 전부**: 메인 임베드(가드), 직접 재생 웹뷰(프리로드 가드 + 오디오 게이트), 미리 듣기 창
  (창 음소거), 가사 창(창 음소거). 그 밖의 `<audio>/<video>`/iframe은 앱 문서에 없다. 실측(볼륨 5 = 상한 0.0126, 곡 전환 5번 +
  새 웹뷰 1번, 50ms 간격 1044샘플, 같은 출처의 새 iframe에서 꺼낸 네이티브 `volume` getter로 실제 값을 읽음): 소리 나는 상태의
  최대 볼륨 — 임베드 0.0126, 웹뷰 0.0126, 미리 듣기 1.0이지만 창 음소거.

## 가사 검색 재설계 · 발음 표기 · 싱크 없는 가사 (2026-10-04)

- **검색 모듈 분리**: 가사 검색은 `src/lib/lyrics-search.js`(Electron 비의존 순수 Node 모듈)로 옮겼다 — 실제 곡 묶음으로
  반복 측정하기 위해서다(`test/lyrics-eval/`). main 쪽(`src/main/lyrics/manager.js`·`persist.js` 등)이 `findLyricsCandidates`·
  `searchAllLyrics`·`resolveLyricCandidate`·`fetchLyricsByRef` 등을 require한다.
- **불안정의 원인 1 — 알송 동시 요청**: 가사 본문 16건을 한꺼번에 요청했는데, 실측으로 동시 16개면 절반(16/32)이
  응답 없이 타임아웃되고 4개 이하면 0건이었다. 실패가 "가사 없음"으로 캐시되어 같은 곡이 찾아졌다 말았다 했다
  (아이리 칸나 - 최종화: 3번 중 2번 실패). 지금은 동시 4개 제한 + 최대 3회 재시도, 검색 중 요청이 끝내 실패하면
  `lyricFailureCount()`로 알아내 캐시하지 않고 15초 간격으로 최대 3번 다시 찾는다. 결과: 같은 입력 5/5 동일.
- **불안정의 원인 2 — 캐시 키**: 키에 제목이 들어 있었는데 렌더러가 곡 시작 때는 한국어 현지화 제목, 재생 중엔
  임베드의 원어 제목을 보내 같은 영상의 키가 둘로 갈렸다. 키는 이제 영상 id 하나(`id:<videoId>`)이고, 원어 제목은
  `altTitle`로 받아 검색어에 합친다(어느 표기로 등록돼 있든 찾게). 제목 자리에 id가 들어 있는 동안은 찾지 않는다.
- **느림의 원인**: 알송이 막히면 10초 타임아웃을 기다렸고, LRCLIB(요청당 1~2초)을 조합마다 순서대로 최대 6번
  기다렸다(실측 최대 62초). 지금은 알송·LRCLIB·NetEase를 동시에 조회하고, 알송에서 곡명·가수가 모두 맞는 한글
  가사가 나오면 다른 출처를 기다리지 않고 바로 돌려준다(어차피 최우선이라 결과는 같다). 다음 곡 가사는 곡 시작
  3초 뒤 미리 찾아 같은 키로 캐시해 둔다(`lyrics:prefetch`, 재생목록의 곡 길이를 `seconds`로 받아 둔다).
  진행 중인 검색은 `searchLyricsShared`로 공유해 미리 찾기와 재생 시작이 겹쳐도 한 번만 찾는다.
- **유튜브 음악 카드 우선**: 영상의 '음악' 정보 카드(Content ID 곡명·가수)를 검색과 동시에 받아(`fetchVideoMusicInfo`)
  검색어 맨 앞에 두고, "제목만 같은 동명이곡" 판정의 기준 제목도 카드 제목으로만 삼는다 — 잘못 해석된 영상 제목
  조각("Ado", "아 진짜 이걸 어캐 참아")이 같은 이름의 쓰레기 등록본을 끌어들이던 문제(실측)를 막는다.
- **본문 교차 검증**: 가수가 안 맞아 "제목만 일치"로 채택된 알송 한글 가사는, 다른 출처에서 곡명·가수가 모두 맞는
  가사가 있으면 본문(블록 첫 줄 정규화)이 30% 이상 겹칠 때만 쓴다. "Lemon / 하츠네 미쿠"처럼 이름만 같은 곡이
  붙던 문제를 막고, 표기만 다른 같은 곡(米津玄師 ↔ 요네즈 켄시)은 본문이 같아 통과한다.
- **출처 추가 — NetEase**: 일본·중국 곡과 보컬로이드·버튜버 곡의 싱크 가사가 많고 곡 길이를 정확히 줘 재생시간
  비교가 실제로 작동한다. 메타데이터로 채택 기준을 통과한 상위 3곡만 가사를 받는다. 별칭·번역 제목도 비교에 쓴다.
- **제목 해석 보강**: "/ THE FIRST TAKE"·연도 괄호·"Live Clip" 제거, 맨 앞 「제목」, 공백 없는 한·중·일 하이픈
  ("米津玄師-砂の惑星"), 두 언어 병기("A-제목 / 가-제목"), 맨 앞 한국어 설명 문장 제거.
- **싱크 없는 가사**: 어디서도 싱크 가사를 못 찾으면 LRCLIB·NetEase의 본문만 있는 가사를 `plain: true`로 쓴다.
  플로팅 창은 위에서부터 나열하고 Alt+Z/X로 넘기며(게임 중엔 휠을 못 쓰므로), 메인 창 가사 보기는 그 영역만
  휠을 받아 스크롤한다. **본문만으로 자동 싱크를 맞추는 것은 포기했다**: 오디오가 교차 출처 유튜브 프레임 안에서
  재생 순간에만 흘러 미리 분석할 수 없고, 노래 음성 인식 정렬은 반주 때문에 부정확하며 CPU를 크게 쓴다(게임 프레임 요구와 충돌).
- **외국어 가사 보강(`augmentForeignLyrics`, `src/main/lyrics/foreign.js`)**: 한글이 없는 가사에 원문 아래 줄로 한글 발음·번역을 붙인다.
  설정 `foreignMode`: `pron`(원어+발음) | `pron+web`(기본) | `web` | `off`(웹 번역은 아래 "웹 번역" 절). 영어(라틴 문자) 가사는 둘 다 하지 않는다.
  내장 모델 번역 `pron+tr` | `tr`은 v2.0.0에서 없앴다 — 저장된 값은 `pron+web` / `web`으로 옮긴다(`LEGACY_FOREIGN_MODES`, `src/main/lyrics/settings.js`).
  발음은 `pronounce.js`: kuromoji(IPADIC) 형태소 분석의 발음 필드(조사 は/へ/を → 와/에/오, 장음 ー)를 가나→한글
  표로 옮기고 ン=ㄴ받침·ッ=ㅅ받침, 조사·조동사·접미사는 앞말에 붙여 어절 단위로 띄운다
  ("あの日見た花の名前を僕達はまだ知らない" → "아노히 미타 하나노 나마에오 보쿠타치와 마다 시라나이").
  사전이 약 300MB를 써서 메인이 아니라 가사 워커 프로세스(`src/worker/lyrics-worker.js`, IDLE 우선순위, 5분 유휴 종료)에서 돌린다 — 로드 0.5초,
  곡당 수 밀리초. (아래는 없앤 내장 기계 번역의 기록) 기계 번역은 Windows 설치본 실측으로 로드 3.2초·줄당 0.5~1초·RSS 1.7GB이고, 사용자 PC 캐시에서
  "나 나 나 …" 수백 번 반복 같은 고장 출력이 확인돼 생성 시 `repetition_penalty 1.3`·`no_repeat_ngram_size 3`·
  길이 상한을 걸고 후처리로 반복을 줄이며, 의성어 줄은 번역하지 않는다. 캐시는 `mt-cache-v3`(`{pron, ko, web}` — v2는 번역 잡이 겹쳐 뒤섞인 번역이 남아 폐기).

## 번역 모델 교체: M2M100-418M → Tencent Hy-MT2-1.8B (2026-10-04) — v2.0.0에서 제거

> **v2.0.0에서 내장 모델 번역을 통째로 없앴다**(`node-llama-cpp` 의존성·`models/*.gguf`·워커의 번역 잡·설정 `pron+tr`/`tr`).
> 웹 번역(아래)이 품질·속도 모두 나았고, 986MB 모델과 1.2GB RSS가 게임 프레임 요구와 맞지 않았다. 아래는 모델을 고른 기록이다 —
> 다시 내장 번역을 검토할 때 참고.

- **엔진**: transformers.js(ONNX) → **node-llama-cpp**(llama.cpp, GGUF). `mt-worker.js`가 `import('node-llama-cpp')`로
  `models/Hy-MT2-1.8B-IQ4_XS.gguf`(986MB)를 연다 — `getLlama({ gpu: false, build: 'never' })`: GPU는 게임과 다투지 않게 끄고,
  사용자 PC에서 컴파일하지 않도록 미리 빌드된 바이너리(@node-llama-cpp/win-x64, 30MB)만 쓴다. 2스레드, IDLE 우선순위 그대로.
  프롬프트는 모델 공식 형식("Translate the following text into Korean. Note that you should only output the translated
  result without any additional explanation:"), 온도 0, 줄마다 `sequence.clearHistory()`로 독립 번역.
- **고른 근거(같은 일본어 가사 8줄, 실측)**: M2M100(2020) — Windows RSS 1.7GB, "당신의 목소리가 들릴 수 있습니다",
  사용자 PC 캐시에 반복 고장 다수. 범용 소형 LLM(Gemma3-270M, Qwen2.5-0.5B, Qwen3-0.6B)은 번역 대신 지어내거나
  추론을 출력해 탈락. 번역 전용 2025~26 모델: LMT-60-0.6B(993MB RSS, 들쭉날쭉), Hy-MT2-1.8B IQ2_M(오타), Q3_K_S(느리고
  어색), Q4_0(RSS 2.1GB) → **IQ4_XS**가 품질 최상("꿈이라면 얼마나 좋았을까요?", "강해질 수 있는 이유를 알게 되었어.
  나를 데리고 계속 가자."). Windows 패키징본 실측: 로드 1.2초, 줄당 약 1.3초(2스레드), RSS 1.2GB.
  텐센트의 1.25비트판(440MB, 1.5배 빠름)은 llama.cpp 전용 STQ 커널(PR #22836)이 정식 배포판에 없어 현재 로드 실패 —
  node-llama-cpp가 그 커널을 포함하면 교체 후보 1순위.
- **속도 보완**: 같은 원문 줄(후렴 반복)은 한 번만 번역(워커 `memo`), 지금 재생 중인 줄부터 번역(main이 `order` 전달).
- 의존성에서 `@huggingface/transformers`(onnxruntime·sharp 포함 ~300MB)를 뺐다 — 패키지 총량은 비슷(1.5GB).

## 웹 번역 (2026-10-04)

- 표시 모드 `pron+web`(원어+발음+웹 번역) / `web`(원어+웹 번역). (도입 때는 내장 모델 번역 `pron+tr` / `tr`과 별도로 뒀다 — v2.0.0부터 번역은 이것뿐.)
  유튜브 재생 자체가 온라인이라 네트워크 의존은 문제가 되지 않고, 품질·속도 모두 내장 모델보다 낫다.
- **판정(정답 = 알송 사람 번역, J-pop 7곡 42줄 + 속어 곡 11줄을 직접 읽고 비교)**: Bing이 최상 —
  "写真なんて紙切れだ" → "사진 같은 건 종잇조각일 뿐", "あっと言わすぜ ユニバース" → "한순간에 놀라게 할 거야, 유니버스".
  구글은 빠르지만 오역이 잦고("溢れてやまない" → "넘치지 않는"), 내장 Hy-MT2-1.8B는 존댓말·직역 투에 속어에서 무너진다.
- `src/lib/web-translate.js`(Electron 비의존): Bing `www.bing.com/ttranslatev3` — 번역기 페이지에서 IG·IID·key·token·쿠키를
  긁어 1시간 쓴다. 여러 줄을 `\n`으로 이어 보내 문맥을 살리지만 가끔 두 줄을 합쳐 줄 수가 어긋난다(61줄 → 58줄 실측)
  → 그 묶음을 반씩 나눠 다시, 4줄 미만까지 어긋나거나 Bing이 실패하면 구글 `translate-pa.googleapis.com/v1/translateHtml`
  (웹 번역 위젯 te_lib의 공개 키, 배열 입출력이라 줄이 절대 안 어긋남; HTML API라 `&<>` 이스케이프 + 엔터티 복원 —
  안 하면 "<fine>" 같은 낱말이 사라진다). Bing 실패 후 10분은 바로 구글. 묶음 400자(800자와 곡당 시간이 같고
  요청 하나가 짧다 — 55줄 한 묶음이 7.4초 걸린 적이 있어 타임아웃은 15초), 같은 원문(후렴)은 한 번만 보낸다.
  막혀 있는 것: 구글 `translate.googleapis.com`(gtx) 429, MS Edge 번역 토큰 404(이 망에서 실측).
- main(`augmentForeignLyrics`)에서 돈다 — 네트워크 대기뿐이라 CPU를 거의 쓰지 않아 워커가 필요 없다. 묶음이 끝날 때마다
  화면에 반영, 모든 묶음이 성공했을 때만 캐시(`mt-cache-v3`의 `web`; `ko`는 없앤 내장 모델 결과의 옛 칸). 전부 실패하면
  저장하지 않아 다음에 그 곡을 틀 때 다시 시도한다. **다음 곡 미리 찾기(`prefetchLyrics`)에서도 발음·웹 번역을 미리
  붙인다**(실측: 곡 전환 0.5초 만에 번역 완성 상태). (내장 모델 번역은 지금 곡의 번역 잡을 취소시켜 미리 하지 않았다 — v2.0.0에서 제거.)
- 보강 상태 표시 `augmented`: 끝난 보강만 모드 이름(`pron+web`), 덜 된 보강(곡이 바뀌어 취소, 웹 번역 일부 실패)은
  `pron+web…`. 곡 전환(`updateLyricsState`) 때 캐시된 가사의 `augmented`가 지금 모드와 다르면 다시 붙인다 — 예전엔 캐시에
  있는 곡은 이 경로를 안 타서 미리 찾은 외국어 곡에 발음이 안 붙고, 반쯤 된 번역이 그대로 남았다. `baseLyrics`는 원본으로
  돌릴 때 `augmented`도 지운다(남기면 '원어만'으로 돌린 곡이 그 모드로 돌아왔을 때 보강을 건너뛴다).
- **'번역 결과' 표시**(사용자 요청: 찾은 한글 가사가 아니라 번역이면 제목 옆에 표시): main이 번역 줄이 하나라도 붙으면
  `machineTranslated: true` + `translatedBy: 'web'`(옛 `'model'`은 내장 모델 — 제거)을 싣는다. 플로팅 창은 제목·가수 칩 옆 하늘색 칩
  `#lyrics-tr-badge`, 메인 창 가사 보기는 몰입 모드면 왼쪽 아래 곡 정보 제목 옆(`#lo-tr-badge`, 영상 위라 어두운 바탕),
  평소엔 하단 재생 바 제목 아래(`#np-tr-badge`, 가사 보기를 연 동안만). 툴팁에 번역 출처.

## 텍스트 가사 + 자동 싱크 + 가사 저장소 (2026-10-04)

사용자 명세: ① 싱크 가사가 없으면 텍스트 가사라도 구하되 **반드시 그 곡의 가사**여야 한다(제목·설명란·저작권 정보 등
모든 정보 활용). ② 1차 = 곡 전체 시간에 줄을 같은 간격으로 놓는 대략 싱크(소리 연산 없음), 그동안 2차 = 소리 ↔ 텍스트
발음을 맞춘 정밀 싱크를 계산한다. ③ 게스트 로컬 재생목록 곡만 가사+싱크를 저장(계정 연동 재생목록은 저장 안 함),
덮어쓰기·가사만 삭제 가능, 로컬에서 재생목록/영상이 사라지면 가사도 삭제. 저장되더라도 새 곡이 계속 들어오므로
탐색·연산·번역은 항상 실시간이어야 한다. 번역은 웹 번역(사용자 검증), 가사 선택은 "번역 유무"보다 "그 곡의 가사인지"가
최우선이며, 잘 되면 싱크 가사도 더 엄격히(틀린 싱크 가사보다 텍스트 가사 + 자동 싱크).

### 가사 출처 (src/lib/lyrics-search.js `findLyricsCandidates`, src/lib/lyrics-sources.js)
- 기존: 알송(싱크·번역 포함 많음), LRCLIB(싱크/본문), NetEase(싱크), Kugou(싱크 — v2.0.0, 아래 "가사 정확도·싱크 개선"). 추가: **Bugs**(한국 곡 — `player/lyrics/T/<트랙>`이
  싱크, `N/`이 본문), **utaten**(일본 — 후리가나 제거), **Genius**(머리말 `data-exclude-from-selection` 제거, 로마자·번역
  항목 제외), **영상 설명란 가사**(같은 영상이라 가장 믿을 만함 — `next` 응답의 attributedDescription).
- 막혀 있던 곳: uta-net 403, vocaloidlyrics.fandom(api 410·페이지 403), atwiki 403, j-lyric 접속 불가, 유튜브 자막
  `get_transcript`는 FAILED_PRECONDITION(PO 토큰).
- "그 곡의 가사" 장치: 일본 곡이면 가나 없는 후보(한글 발음 표기·로마자 — Bugs·Genius에 실제로 있음)를 버린다.
  설명란 덩어리는 산문 걸러내기(줄 끝 「。」·평균 길이 — デビットビット 설명란의 제작 후기 14줄이 가사로 잡혔던 실측)
  후, "歌詞/가사/Lyrics" 표시가 있거나 다른 출처 본문과 겹칠 때만 믿는다. 표시된 설명란 가사와 본문이 거의 안 겹치는
  싱크 가사는 다른 곡으로 보고 버린다. 텍스트 가사는 곡명·가수 모두 맞는 것만, 두 출처 본문이 일치하면 우선.
  최종 판정은 소리로 한다(아래) — 그래서 본문이 다른 대안 후보(alternatives)와 느린 출처 후보(extras)를 함께 돌려준다.
- 속도: 싱크 가사 경로는 그대로(알송·LRCLIB·NetEase·Bugs 동시). utaten·Genius(2~5초)는 백그라운드 — 싱크 가사가 없을
  때만 기다린다.
- **설명란 타임라인 (v1.42.0)**: 긴 모음 영상(클래식 모음·STUDY WITH MIKU 등)은 설명란에 트랙리스트를 적는다 —
  `0:28:18 곡명` / `1. 『곡명』 가수 03:22` / `(01:10) 곡명`. `extractDescriptionTimeline`(lyrics-sources.js)이 시각이 대체로
  늘어나고(80% 이상) 5분 넘는 시각까지 있는 줄 3개 이상을 찾으면 `findLyricsCandidates`가 다른 출처를 보지 않고 그대로
  싱크 가사로 돌려준다(`timeline: true`, `origin: 'timeline'`, `sync.kind: 'timeline'`). 콜론으로 끝나는 머리줄("French
  Suite No. 5 in G Major, BWV 816:") 바로 뒤 "I. Allemande" 줄들에는 머리줄을 붙인다(자기 콜론이 있는 줄에서 끊김).
  **자동 싱크를 돌리지 않는다**(`activateLyrics`·`registerSyncTarget`) — 예전엔 텍스트 가사로 보고 같은 간격 대략 싱크 후
  소리로 맞췄는데, 3시간 영상이면 창 수백 개를 인식하고도 노래 가사가 아니라 맞지도 않았다(사용자 지적: 42:17에 1:43:51
  줄이 떠 있었다). 예전 판이 트랙리스트를 텍스트 가사로 저장해 둔 곡은 `loadStoredLyrics`가 저장본을 버리고 다시 찾는다.

### 소리 → 발음 → 정렬 (src/lib/asr.js, src/lib/lyrics-align.js — 가능성 검토 실측은 /root/asrtest)
- 소리: 임베드 iframe·직접 재생 웹뷰 안의 오디오 가드(src/inject/audio-guard.js "소리 받아 두기")가 요소를 Web Audio 그래프로
  통과시키며 ScriptProcessor로 16kHz 모노를 쌓는다(출력은 0 — 소리에 섞이지 않음, 광고 중엔 안 받음, 청크마다 영상 시각·
  영상 id). **AudioContext는 기본 표본율** — 16kHz로 만든 컨텍스트는 이 환경에서 시계가 멈추고 영상까지 멈췄다(실측).
  main이 2초마다 `__ympCapTake()`로 가져온다(`pollCapture`). 소리는 재생되는 순간에만 흐르므로 첫 재생 중에 점진 계산한다.
- 음성 인식: whisper.cpp `whisper-cli`(asr/win-x64 = 공식 b5130 whisper-bin-x64.zip, MSVC 런타임은 Windows 기본 것) +
  `models/ggml-small-q8_0.bin`(264MB). 가사 워커(`src/worker/lyrics-worker.js`, 예전 mt-worker.js)가 IDLE 우선순위 별도 프로세스로 띄운다(2스레드).
  모델 비교(145초 곡, 정답 싱크 대비): base 실패(들은 글자 96/1251), small-q8_0 4스레드 28초·줄 99% ±1초,
  large-v3-turbo 172초(4배 — 실시간 불가). **DTW 시각(`-dtw small -nfa`)이 핵심** — flash attention이 켜져 있으면 t_dtw가
  -1이다. DTW 전/후 ±1초: CLAN QUEEN 90→99%, 히미츠 화성침공 57→91%, ヨルシカ 千鳥 77→100%(고정 차이 보정 후),
  보컬로이드(생명성 신드롬) 54%. 앞 창의 들은 글자를 프롬프트로 넘기면 맞춘 줄이 늘었다(71→76/78).
- **그래픽카드 판(설정 `asrGpu`, 기본 켬)**: `asr/win-x64-vk` = CrispASR v0.8.41(whisper.cpp 파생, MIT)의 Vulkan 빌드
  (`crispasr.exe`·`crispasr.dll`·`ggml*.dll` — 같은 크기의 `whisper.dll`은 복사본이라 뺐다). whisper-cli와 같은 인자·같은
  `-ojf` 결과라 모델·정렬은 그대로다. 외장 GPU는 `--diagnostics`의 `gpu` 줄에서 찾고 `GGML_VK_VISIBLE_DEVICES=<번호>` +
  `-dev 0`으로 고정한다(여럿 보이는 채로 `-dev 1`을 주면 조용히 CPU로 돌았다 — 실측). 내장 그래픽(Radeon 780M)은 이
  빌드에서 처리 중 죽어(exit 9) 쓰지 않는다. 실패하면 그 창은 CPU 판으로 다시 하고, 그 실행 동안은 CPU만 쓴다.
  실측(Ryzen 7840HS + RTX 4060 노트북, 앱의 SyncEngine 그대로): 곡 전체 인식 CLAN 44→17초, 화성침공 56→24초,
  千鳥 71→22초, 생명성 74→39초, ±1초 정확도 같음(100/96/100/69% vs 100/96/97/76%). 30초 창 하나는 whisper 안 계산
  1.0초(인코더 2.3초→0.13초) + 프로세스·Vulkan 띄우기 0.85초. 첫 실행만 셰이더 준비로 약 26초(드라이버 캐시).
  상주 서버(`--server`)로 창당 0.85초를 더 줄일 수 있지만, 이제 미리 듣기 녹음(곡 길이÷5.5)이 더 느려 붙이지 않았다.
- **그래픽카드면 large-v3-turbo(v2.0.0, 2026-12)**: CPU로는 4배 무거워 못 쓰던 turbo를 그래픽카드 판에서만 쓴다 —
  `ggml-large-v3-turbo-q5_0.bin`(574MB)은 동봉하지 않고 처음 그래픽카드로 돌 때 `userData/models`로 받는다(`ensureGpuModel` —
  외장 GPU가 있을 때만, `.part`로 받아 크기 확인 뒤 이름 바꿈, 실패하면 다음 창에서 다시). 받는 동안·CPU로 돌 때(양보 중 포함)는
  small. DTW 프리셋은 모델에 맞춰 `-dtw large.v3.turbo`. 실측(75곡 — 싱크 판정 '불확실' 30·'불일치' 23·맞던 한/일 22, 같은
  SyncEngine): 곡별 최고 연속 일치율이 small보다 0.1 넘게 낮아진 곡 0, 오른 곡 20. 평균 불확실 0.44→0.53(일치 판정 25→29),
  불일치 0.40→0.45, 맞던 일본어 0.70→0.76·한국어 0.77→0.84. 30초 창 small(CPU 8스레드) 6.9~8.7초 → turbo(그래픽카드,
  WSL 경유 실행 포함) 4.4~5.4초.
- **음성 인식 언어(`syncLang`, src/main/lyrics/sync.js)**: 예전엔 고른 가사 하나의 글자로 `-l`을 정했다. 일본어 곡에 설명란의
  한국어 번역 가사가 뽑히면 노래를 한국어로 받아 적어 번역 가사와 '그럭저럭' 맞아 버리고 맞는 후보로 바꿀 길도 막혔다(설명란
  번역 4곡 실측). 이제 고른 것이 설명란 텍스트이거나 후보끼리 언어가 갈리면 `auto`(whisper가 소리로 고름). 또
  **소리와 확실히 안 맞는(`mismatch`) 텍스트 가사에는 정렬 시각을 입히지 않고 대략 싱크로 둔다**(`timedFromResult`,
  activate.js) — 번역만 있는 곡에 엉터리 정밀 싱크가 붙던 것.
- **토큰 바이트 잇기(`joinTokenBytes`)**: whisper는 한자 한 글자를 바이트 단위 토큰 둘셋으로 내기도 한다("緒" = e7 b7 | 92).
  JSON을 UTF-8로 읽어 토큰마다 글자를 만들면 "一��に"가 되어 발음으로 못 바꾼다 — 그래픽카드 판에서 자주 생겨 생명성
  ±1초가 66→31%로 떨어졌다(CPU 판도 가끔). 결과 JSON을 latin1로 읽고 토큰 바이트를 이어 완성된 글자만 내보낸다
  (글자 시각 = 첫 바이트가 든 토큰).
- **더 가벼운 최신 모델은 노래에 못 쓴다**(실측, 2026-10-04): SenseVoice-Small(sherpa-onnx int8) — 145초 곡 3.4초(14배)지만
  반주 섞인 노래를 거의 못 알아들어 78줄 중 2줄(일본어·한국어 노래가 엉뚱한 한자로 나옴). Qwen3-ForcedAligner-0.6B
  (CrispASR `--align-only`, 가사를 그대로 줌) — 15초 조각에 맞는 줄을 주면 잘 맞지만 60초 이상이면 단어 90%가 0초로
  무너지고 메모리 2.8~4.7GB. whisper small이 노래에 강한 유일한 후보라, 속도는 같은 모델을 그래픽카드로 돌려 얻었다.
- 정렬: 들은 글자와 가사를 로마자 발음열로(일본어 kuromoji 읽기 → 로마자, 한국어 자모 → 로마자, 영어 그대로) 바꿔
  양끝 자유 정렬(편집 거리)로 맞추고, 줄마다 앞쪽 일치 글자에서 시작 시각을 잡는다(글자당 70ms로 거슬러). 맞춘 줄
  사이는 고르게, 마지막 맞춘 줄 뒤는 곡 끝까지 고르게(= 아직 안 들은 부분은 1차 대략 싱크). 보정 +250ms.
- **"그 곡의 가사인지" 판정**: 4글자 이상 연속으로 맞은 글자만 센 일치율 — 맞는 가사 72~85%(보컬로이드 27~38%),
  다른 곡 가사 0~6%(실측). 들은 글자 150자 이상에서 30%↑ match, 12%↓ mismatch.
- 일정(src/lib/lyrics-sync.js `SyncEngine`): 30초 창·28초 간격(whisper는 30초 단위로 계산하므로), 창이 80% 차면 인식, 6초간 새 소리가
  없으면 덜 찬 창도. 지금 곡 먼저, 곡이 바뀌어도 이전 곡의 남은 창은 뒤에서 마저(최대 3곡). 다 들으면 PCM은 버리고 들은
  글자만 남긴다. Windows 실측 30초 창 약 24초(2스레드) — 실시간을 따라가고, 밀리면 곡이 끝난 뒤 마저 한다.

### 결과 적용 (src/main/lyrics/activate.js `applySyncResult`)
- 텍스트 가사: 창이 끝날 때마다 들은 구간까지 정밀 싱크('auto-partial' → 다 들으면 'auto').
- 싱크 가사(DB): match면 줄 시각과 소리 시각의 차이를 본다 — 차이가 고르면(MAD ≤ 0.7초, |중앙값| ≥ 0.5초) 통째로 옮기고
  ('db-shifted', 실측: 千鳥 알송 +1.36초 — 뮤비 인트로·음원 버전 차이), 제각각이면(MAD > 1.5초) 소리 시각으로 바꾸고,
  아니면 'db-verified'. 수동 Alt+A/D 보정은 그 위에 그대로 더해진다.
- 후보 교체: 지금 가사가 mismatch(또는 unsure인데 다른 후보가 25%p 이상 높음)면 match인 후보로 바꾼다. 대안이 없으면
  utaten·Genius 후보까지 더해 다시 맞춘다. 그래도 확실히 안 맞으면(들은 글자 400자↑, 일치 5%↓) 가사를 숨긴다
  ("소리와 맞는 가사를 찾지 못함"). 사용자가 직접 고른 가사는 바꾸지 않는다.
- 사용자가 다른 가사를 고르면(검색 창) 이미 들은 글자로 즉시 다시 맞춘다 — 소리를 다시 듣지 않는다(실측 2.5초 만에 'auto').

### 가사 저장소 (src/lib/lyrics-store.js — userData/lyrics-store, main 쪽 연결은 src/main/lyrics/persist.js)
- **v1.44.0 — 본문이 아니라 연결 정보(v2)**: `<videoId>.json` = `ref`(출처·id·곡명·가수·싱크 종류 — 본문 없음) + `n`·`sig`(줄 수·줄 글자
  지문) + `times`(줄 시각 — 소리로 맞춘 싱크·옮긴 시각) + 들은 글자(`doneWindows`). 다음 재생 때는 검색 없이 그 출처에서 그 가사만
  받아(`fetchLyricsByRef` — 알송 GetLyricByID2, LRCLIB /api/get, NetEase song/lyric, Kugou(곡 hash, v2.0.0), Bugs·utaten·Genius·uta5 페이지, 설명란 — 다시 받을 수 있는 출처 `REFETCHABLE`) 지문이
  같으면 시각을 입힌다. 그동안 창은 **'가사 연결 중'**(검색 중 '가사를 찾는 중'과 구분 — `shownLyricsData`의 `{connecting}` 자리표시).
  받은 본문이 다르면(출처에서 고쳐짐) 연결 정보를 버리고 새로 찾고, 못 받으면(네트워크) 저장본은 두고 이번엔 검색. 직접 붙여넣은 가사만
  `inline`으로 본문을 둔다. 발음·번역은 저장하지 않는다(mt-cache-v3). 예전 v1 파일은 시작 8초 뒤 배경에서 v2로 줄인다(`migrate`).
  실측(사용자 저장본 복사 480곡): 연결 정보로 다시 받아 지문 일치 428/429(알송 336/336·NetEase 51/51·Bugs 19/19·Genius 7/7·utaten 2/2·
  LRCLIB 13/14 — 실패 1건은 일시 오류, 재시도 성공). 7.4MB → 6.0MB(나머지는 들은 글자).
- **용량 한도 1GB**: 넘으면 오래전에 저장한 곡부터 지운다(`enforceLimit`). 재생목록별 용량·지우기는 세부 정보(사이드바 우클릭).
- **v1.44.0 — "봤던 곡인데 가사를 다시 탐색"**: 다음 곡 미리 찾기로 찾은 가사는 자동 싱크 결과가 나와야 저장됐다 — 그 전에 넘기거나
  앱을 끄면 다음 실행에서 또 찾았다. 이제 찾는 즉시 저장(미리 찾기·곡을 넘긴 뒤 끝난 검색 모두).
- (v1.43 이전) `<videoId>.json` = 가사(보강 전, 싱크 시각) + sync 정보 + 들은 글자(창별) + 발음·웹 번역 줄. `index.json` = 로컬
  재생목록 listId → 곡 id 목록. 로컬 곡 판정: `playlist:fetchFirst/fetchMore`가 로컬 재생목록(playlists.json)의 곡을
  알려 준다 — 수집 중엔 더하기만, 끝까지 받았을 때만 목록 교체(도중에 앱을 꺼도 저장본이 지워지지 않게). 재생목록에서
  빠진 곡·지운 재생목록의 곡은 정리(gc). 계정 재생목록·검색·추천으로 튼 곡은 저장하지 않는다(사용자 재확인 2026-10-13).
- 불러오기: 곡 시작·다음 곡 미리 찾기 모두 저장본을 먼저 본다(검색·인식 없이 즉시). 저장: 가사가 정해질 때, 창마다
  20초 간격, 다 들었을 때. 가사 검색 창의 "이 곡 가사 삭제" = 저장본·캐시 삭제(이번 실행에서는 다시 안 찾음,
  다시 찾기로 찾을 수 있음). 다시 찾기 = 저장본·들은 글자까지 버리고 처음부터.
  **싱크 다시(v2.0.1, 영상 위 툴바 `lyrics-resync-btn` → `lyrics:resync` → `resyncCurrentLyrics`, activate.js)** = 가사는 지금
  것 그대로, 들은 소리·맞춘 시각만 버리고 처음부터 다시 듣는다: 엔진의 곡 상태(`syncEngine.drop`)·`syncMeta`·미리 듣기의
  '들음' 표시(`forgetAnalysis`, capture.js — 듣는 중이면 멈춤)를 지우고, 텍스트 가사는 같은 간격(대략)부터, 싱크 가사는 출처
  시각부터 `activateLyrics(reset, userSelected)` — 다시 맞추는 동안 다른 후보로 바꾸지 않는다. 버린 곡의 늦게 끝난 정렬
  결과는 엔진이 버린다(`alignNow`가 `videos.get(vid) !== v`면 무시 — 다시 찾기에도 있던 경쟁).
- 번역 캐시(mt-cache-v3)는 곡마다 파일이 쌓이므로 최근 400개만 남긴다.
- **v1.40.2 — "매번 가사를 탐색하는 것 같다"(사용자 지적)**: 사용자 저장본(253곡)을 읽어 원인 셋을 찾았다.
  ① **못 찾음은 저장하지 않았다**(메모리에만) — 앱을 켤 때마다 같은 곡을 느린 출처·웹 검색까지 다시 찾았다(j pop의
  FNfJ3uyW_E0·Wqswt2Sl9KM 등). 이제 진짜 못 찾음(요청 실패 제외)은 `{unavailable, notFound}`로 저장하고 7일 뒤 다시 찾는다
  (`NOT_FOUND_TTL_MS`; '다시 찾기'는 언제든 바로). 실측: 검색 6.1초 → 저장본 0.41초.
  ② **자동 싱크가 곡 끝 직전에서 영영 '미완'**(74곡 미완 중 23곡이 93~99%): 미리 듣기는 끝 1.5초 전에 받기를 멈추고 'ended'
  순간의 마지막 버퍼도 빠져 마지막 창의 소리가 늘 95%에 못 미쳤다 → 다시 틀 때마다 미리 듣기(5.5배속 전체)·인식을 다시 하고도
  또 미완. 이제 마지막 창은 끝 3초가 비어도 처리한다(`TAIL_SLACK_MS`).
  ③ **이어 하는 곡도 처음부터 받았다**: 미리 듣기 임베드를 저장본의 확정 지점 2초 앞부터(`start=`) 띄운다. 실측(CLAN QUEEN, 95.6%에서
  멈춘 저장본): 재생 2초 만에 137초 지점부터 받기 시작, 10초 만에 완료로 저장. 이때 '높은 배속 무음' 판정이 처음 버퍼링을 무음으로
  착각하지 않도록, 재생이 실제로 3초 이상 나아갔는데도 무음일 때만 배속을 내린다.
  (참고: 로컬 재생목록 8개 중 3개만 색인돼 있던 것은 저장소가 생긴 v1.34 이후 나머지를 틀지 않아서다 — 틀거나 열면 그때 색인된다.)

### 가사 종류 표시 (web/js/core/lyrics-view.js `lyricsKindRows`)
- v1.44.0: 플레이어 **왼쪽 위**, 커서가 그 구석(340×160px, `LYRICS_KIND_ZONE`) 안에서 움직일 때만 1.8초. 항목마다 이름표
  (가사·시간 맞춤·번역·저장)를 붙였다 — 예전 한 줄 요약은 뜻이 불분명하다는 지적.
- (예전) 플레이어 오른쪽 위(전체화면에선 ✕ 왼쪽), 마우스를 움직일 때만 1.8초(전체화면은 커서 폴링으로 움직임 감지).
  플로팅 창에는 띄우지 않는다. 예: "싱크 가사 (NetEase) · 웹 번역 / 원본 싱크 · 소리로 확인됨",
  "텍스트 가사 (utaten) · 웹 번역 / 자동 싱크 계산 중 45%", "싱크 가사 (알송) · 번역 포함 / 원본 싱크 · 소리로 +1.4초 보정 · 저장됨".
- 설정 `autoSync`(기본 켬, 설정 페이지·플로팅 설정 팝업) — 끄면 대략 싱크만. `foreignMode` 기본값을 pron+web으로
  바꿨다(예전 기본값 'pron'을 그대로 가진 설정만 1회 이전, `foreignModeV: 2`).

### 자동 싱크 가속 + 중간 단계 예측 (v1.35.0 — 사용자 피드백: "싱크 완성도는 사람이 만든 것보다 좋지만 곡이 끝나도록 연산이 안 끝난다")
- **인코더 낭비 제거**: whisper는 마지막 조각이 창 끝보다 일찍 끝나면 남은 몇 초를 위해 인코더를 30초 분량으로 한 번 더
  돌린다(실측: 고정 30초 창마다 인코더 2회, 창당 17초/2스레드). **굴러가는 창**: 확정 지점부터 30초를 넘기고 `-d 28000`으로
  앞 28초만 처리, 창 끝 1.5초 안의 토큰은 다음 창에서 다시(토큰 단위 확정), 다음 창은 마지막 확정 토큰부터 → 창당 인코더 1회.
- **탐욕 디코딩**(`-bs 1 -bo 1`, 정확도 차이 없음) + 코어 12개 이상이면 4스레드(IDLE 우선순위). 실측(경합 없음) 창당 4.4~5.1초
  ≈ 실시간의 0.2배, 예전의 약 3.5배.
- **첫 창 10초**: 소리 10초가 모이면 바로 — 단 whisper는 짧은 소리를 무음으로 30초까지 채우면 노래를 못 알아듣고 "♪~"만
  내므로(실측) 10초를 반복해 30초로 이어 붙이고 `-d 10000`. 12·15초 반복은 불안정(로마자 출력·♪~)해 10초만.
  짧은 창(14초)을 계속 쓰는 방식은 정확도가 떨어져(千鳥 ±1초 93→53%) 버렸다.
- **중간 단계(아직 안 들은 줄의 예측, lyrics-align `fillTimes`)**: 곡 끝까지 같은 간격 대신 들은 구간에서 잰 노래 빠르기
  (이웃 맞춘 줄 사이 ms/발음 글자 중앙값, 간주 낀 쌍 제외)로 이어 간다. 들은 구간 끝까지 가사가 없었으면(간주) 그 뒤에서,
  맨 앞 줄은 빠르기로 거슬러, 맞춘 줄이 없고 20초 이상 들었으면 목소리 시작을 그 뒤로(사용자 제안: 대략 싱크를 곡 전체가
  아니라 목소리 시작~끝 구간으로). 실측(CLAN QUEEN): 다음 20초 줄 예측 오차 평균 0.4~2.8초, 최종 ±1초 99%.
- 한계: 소리는 재생되는 순간에만 흐르므로, 첫 재생에서 어떤 줄의 정밀 시각은 그 줄을 부른 뒤 몇 초 안에 정해진다
  (그 전엔 예측). 다음 재생부터(로컬 곡은 저장) 처음부터 정밀.

### 2단계 가사 검색 (v1.35.0 — 사용자: "웹 텍스트 가사는 개떡같이 검색해도 나온다 / 곡 정보를 먼저 찾고 그걸로 가사를")
- **1단계 곡 정보 확인**(lyrics-sources `identifySong`): iTunes 검색(무료·키 없음, 일본·한국·미국 스토어, 곡마다 2회·실행 중
  캐시 — 분당 약 20회 제한). 'Tokyo Manaka - Pop & Cute' → ポッペンキュート / 東京真中(길이 152.75초 = 영상 152초),
  'Yomitan Akane GUNUNU' → ぐぬぬ / 読谷あかね. 채택: 제목 일치(가나 로마자 비교 — ぐぬぬ ↔ GUNUNU, 포함은 60% 이상)
  + (가수 또는 길이 일치), 제목이 안 맞는 결과는 제목이 맞는 결과와 길이가 같을 때만(같은 음원의 현지 표기),
  제목만 맞는 1순위는 다른 근거가 없을 때만. 실측으로 막은 오답: 人生パッパラパー → 같은 가수의 'Dopamine Loop'(가수+길이만),
  'Cute / Koresawa'(우연한 포함), 'Gununu / Kōya Ogata'(같은 제목 다른 가수). 확인된 이름은 모든 출처 검색어 둘째 자리에.
- **2단계 웹 검색**(`fetchWebLyricsCandidates`): 야후 재팬 검색 "곡명 가수 歌詞" → utaten·Genius·uta5 페이지 본문.
  구글·빙 직접 검색은 봇 판정으로 엉뚱한 결과(빙: 목걸이 줄 쇼핑), atwiki·vocaloidlyrics(miraheze)는 봇 확인 403,
  petitlyrics는 스크립트 로딩. 느린 출처(utaten·Genius·웹)는 **필요할 때만**(싱크 가사가 없거나 소리 검증이 거부했을 때) —
  곡마다 미리 돌리면 곡을 빨리 넘길 때 요청 제한에 걸린다(실측: 야후 429, NetEase 빈 응답).
- **느슨한 검색이 안전한 이유**: 자동 싱크의 소리 판정이 다른 곡 가사를 확실히 가른다(연속 일치 0~6% vs 맞는 가사 30~85%).
- 그 밖: 가수 칸 40자 규칙은 괄호·피처링을 뗀 이름으로, 괄호 병기 제목('ポッペンキュート (Pop & Cute)')은 가수까지 맞는
  비교에서만, 'Crazy (feat. X) by 가수' 분리, NetEase `[mm:ss:xx]` 시각, 커버 영상('Cover. 이름'·'（cover）'·歌ってみた)은
  원곡 가수 가사도 받음(제목 정확 일치), 설명란 충돌 판정은 같은 언어끼리만(한국어 번역 블록이 원어 싱크를 밀어내던 FOMO).
- 측정(사용자 재생목록 0~180번, v2 경로): 172/180 찾음(95.6%), 중간값 1.3초·90% 4.7초. 예전에 못 찾은 10곡 중 9곡을 찾음
  (Pop & Cute는 NetEase 싱크), 텍스트뿐이던 3곡은 싱크 가사로.

### 가사 정확도·싱크 개선 (v2.0.0, 2026-12-01 — 실측 258곡)
- **측정 방법**: `test/lyrics-eval/eval-store.js` — 사용자 PC 가사 저장소에 남은 **들은 글자**(자동 싱크가 기록한 음성 인식 결과)로
  채점한다(소리를 다시 듣지 않고 "그 곡의 가사인지"·줄 시각 오차를 잼). `eval-align.js`(정렬만), `http-cache.js`(출처 응답 캐시 —
  같은 입력을 반복해도 요청이 안 나가 요청 제한에 안 걸림), `yt-card.js`(유튜브 음악 카드). 결과: **OK 74% → 77%, WRONG 28 → 23,
  0.5초 이내 줄 64 → 145**.
- **새 싱크 출처 Kugou(酷狗)**: 중국 음원 서비스지만 일본·한국 곡(보컬로이드·애니·K-pop)의 사람이 맞춘 싱크 가사가 많고 곡 길이를
  준다(키·로그인 없는 데스크톱 클라이언트 엔드포인트). 가수+곡명 키워드로 곡을 찾아 채택 기준을 통과한 상위 2곡만 가사를 받는다
  (`fetchKugouCandidates`, 곡 hash → 가사 후보 → base64 LRC). 가사 맨 앞에 전주 구간에 박아 둔 "곡명 - 가수"·"词：…"·"曲：…"
  머리줄은 떼어 낸다. 저장소 연결 정보로 다시 받을 수 있다(`REFETCHABLE`에 `kugou`). QQ Music(같은 TME 계열, 가사 목록이 대부분
  겹침)은 검색 10번 남짓이면 빈 결과(code 2001)로 막혀 뺐다.
- **출처별 싱크 앞당김 보정 `SOURCE_LEAD_MS`** = 알송 600 · NetEase 450 · LRCLIB 400 · Kugou 350ms(`leadFix` → 후보에 `leadFixMs`,
  줄 시각에 더함; 싱크 없는 가사·설명란 타임라인 제외). 사람이 맞춘 싱크 가사는 노래 시작보다 일찍 찍혀 있다(가라오케 관례) —
  들은 글자로 잰 줄 시작 시각(앱 자동 싱크와 같은 계산: 정렬 + SYNC_CAL 250ms) 대비 등록본 차이의 중앙값: 알송 +690ms(97곡,
  p25 450 / p75 1090), NetEase +520(14곡), LRCLIB +460(13곡), Kugou +390(13곡). 공식 음원(…- Topic) 영상에서도 +370~590ms라
  영상 전주 길이 탓이 아니다. 중앙값보다 조금 작게 잡았다 — 늦게 뜨는 것이 일찍 뜨는 것보다 거슬린다. 자동 싱크(소리)가 돌면 그
  결과가 이 값을 덮어쓴다(main은 남은 차이만 보고 옮긴다). Bugs는 표본이 없어 그대로.
- **더 엄격한 채택**: ① 가수 칸이 빈 유튜브 음악 카드는 곡 카드가 아니다(인물·게임 카드 — "도쿄 마나카"가 곡명으로 쓰여 다른 곡
  가사가 '제목 일치'로 채택됐다) → 무시. ② 가수 부분 일치는 짧은 쪽이 두 글자 이상이고 긴 쪽의 1/4 이상일 때만("k"·"d" 같은
  쓰레기 가수 칸이 "みきとp mikitop"에 들어 있다고 일치로 받던 문제). ③ 반주·오프보컬·노래방 등록본(`INSTRUMENTAL_RE` —
  instrumental·inst.·off vocal·karaoke·カラオケ·伴奏·纯音乐·반주)은 우리 제목에 그 표기가 없으면 거부. ④ iTunes 곡 확인 판정 강화.
  ⑤ 제목 정제: 구분자 뒤 따옴표가 문장 속 인용이면 곡명으로 잡지 않는다("… / Isn’t it “A”" → 곡명 "A" 오인).

## 자원 사용 줄이기 — 게임 프레임 저하 (v1.39.0~v1.40.1, 2026-10-05)

사용자 보고: "앱이 자원을 꽤 먹어서 게임 같은 다른 프로세스에서 프레임 드랍이 난다"(DJMAX RESPECT V 실행 중, 플로팅 창을
`coverMode: video`로 게임 위에 띄운 상태). 고친 것은 전부 **보이는 결과는 같고 일만 줄인** 것이다.

### 실측 (고치기 전)
- 사용자 PC(Windows, v1.38.0, 게임 실행 중) 4분 표본 — 평소: GPU 프로세스 40~50%, 렌더러 하나가 늘 33%(플로팅 창),
  나머지 렌더러 5~25% → 합계 약 한 코어 116%. 새 곡이 시작되면(미리 듣기 + 음성 인식): GPU 프로세스 60~89%, 렌더러 40~70%,
  crispasr.exe 순간 15~90%.
- 격리 재현(WSL, Xvfb 화면 밖 — 사용자 화면·게임에 창을 띄우지 않음, 소프트웨어 합성 60Hz, 같은 플로팅 창 설정):
  재생 + 플로팅 창(영상) 합계 64.3%(플로팅 창 21.7, 유튜브 프레임 22.2, GPU 14.7). 측정 도구는 /root/perftest
  (`launch.sh`·`scenario.js`·`timeline.js` — `app.getAppMetrics()`의 percentCPUUsage는 코어 수로 나눈 값이라 ×코어 수).

### 원인과 수정
1. **플로팅 창이 매 프레임 전체를 다시 그렸다**(rAF 루프 — 고주사율 노트북 화면이면 초당 144~165번). 게임 위 투명 창이
   쉬지 않고 합성됐다. → `render()`는 화면이 실제로 바뀌는 때만: 다음 가사 줄 시작 순간(`scheduleRender`가 정확히 그 시각에
   타이머), 경과 시간 글자가 바뀌는 1초마다, 재생 상태가 올 때(250ms). 같은 값은 다시 쓰지 않는다(`setText`/`setHidden`),
   재생바는 1초 단위(창 폭에서 1초 ≈ 1px). 창 크기 변경·미러 준비/막힘처럼 루프가 대신 잡아 주던 변화는 직접 `render()`.
   **rAF 루프를 되살리지 말 것.** 실측: 플로팅 창 21.7% → 3.8%, 줄 전환 75회 확인 중 어긋남 0.
2. **main이 250ms마다 가사 전체·설정 전체를 플로팅 창에 다시 보냈다**(`sendLyricsToWindow`) → 창이 초당 4번 설정을 통째로
   다시 적용(문서 전체 스타일 재계산·DOM 이동)하고 가사 줄 DOM을 새로 만들었다. → 상태만 매번, 가사·설정은 객체가 바뀔 때만
   (가사·설정은 늘 새 객체로 교체되고 제자리 수정이 없어 참조 비교로 충분). 창은 곡(id·제목·아티스트)이 바뀐 상태를 받으면
   가사를 비우므로 그때는 가사를 다시 보낸다(`trackKey`). 창이 새로 로드되면(`did-finish-load`) 보낸 기록을 지운다.
3. **작은·안 보이는 임베드의 화질**: 유튜브 자동 화질은 약 200px짜리 미러에도 480p, 미리 듣기(화면에 안 보임, 5.5배속)에도
   480p를 골랐다. → `qualityCapSnippet`으로 미러 240p(`small`), 미리 듣기 144p(`tiny`). 소리는 그대로(둘 다 opus 251 — 실측).
   **함정**: `movie_player.setPlaybackQualityRange()`는 고른 화질을 localStorage `yt-player-quality`(유튜브 프레임 공통, 1년)에
   저장해 **메인 창 영상까지 240p로 떨어뜨린다**(실측). 그 프레임 안에서만 `Storage.prototype.setItem`의 그 키를 막는다.
   곡이 바뀌면 화질이 자동으로 돌아가므로 `loadedmetadata`(캡처 단계)에서 다시 건다.
   **메인 창 영상이 안 보이는 동안(v1.48.0 영상 최소화, v2.0.0 `body.video-hidden`)**: 폭 0인 임베드에도 유튜브는 480p(`large`)를 받았다 — 실측(곡별 실제 받은 양 ÷ 받은 재생
   시간): 396·611·770kbps. 렌더러 `applyLayout()`(core/layout.js)이 영상이 접혀 있을 때(v2.0.0: `!videoVisible()` — '지금 재생'도
   전체화면도 아님; v1.48.0: `layout.centerMin && !immersive`) `embed:quality` IPC로 'tiny'를
   보내고 main(`src/main/embed.js` `mainEmbedQuality`, `capMainEmbed`)이 메인 창 임베드에 같은 스니펫을 건다(새 iframe·곡마다 다시) →
   157·204·209kbps(시간당 약 70~95MB, 이전 180~350MB). 다시 보이면 `null` → 스니펫이 `setPlaybackQualityRange('auto','auto')`로
   풀어 유튜브 자동 화질(656px 플레이어 → medium)로 돌아온다. 소리만 받기는 임베드 플레이어로는 불가(화질 하한 144p, SABR가
   영상·소리를 함께 받음) — 소리 스트림을 직접 받는 건 "미디어를 내려받지 않는다" 원칙에 어긋나 하지 않는다. 직접 재생(워치페이지)
   곡과 가사 창 미러는 따로: 미러는 `coverMode:'none'`이면 임베드 자체를 없앤다(데이터 0), 워치페이지는 상한을 걸지 않는다
   (페이지 쪽 조작은 광고 차단 감지 위험).
4. **미리 듣기 iframe을 화면 밖으로**: 예전엔 화면 안(왼쪽 위, 투명도 0.01)이라 5.5배속 영상 프레임마다 창이 다시 합성됐다.
   → `left:-10000px`. 실측: 화면 밖에서도 실효 배속 5.51, 멈춤 0, 프레임 안 타이머 정상, 자동 싱크 결과 정상.
   (v1.43.1부터는 메인 창이 아니라 창 단위로 음소거한 전용 숨은 창에서 돈다 — 위 "소리 경로 전수 점검".)
5. **플로팅 창을 숨기면(Alt+3) 미러를 멈춘다**: 백그라운드 절전을 꺼 둬(`backgroundThrottling:false`) 숨은 창의 미러도 계속
   디코딩·합성됐다. → 창 `show`/`hide` 이벤트 → `lyrics:visible` → 숨은 동안 `stopVideo`, 다시 보이면 지금 위치에서.
6. 메인 창 하단 재생바·가사 보기(250ms·100ms 타이머)도 같은 값은 다시 쓰지 않는다.

### 결과 (격리 재현, 한 코어 기준 %)
| 상황 | 전 | 후 |
|---|---|---|
| 재생 + 플로팅 창(영상) | 64.3 (메모리 1392MB) | 40.8 (1072MB) |
| 플로팅 창 숨김 | — | 26.3 |
| 새 곡 미리 듣기 구간(음성 인식 제외) | 139~172 | 65~83 |

### 가사 탐색·자동 싱크 비용과 "다른 프로그램을 쓰는 동안 양보" (v1.40.0~v1.40.1)
사용자: "가사 탐색이나 싱크 계산이 프레임 드랍을 일으키는 경우도 감안해 최적화할 것". 곡마다 생기는 일을 하나씩 쟀다.
- **가사 검색**: 곡당 CPU 80~440ms(네트워크 대기가 대부분 — 실측 4곡, `findLyricsCandidates` + 느린 출처 70~220ms). 손댈 필요 없음.
- **정렬**(lyrics-align, 워커·IDLE): 후보 하나·창 하나 50~70ms(가사 1251자 × 들은 글자 1247자 DP). 곡당 약 1.5초 CPU — 손댈 필요 없음.
  kuromoji 사전 읽기는 워커가 뜰 때 한 번 0.8초.
- **음성 인식**이 전부다(사용자 PC, DJMAX 실행 중 실측, 30초 창 하나): 그래픽카드 판 약 1.5초 — 그동안 VRAM 1245 → 2062MB(+817MB를
  올렸다 내림), GPU 사용률 50 → 67~73%, 전력 35 → 49W. CPU 판 2스레드(IDLE) 12.5초·CPU 23초. 곡당 창 8~9개.
  게임 쪽에서 보면 그래픽카드 판은 **곡마다 1초짜리 GPU 치솟음 8~9번**(= 프레임 끊김), CPU 판은 낮은 우선순위로 길게 나눠 먹는다.
- **다른 프로그램을 쓰는 동안 양보**(v1.40.1, `othersInFront`): 우리 창이 하나도 포커스를 갖고 있지 않으면(= 게임 등 다른
  프로그램이 앞에 있음) 음성 인식은 그래픽카드 대신 CPU 2스레드(IDLE), 미리 듣기는 약 3배속(sr/16000 — `__ympAnalysisSetSlow`로
  도중에도 바뀐다). 2스레드 인식은 28초 소리를 12.5초에 처리해 여전히 재생보다 빠르고, 그보다 빨리 받아도 쓰지 못하므로 미리
  듣기를 늦춰도 싱크가 늦어지지 않는다. 앱으로 돌아오면 다음 창부터 그래픽카드.
  **화면 모드(전체 화면 여부)로 판정하지 말 것**: v1.40.0은 Windows의 '전체 화면 앱 실행 중' 판정(SHQueryUserNotificationState,
  koffi FFI)을 썼는데, 플로팅 가사를 게임 위에 띄우려면 게임이 **전체 화면 창 모드**여야 하고(독점 전체 화면 위에는 다른 창이
  못 뜬다) 사용자는 늘 그 모드로 한다 — 화면 모드 판정은 그 모드를 놓칠 수 있고, 기준 자체가 이 앱의 쓰임과 어긋난다(사용자 지적).
  앞 창이 우리 것인지만 보면 모드와 무관하고 FFI도 필요 없다(`BrowserWindow.getFocusedWindow()`). 플로팅 창은 클릭 통과·
  `showInactive`라 포커스를 가져가지 않는다. 대가: 앱을 뒤에 두고 다른 일을 할 때도 계산이 느려진다.
  실측(격리 실행): 포커스 → 5.51배, 해제 → 2.76배, 다시 포커스 → 5.51배, 해제 뒤 새 인식 창은 `-t 2`. 배속을 섞어 받은 곡의 싱크
  결과는 저장본과 같음(+840ms vs +860ms, 일치).

### 손대지 않은 것 (다음 후보)
- **음성 인식(그래픽카드 판)**: 30초 창마다 crispasr.exe를 새로 띄워 Vulkan 장치를 만들고 모델(264MB)을 VRAM에 올렸다 내린다
  (창당 계산 1.0초 + 띄우기 0.85초). 게임과 같은 GPU라 새 곡마다 몇 초씩 겹친다. CrispASR `--server`(모델 상주, POST
  /inference)로 바꾸면 띄우기·VRAM 할당 반복이 없어지지만 요청 형식(DTW 토큰 시각·-d·프롬프트)을 Windows에서 확인해야 한다.
  다른 프로그램을 쓰는 동안은 위 양보로 이미 CPU 판을 쓴다 — 서버화는 앱을 보고 있을 때의 효율 문제다.
- 메인 창이 게임 뒤에 가려져 있어도 영상은 계속 합성된다(`CalculateNativeWinOcclusion`을 꺼 둠 — 위 "백그라운드 스로틀링 차단").
  되살리면 재생이 멈추던 경로라 Windows 실측 없이 바꾸지 않았다.

## 재생이 Web Audio에 묶이던 문제 — EQ 제거·소리 받기를 captureStream으로 (v1.46.0, 2026-10-13)

- **증상(사용자 신고)**: 가끔 갑자기 소리가 전혀 안 나고, 정지/재생도 먹히지 않는다(앱 재시작 전까지).
- **원인(실측)**: EQ와 자동 싱크의 소리 받기가 `createMediaElementSource`로 영상 요소를 AudioContext에 통과시켰다. 이렇게
  연결된 요소는 **재생 시계가 컨텍스트에 묶인다** — 컨텍스트가 멈추면(suspend) 곡이 `paused=false`인 채 진행이 멈추고 소리가
  없으며, 컨텍스트가 죽으면(close — 오디오 장치 변경·오류 등 바깥 요인) 정지→재생으로도 풀리지 않는다. 한 번 연결한 요소는
  떼어 낼 수 없고 유튜브는 곡이 바뀌어도 같은 `<video>`를 쓰므로, 자동 싱크가 한 번이라도 소리를 받은 뒤로는 그 세션의 모든
  곡이 이 위험을 안았다(사용자 설정: EQ 켜짐·0dB, 자동 싱크 켜짐). Windows 이벤트 로그엔 앱 충돌·그래픽 드라이버 리셋 없음.
  정지 직후 재생 사이 suspend/resume 경합도 의심했으나 재현되지 않았다(재생 이벤트가 suspend 완료 뒤에 와서 resume된다).
- **수정**: EQ를 없앴다(UI·settings `eq`·가드 그래프). 소리 받기는 `el.captureStream()` 복사본 → `createMediaStreamSource` →
  ScriptProcessor(출력 0) — 재생 경로는 손대지 않는다. 실측(리눅스·Windows 숨은 음소거 창): 컨텍스트를 suspend/close해도 재생
  진행, close 뒤 다시 켜면 새 컨텍스트로 받기 재개, 볼륨 상한 그대로(네이티브 0.05 = cap), destination에 이어지는 노드는
  ScriptProcessor뿐, `MediaElementAudioSourceNode` 0개. 실제 유튜브 임베드에서도 받은 소리 최대치 26812·32023, 곡 id·시각 정상.
- **복사본은 볼륨·음소거와 무관한 원래 크기**다 — 스피커 쪽에 이으면 100으로 튀는 새 경로가 되므로 탭(출력 0) 외엔 잇지 않는다.
- **곡 전환 함정**: 같은 요소에 새 src를 열면 스트림에 새 오디오 트랙이 **더해지고 옛 트랙도 'live'로 남는다**(소리 없음) —
  첫 트랙을 쓰면 다음 곡부터 무음을 받는다. `addtrack`/`removetrack`마다 마지막 live 트랙으로 다시 잇는다.
- **시각 보정 `CAPTURE_LAG = 0.06`**: 복사본이 예전 경로보다 약 60ms 늦게 온다(클릭 신호로 청크 시각 오차 측정 — Windows 예전 +27ms
  / 새 경로 −36ms, 리눅스 ≈0 / −44~−93ms). 청크 시각에 더해 자동 싱크 결과를 예전과 같게 맞췄다(보정 후 Windows +24~+44ms).
- 미리 듣기 창(src/inject/analysis-capture.js)은 여전히 `createMediaElementSource`를 쓰지만 숨은 음소거 창이라 사용자 소리와 무관하다.

## 진행 시간은 흐르는데 소리만 안 나던 문제 — 오디오 출력 자동 복구 (v1.46.1, 2026-10-16)

- **증상(사용자 신고, v1.46.0)**: 시간당 5회 이상, 주로 곡 전환 때·가끔 곡 중간에 소리가 끊긴다. **진행 시간은 계속 흐르고**,
  다음/이전 곡을 (여러 번) 누르거나 한참(10~20초보다 훨씬) 기다리면 풀린다. 게임 없이 앱만 켜 둔 상태, 영상 최소화 상시 사용.
- **리눅스 계측으로는 재현 안 됨**(사용자 설정 그대로 46곡, `/root/uitest/audiomon.js`·`audiosum.py`) — 보인 무음은 직접 재생 곡의
  시작 대기 10~13초(데이터 없음, 진행 시간도 멈춤)와 뮤직비디오 끝의 무음 연출뿐이었다. Windows 쪽 원인이다.
- **원인(크로미움 소스 + 재현)**: 크로미움은 장치 출력 스트림을 열 때 실패하면 **아무 표시 없이 가짜 출력(FAKE)으로 바꾸고 영상은
  그대로 진행시킨다**(DLOG뿐 — 흔적 없음). 두 갈래:
  1. 열기 실패 → `AudioOutputResampler`가 같은 형식의 스트림 전체를 가짜로 **고정**한다. 이 고정은 그 형식의 스트림이 하나도 없는
     상태가 **5초**(`kStreamCloseDelaySeconds`) 이어져야 풀린다 — 곡이 이어 재생되면 스트림이 끊기지 않아 다음 곡도 무음이다
     (재현: 장치 복귀 뒤 다음 곡을 눌러도 30초간 실제 장치 열기 시도 0회). 직접 재생 곡의 10초대 로딩 대기처럼 5초 넘는 공백이
     생겨야 풀린다 = "한참 기다리면 풀림".
  2. 장치 정보 조회가 실패하면(Windows `GetPreferredOutputStreamParameters` → 무효 파라미터) 렌더러가 **처음부터 가짜 형식**으로
     스트림을 만든다(`AuthorizationCompleted … format: FAKE`). 형식이 스트림 수명 동안 고정이라 미디어를 다시 열어야(다음 곡) 풀린다.
  `webContents.isCurrentlyAudible()`은 가짜 출력이어도 true다(전원 측정이 장치 앞단) — 앱이 이 상태를 알 방법은 아래 기록뿐이다.
- **감지원**: main(`src/main/audio/recovery.js` `enableChromiumAudioLog`, 시작점 `src/main/index.js`에서 ready 전에 호출)이 `enable-logging=file`, `log-file=userData/chromium-audio.log`, `log-level=1`, `vmodule=media_stream_manager=1`을
  appendSwitch로 켠다 — 릴리스에서도 오디오 스트림 수명 기록(`AOC::`·`AMB::`·`WAOS::`)이 파일에 남는다(Windows 숨은 시험 앱으로
  확인: `AMB::MakeAudioOutputStream({…format: PCM_LOW_LATENCY…48000/480`, WASAPI 열기 과정). 대체 흔적은
  `AMB::MakeAudioOutputStream(… format: FAKE` — 장치 실패 뒤 대체 경로에서만 기록된다(게이트·미리 듣기 창의 음소거 스트림은
  `DoNothing` 로그 콜백이라 안 남는다 — 장치가 멀쩡하면 7곡·게이트 토글 33회 동안 0회). 크로미움은 이어 쓰므로 시작 시 10MB 넘으면
  `.old`로, 실행 중 20MB 넘으면 비운다(Windows에서 열린 채 비우기 확인).
- **복구(main `src/main/audio/recovery.js` `checkAudioLog` 2초마다 → `resetAudioOutputIfNeeded`)**: 흔적을 보면 메인 창을 `setAudioMuted` 6초, 렌더러는 같은 시간
  직접 재생 웹뷰를 막는다(`audio:reset` — 그동안 오디오 게이트가 열려도 미룬다). 음소거는 스트림을 기록 없는 별도 가짜 경로로 옮기므로
  고정된 스트림이 모두 닫히고, 5초 뒤 고정이 풀린 상태에서 음소거를 풀면 실제 장치로 다시 연다(갈래 1 — 재현·Windows 실측). 이어
  렌더러가 **지금 곡을 같은 위치에서 다시 연다**(`reopenCurrentTrack`, web/js/core/queue.js: 임베드 `loadVideoById({videoId, startSeconds})`, 정지 중이면
  `cue`; 직접 재생은 페이지 안 `movie_player.loadVideoById(id, t)` — 워치페이지를 새로 열면 시작 대기가 다시 생긴다) → 장치 형식을
  새로 받는다(갈래 2). 다시 연 뒤 4초 안에 또 흔적이 보이면 실패로 보고 20초 → 40초 → … 최대 5분 간격으로 **새 흔적이 없어도**
  다시 시도한다(고정된 스트림은 새 물리 스트림을 안 만들어 흔적이 다시 안 남을 수 있다). 결과는 `audio-diag.log`에
  `audio-reset`/`audio-reset-result {ok, fails}`/`reopen`.
- **검증**: 장치 소실·복귀 흉내는 `LD_PRELOAD` 심(`/root/uitest/alsashim/shim.c` — 표시 파일이 있으면 `snd_pcm_open` 실패, 없으면
  ALSA `null`)으로. 소실 중 재설정 → 실패 기록·간격 늘림, 복귀 뒤 다음 재설정에서 `PCM_LOW_LATENCY` 성공·`ok:true`. 주의: `null`
  장치는 시간 맞춤이 없어 재생 시계가 약 20배속으로 달린다 — 위치·곡 끝 판정은 이 환경에서 보면 안 된다. 다시 열기의 위치 유지는
  실시간 가짜 출력 환경(`launch.sh`, 장치 없음)에서 확인: 임베드 3회·직접 재생 3회 모두 같은 위치에서 이어짐, 임베드 오류·곡 건너뜀 0.
- **함께 고친 것 — 영상 최소화 중 광고 건너뛰기 불가**(v2.0.0에서는 영상이 안 보이는 `body.video-hidden` 동안 같은 처리): `#content` 폭 0이면 직접 재생 웹뷰의 화면 폭도 0이라 유튜브가 건너뛰기 버튼을
  크기 0으로 그려 `__skipRect`가 안 생겼다 → 네트워크 제거를 빠져나온 광고가 끝까지 무음으로 돌았다(진행 시간은 광고 시간으로 흐름).
  최소화 중엔 웹뷰만 `position: fixed` 640×360·투명·`z-index: -1`로 그려 둔다 → 실제 광고에서 5초 뒤 건너뛰기 클릭 확인. 광고로 소리를
  막는 동안 하단 배지는 '직접 재생 · 광고 중(소리 꺼 둠)'.
- **진단 기록 `audio-diag.log`**: 곡 시작(`track` id·모드), 직접 재생 전환, 게이트 열림/닫힘, 광고 시작/끝, 건너뛰기 클릭, 곡 끝,
  정지/재생, 차단 안내, 복구 — 시각은 chromium-audio.log와 같은 로컬 시각(`MMDD/HHMMSS.mmm`). 다음에 또 신고가 오면 신고 시각의 두
  기록을 맞춰 본다.

## 가사 자동 검색: "수동으로는 바로 나오는데 자동으로는 못 찾는" 곡 (2026-12-24)

사용자 저장소의 '못 찾음' 108곡과 아직 틀지 않은 재생목록 곡 400곡을 앱과 같은 입력으로 돌려 찾은 원인과 고친 것:

- **번역 제목만으로 검색**: 재생목록은 유튜브가 번역한 제목을 준다("キリフィッシュガール" → "킬리피쉬 걸"). 미리 찾기에는 원제가
  없었고, 못 찾으면 7일 저장됐다. 이제 모든 검색이 영상 id로 oEmbed 원제를 받아 함께 넣는다(manager.js `originalTitles`).
  `mergeQueries`는 두 묶음의 검색어를 **번갈아** 놓는다 — 출처마다 앞 2~4개만 검색해서 뒤에 붙인 원제가 잘렸다.
- **영어 곡을 일본 곡으로 착각**: 일본 iTunes가 영미 가수를 가타카나로 준다(Clipse → クリプス). 이것으로 `expectJapanese`가 켜져
  가나 없는 영어 가사를 모두 버렸다. 확인된 **곡명**에 가나가 있을 때만 켠다.
- **제목 해석**: 타이업 작품명(`quotedParts` — 「勇者」…『葬送のフリーレン』オープニングテーマ), 보컬로이드 이름이 가수·곡명 자리에 섞인 꼴
  (`VOCALIST`, `dropVocalist`), `곡 , 영문 표기`, 공백 없는 하이픈, 한 글자로 줄어든 채널명("U/M/A/A Inc." → "U").
- **비교**: NFKC 정규화(NetEase의 탁점 분리 글자는 같은 제목이 0점이었다), 여러 가수는 이름마다 비교(권기백 ↔ Kwon Ki Baek).
- **틀린 채택 줄이기**: 제목만 같은 후보는 음원 길이를 주는 출처에서 ±2.5초, 알송의 영문 제목은 양쪽 영문 가수가 다르면 거부,
  네 줄 미만 싱크 가사 거부, 설명란의 수록곡·공연 일정·제작진 목록 거부(`notLyricsBlock` — 빠진 덩어리를 전부 눈으로 확인).
- **'없음'과 '모름'**: Bugs 검색의 429·5xx·시간 초과는 못 찾음으로 저장하지 않는다. 한 출처의 예외가 다른 출처 결과를 버리지 않는다.
  못 찾음에는 `LYRIC_SEARCH_VERSION`을 함께 적고, 판이 다르면 7일을 기다리지 않고 다시 찾는다 — **검색을 고치면 이 값을 올린다.**

실측: 들은 글자로 채점한 523곡 — 맞음 416→429, 못 찾음 23→12, 다른 가사 35→27. 안 튼 곡 등 425곡 — 찾음 373→388
(남은 37곡은 대부분 연주곡·예고편이거나 출처에 등록되지 않은 곡). Genius 검색 API는 2026-12-24 현재 모든 요청에 403(봇 차단)이라 사실상 쉬고 있다.
제목 해석 시험: `test/lyrics-queries.test.js`.
