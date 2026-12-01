// '델타를 텍스트로 복사'(web/js/core/playlists.js playlistDeltaText, v1) 형식 파서 — 확장(content.js)과 node 테스트가 함께 쓴다.
// 한 줄에 하나: '#'로 시작하면 주석, 'list <재생목록ID>', '+ <영상ID>'(끝에 추가), '- <영상ID>'(모두 제거),
// 줄 끝 '  # 제목 — 가수'는 표시용 이름. 영상 ID는 [A-Za-z0-9_-] 11자라 '#'·공백이 없다.
(function (root) {
  const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

  function parseDelta(text) {
    const out = { listId: null, name: null, ops: [], errors: [] };
    String(text || '').split(/\r?\n/).forEach((raw, i) => {
      const line = raw.trim();
      if (!line) return;
      if (line.startsWith('#')) {
        const m = line.match(/^#\s*재생목록:\s*(.+)$/);
        if (m && out.name == null) out.name = m[1].trim();
        return;
      }
      const hash = line.indexOf('#');
      const body = (hash >= 0 ? line.slice(0, hash) : line).trim();
      const label = hash >= 0 ? line.slice(hash + 1).trim() : '';
      const [kw, arg, extra] = body.split(/\s+/);
      if (kw === 'list' && arg && !extra && (!out.listId || out.listId === arg)) {
        out.listId = arg;
        return;
      }
      if ((kw === '+' || kw === '-') && arg && !extra && VIDEO_ID.test(arg)) {
        out.ops.push({ op: kw === '+' ? 'add' : 'remove', id: arg, label, line: i + 1 });
        return;
      }
      out.errors.push({ line: i + 1, text: line });
    });
    return out;
  }

  root.parseDelta = parseDelta;
  if (typeof module === 'object' && module.exports) module.exports = { parseDelta };
})(globalThis);
