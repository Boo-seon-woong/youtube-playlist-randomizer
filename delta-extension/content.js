// 유튜브 재생목록 페이지(youtube.com/playlist?list=…)에 '델타 적용' 패널을 띄운다.
// 페이지와 같은 world(MAIN)에서 돌아 그 탭의 로그인 세션 그대로 InnerTube를 부른다 — 유튜브 웹의
// "재생목록에 저장"/"재생목록에서 삭제"와 같은 엔드포인트(browse/edit_playlist).
// 유튜브는 Trusted Types를 강제하므로 innerHTML을 쓰지 않고 DOM을 직접 만든다.
(() => {
  if (window.__ympDelta) return;
  window.__ympDelta = true;

  const ORIGIN = 'https://www.youtube.com';
  const BATCH_GAP_MS = 400; // 일괄 적용 때 요청 사이 간격

  const cfg = (k) => (window.ytcfg && window.ytcfg.get ? window.ytcfg.get(k) : undefined);

  // ── InnerTube (앱 src/main/youtube/innertube.js authHeaders/innertube와 같은 SAPISIDHASH 방식) ──
  function cookie(name) {
    const m = document.cookie.match(new RegExp('(?:^|; )' + name.replace(/[$.]/g, '\\$&') + '=([^;]*)'));
    return m ? m[1] : null;
  }

  async function sha1Hex(s) {
    const buf = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(s));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  async function innertube(endpoint, body) {
    const sapisid = cookie('SAPISID') || cookie('__Secure-3PAPISID');
    if (!sapisid) throw new Error('이 탭에서 유튜브에 로그인되어 있지 않습니다');
    const ts = Math.floor(Date.now() / 1000);
    const headers = {
      'Content-Type': 'application/json',
      Authorization: `SAPISIDHASH ${ts}_${await sha1Hex(`${ts} ${sapisid} ${ORIGIN}`)}`,
      'X-Origin': ORIGIN,
      'X-Goog-AuthUser': String(cfg('SESSION_INDEX') || 0),
    };
    if (cfg('DELEGATED_SESSION_ID')) headers['X-Goog-PageId'] = cfg('DELEGATED_SESSION_ID'); // 브랜드 계정
    if (cfg('VISITOR_DATA')) headers['X-Goog-Visitor-Id'] = cfg('VISITOR_DATA');
    const key = cfg('INNERTUBE_API_KEY');
    const res = await fetch(`/youtubei/v1/${endpoint}?prettyPrint=false${key ? `&key=${key}` : ''}`, {
      method: 'POST',
      credentials: 'include',
      headers,
      body: JSON.stringify({ context: cfg('INNERTUBE_CONTEXT'), ...body }),
    });
    if (!res.ok) throw new Error(`${endpoint} HTTP ${res.status}`);
    return res.json();
  }

  // ── 재생목록 현재 상태: 곡마다 {id, setVideoId} (setVideoId = 그 칸의 고유 ID, 소유자에게만 온다) ──
  function findToken(node) {
    if (!node || typeof node !== 'object') return null;
    if (node.continuationCommand && typeof node.continuationCommand.token === 'string') return node.continuationCommand.token;
    for (const v of Object.values(node)) {
      const t = findToken(v);
      if (t) return t;
    }
    return null;
  }

  function findSetVideoId(node) {
    if (!node || typeof node !== 'object') return null;
    if (typeof node.setVideoId === 'string') return node.setVideoId;
    for (const v of Object.values(node)) {
      const s = findSetVideoId(v);
      if (s) return s;
    }
    return null;
  }

  function entryOf(child) {
    if (child.playlistVideoRenderer) {
      const r = child.playlistVideoRenderer;
      return r.videoId ? { id: r.videoId, setVideoId: r.setVideoId || findSetVideoId(r) } : null;
    }
    const l = child.lockupViewModel;
    return l.contentId ? { id: l.contentId, setVideoId: findSetVideoId(l) } : null;
  }

  // 앱 src/main/youtube/playlist.js collectPlaylistNodes와 같은 규칙: 영상이 든 첫 배열만 재생목록 본문이고, 토큰도 그 배열 것만.
  // 앱과 달리 재생 불가(비공개·삭제) 곡도 남긴다 — 그 곡도 지울 수 있어야 하므로.
  function collect(node, out) {
    if (!node || typeof node !== 'object' || out.done) return;
    if (Array.isArray(node)) {
      let videoArray = false;
      for (const child of node) {
        if (child && typeof child === 'object' && (child.playlistVideoRenderer || child.lockupViewModel)) {
          videoArray = true;
          const e = entryOf(child);
          if (e) out.entries.push(e);
        } else if (child && typeof child === 'object' && (child.continuationItemViewModel || child.continuationItemRenderer)) {
          if (!out.token) out.token = findToken(child);
        } else if (!videoArray) {
          collect(child, out);
          if (out.done) return;
        }
      }
      if (videoArray) out.done = true;
      return;
    }
    for (const v of Object.values(node)) {
      collect(v, out);
      if (out.done) return;
    }
  }

  async function fetchPlaylist(listId) {
    const entries = [];
    let data = await innertube('browse', { browseId: 'VL' + listId });
    for (let page = 0; page < 500; page++) {
      const out = { entries: [], token: null, done: false };
      collect(data, out);
      entries.push(...out.entries);
      if (!out.token) break;
      data = await innertube('browse', { continuation: out.token });
    }
    return entries;
  }

  async function editPlaylist(listId, actions) {
    const data = await innertube('browse/edit_playlist', { playlistId: listId, actions });
    if (!data || data.status !== 'STATUS_SUCCEEDED') {
      const msg = data && data.error && data.error.message;
      throw new Error(msg || `유튜브가 거절했습니다 (${(data && data.status) || '응답 없음'})`);
    }
  }

  // ── 상태 ──
  const st = {
    listId: null,   // 적용 대상 = 지금 연 재생목록
    delta: null,    // parseDelta 결과
    entries: null,  // fetchPlaylist 결과
    rows: [],       // {op, id, label, line, status: 'idle'|'busy'|'error', error}
    busy: false,
  };

  const currentListId = () => (location.pathname === '/playlist' ? new URLSearchParams(location.search).get('list') : null);
  const countOf = (id) => (st.entries ? st.entries.filter((e) => e.id === id).length : 0);
  const done = (row) => (row.op === 'add' ? countOf(row.id) > 0 : countOf(row.id) === 0);
  const editable = () => !st.entries || !st.entries.length || st.entries.some((e) => e.setVideoId);

  async function applyRow(row) {
    if (done(row)) return;
    if (row.op === 'add') {
      await editPlaylist(st.listId, [{ action: 'ACTION_ADD_VIDEO', addedVideoId: row.id }]);
      st.entries.push({ id: row.id, setVideoId: null });
    } else {
      const sets = st.entries.filter((e) => e.id === row.id).map((e) => e.setVideoId);
      const actions = sets.every(Boolean)
        ? sets.map((setVideoId) => ({ action: 'ACTION_REMOVE_VIDEO', setVideoId }))
        : [{ action: 'ACTION_REMOVE_VIDEO_BY_VIDEO_ID', removedVideoId: row.id }];
      await editPlaylist(st.listId, actions);
      st.entries = st.entries.filter((e) => e.id !== row.id);
    }
  }

  // 적용 뒤에는 재생목록을 다시 읽어 실제로 반영됐는지로 상태를 매긴다
  async function refresh() {
    st.entries = await fetchPlaylist(st.listId);
  }

  async function run(rows) {
    if (st.busy) return;
    st.busy = true;
    try {
      for (const [i, row] of rows.entries()) {
        if (done(row)) continue;
        row.status = 'busy';
        render();
        try {
          await applyRow(row);
          row.status = 'idle';
        } catch (e) {
          row.status = 'error';
          row.error = String((e && e.message) || e);
        }
        render();
        if (i < rows.length - 1) await new Promise((r) => setTimeout(r, BATCH_GAP_MS));
      }
      setNote('적용 결과 확인 중…');
      await refresh();
      const left = st.rows.filter((r) => !done(r)).length;
      setNote(left ? `반영 안 된 줄 ${left}개 — 실패 사유를 확인하세요` : '모두 반영됐습니다. 페이지를 새로고침하면 목록에 보입니다.');
    } catch (e) {
      setNote('재생목록을 다시 읽지 못했습니다: ' + ((e && e.message) || e));
    } finally {
      st.busy = false;
      render();
    }
  }

  async function load(text) {
    const listId = currentListId();
    if (!listId) return setNote('적용할 재생목록 페이지(youtube.com/playlist?list=…)에서 여세요');
    const delta = window.parseDelta(text);
    if (!delta.ops.length) return setNote(delta.errors.length ? `읽을 수 있는 줄이 없습니다 (${delta.errors.length}줄 오류)` : '델타가 비어 있습니다');
    if (delta.listId && delta.listId !== listId
      && !confirm(`델타는 다른 재생목록(${delta.listId}) 기준입니다.\n지금 연 재생목록(${listId})에 적용할까요?`)) return;
    st.listId = listId;
    st.delta = delta;
    st.entries = null;
    st.rows = delta.ops.map((o) => ({ ...o, status: 'idle', error: '' }));
    setNote('재생목록 읽는 중…');
    st.busy = true;
    render();
    try {
      await refresh();
      setNote(editable() ? '' : '이 재생목록의 편집 정보가 오지 않습니다 — 내 재생목록이 아니면 적용되지 않습니다');
    } catch (e) {
      setNote('재생목록을 읽지 못했습니다: ' + ((e && e.message) || e));
    }
    st.busy = false;
    render();
  }

  // ── UI ──
  function el(tag, props, ...kids) {
    const n = document.createElement(tag);
    Object.assign(n, props || {});
    for (const k of kids) if (k != null) n.append(k);
    return n;
  }

  const style = el('style', {
    textContent: `
#ymp-delta-fab{position:fixed;right:20px;bottom:20px;z-index:9999;padding:10px 14px;border:0;border-radius:20px;
  background:#1ed760;color:#000;font:600 14px Roboto,Arial,sans-serif;cursor:pointer;box-shadow:0 2px 8px #0006}
#ymp-delta-fab[hidden]{display:none}
#ymp-delta{position:fixed;right:20px;bottom:70px;z-index:9999;width:520px;max-width:calc(100vw - 40px);max-height:75vh;
  display:flex;flex-direction:column;gap:8px;padding:14px;border-radius:12px;background:#212121;color:#f1f1f1;
  font:13px Roboto,Arial,sans-serif;box-shadow:0 4px 24px #000a}
#ymp-delta[hidden]{display:none}
#ymp-delta textarea{height:90px;resize:vertical;background:#121212;color:#f1f1f1;border:1px solid #444;border-radius:6px;
  font:12px monospace;padding:6px}
#ymp-delta button{padding:5px 10px;border:0;border-radius:14px;background:#3f3f3f;color:#f1f1f1;cursor:pointer;font:inherit}
#ymp-delta button.primary{background:#1ed760;color:#000;font-weight:600}
#ymp-delta button:disabled{opacity:.4;cursor:default}
#ymp-delta .bar{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
#ymp-delta .note{color:#ffcc66;min-height:1em}
#ymp-delta .muted{color:#aaa}
#ymp-delta ul{list-style:none;margin:0;padding:0;overflow:auto;flex:1}
#ymp-delta li{display:grid;grid-template-columns:18px 1fr auto auto;gap:8px;align-items:center;padding:5px 0;border-top:1px solid #333}
#ymp-delta li .sign.add{color:#1ed760}#ymp-delta li .sign.remove{color:#ff6b6b}
#ymp-delta li .t{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#ymp-delta li .s{font-size:12px;color:#aaa;white-space:nowrap;max-width:180px;overflow:hidden;text-overflow:ellipsis}
#ymp-delta li .s.ok{color:#1ed760}#ymp-delta li .s.err{color:#ff6b6b}`,
  });

  const fab = el('button', { id: 'ymp-delta-fab', textContent: '델타 적용', hidden: true });
  const textarea = el('textarea', { placeholder: "앱의 세부 정보 → '델타를 텍스트로 복사'한 내용을 붙여넣거나 .txt 파일을 고르세요" });
  const file = el('input', { type: 'file', accept: '.txt,text/plain' });
  const loadBtn = el('button', { className: 'primary', textContent: '불러오기' });
  const note = el('div', { className: 'note' });
  const head = el('div', { className: 'muted' });
  const allBtn = el('button', { className: 'primary', textContent: '전체 적용' });
  const recheckBtn = el('button', { textContent: '다시 확인' });
  const list = el('ul');
  const closeBtn = el('button', { textContent: '✕', title: '닫기' });
  const spacer = () => { const s = el('span'); s.style.flex = '1'; return s; };
  const panel = el('div', { id: 'ymp-delta', hidden: true },
    el('div', { className: 'bar' }, el('b', { textContent: '재생목록 델타 적용' }), spacer(), closeBtn),
    textarea,
    el('div', { className: 'bar' }, file, spacer(), loadBtn),
    head, note,
    el('div', { className: 'bar' }, allBtn, recheckBtn),
    list);

  function setNote(text) { note.textContent = text; }

  function rowStatus(row) {
    if (row.status === 'busy') return ['진행 중…', ''];
    if (!st.entries) return [st.busy ? '확인 중…' : '—', ''];
    if (done(row)) return [row.op === 'add' ? '✓ 들어 있음' : '✓ 빠져 있음', 'ok'];
    if (row.status === 'error') return ['실패: ' + row.error, 'err'];
    const n = countOf(row.id);
    return [row.op === 'add' ? '추가 필요' : `제거 필요${n > 1 ? ` (${n}개)` : ''}`, ''];
  }

  function render() {
    const ready = !!st.entries && !st.busy;
    head.textContent = st.delta
      ? `대상 ${st.listId}${st.delta.name ? ` · 델타 '${st.delta.name}'` : ''} · +${st.rows.filter((r) => r.op === 'add').length} −${st.rows.filter((r) => r.op === 'remove').length}`
        + (st.entries ? ` · 현재 ${st.entries.length}곡` : '')
        + (st.delta.errors.length ? ` · 읽지 못한 줄 ${st.delta.errors.map((e) => e.line).join(', ')}` : '')
      : '';
    const pending = st.rows.filter((r) => st.entries && !done(r));
    allBtn.disabled = !ready || !pending.length;
    allBtn.textContent = pending.length ? `전체 적용 (${pending.length})` : '전체 적용';
    recheckBtn.disabled = !st.delta || st.busy;
    loadBtn.disabled = st.busy;
    list.replaceChildren(...st.rows.map((row) => {
      const [text, cls] = rowStatus(row);
      const btn = el('button', { textContent: row.op === 'add' ? '추가' : '제거', disabled: !ready || done(row) });
      btn.onclick = () => run([row]);
      const link = el('a', { href: `/watch?v=${row.id}`, target: '_blank', textContent: row.label || row.id, title: row.id });
      link.style.color = 'inherit';
      return el('li', null,
        el('span', { className: `sign ${row.op}`, textContent: row.op === 'add' ? '+' : '−' }),
        el('span', { className: 't' }, link),
        el('span', { className: `s ${cls}`, textContent: text, title: text }),
        btn);
    }));
  }

  fab.onclick = () => { panel.hidden = !panel.hidden; };
  closeBtn.onclick = () => { panel.hidden = true; };
  loadBtn.onclick = () => load(textarea.value);
  file.onchange = async () => {
    if (!file.files[0]) return;
    textarea.value = await file.files[0].text();
    file.value = '';
    load(textarea.value);
  };
  allBtn.onclick = () => {
    const pending = st.rows.filter((r) => !done(r));
    if (confirm(`재생목록 ${st.listId}에 ${pending.length}개를 적용할까요?\n(추가 ${pending.filter((r) => r.op === 'add').length} · 제거 ${pending.filter((r) => r.op === 'remove').length})`)) run(pending);
  };
  recheckBtn.onclick = async () => {
    st.busy = true;
    render();
    try { await refresh(); setNote(''); } catch (e) { setNote('재생목록을 읽지 못했습니다: ' + ((e && e.message) || e)); }
    st.busy = false;
    render();
  };

  // 유튜브는 SPA — 재생목록 페이지에서만 버튼을 보이고, 다른 재생목록으로 옮기면 불러온 델타를 비운다
  function onNavigate() {
    const listId = currentListId();
    fab.hidden = !listId;
    if (!listId) panel.hidden = true;
    if (st.listId && listId !== st.listId && !st.busy) {
      Object.assign(st, { listId: null, delta: null, entries: null, rows: [] });
      setNote('');
      render();
    }
  }

  document.documentElement.append(style, fab, panel);
  window.addEventListener('yt-navigate-finish', onNavigate);
  onNavigate();
})();
