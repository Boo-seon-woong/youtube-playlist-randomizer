const http = require('http');
const fs = require('fs');
const path = require('path');
const { WEB_DIR } = require('../paths');

// YouTube blocks embeds without an HTTP referer (error 153), so the UI must be
// served over http instead of file://. 페이지는 http://localhost:<port>로 연다 — 2026-12-05부터 유튜브가
// IP 주소 출처(http://127.0.0.1)의 임베드를 모든 영상에서 UNPLAYABLE(오류 150)로 막는다(실측, localhost는 정상).
// 서버는 127.0.0.1에서만 듣는다(localhost는 크로미움이 IPv4로도 시도해 붙는다 — 실측).
const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript' };

function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const urlPath = req.url === '/' ? '/index.html' : req.url.split('?')[0];
      const filePath = path.join(WEB_DIR, path.normalize(urlPath));
      if (!filePath.startsWith(WEB_DIR + path.sep) || !fs.existsSync(filePath)) {
        res.writeHead(404);
        return res.end();
      }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

module.exports = { startServer };
