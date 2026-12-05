// 메인 프로세스 전역 참조 — 여러 모듈이 같이 보는 창·포트를 한곳에 둔다(서로 require하지 않고 공유하려고).
// 값은 각 주인 모듈만 쓴다: port = index.js(서버 시작 후), mainWindow = window.js, lyricsWindow·lyricsSettingsWindow =
// lyrics/window.js, analysisWindow = lyrics/capture.js, webviewWC = fallback.js. 나머지는 읽기만 한다.
module.exports = {
  port: null, // 로컬 정적 서버 포트 (http://localhost:<port> — 서버는 127.0.0.1에서 듣는다)
  mainWindow: null,
  lyricsWindow: null, // 플로팅 가사 창
  lyricsSettingsWindow: null, // 플로팅 창의 톱니로 여는 별도 설정 팝업 (플로팅 창과 같은 분위기)
  analysisWindow: null, // 미리 듣기 전용 숨은 창 (음소거)
  webviewWC: null, // 폴백 웹뷰의 webContents (창에 하나뿐)
};
