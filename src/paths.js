// 앱 루트 기준 경로 — 소스가 src/ 아래로 옮겨져도 동봉 자원(models·asr·아이콘)과 화면 파일(web/)을 한곳에서 찾는다.
const path = require('path');

const ROOT = path.join(__dirname, '..');

module.exports = {
  ROOT,
  WEB_DIR: path.join(ROOT, 'web'),
  MODELS_DIR: path.join(ROOT, 'models'),
  ASR_DIR: path.join(ROOT, 'asr'),
  SRC_DIR: __dirname,
};
