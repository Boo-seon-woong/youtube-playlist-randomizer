// 가사 저장소 — 게스트 로컬 재생목록(playlists.json)에 든 곡의 '가사 연결 정보'(본문 아님 — 재생목록을 링크로 저장하듯)를
// 디스크에 저장해, 다음 재생부터는 검색·음성 인식 없이 바로 띄운다. 계정 연동 재생목록·검색·추천으로 튼 곡은 저장하지 않는다(사용자 명세).
//
// userData/lyrics-store/
//   index.json      { version: 1, lists: { <listId>: [videoId, …] } } — 로컬 재생목록마다 마지막으로 끝까지 받아 본 곡 목록
//   <videoId>.json  v2: { v: 2, videoId, savedAt, ref, n, sig, times, doneWindows, complete, userSelected, inline? }
//                   ref   = 어디의 몇 번 가사인지(출처·id·곡명·가수·싱크 종류 등 — 본문 없음). 다음엔 그 출처에서 그 가사만 바로 받는다
//                   n/sig = 줄 수·줄 글자 지문 — 다시 받은 본문이 저장 때와 같은지 확인(다르면 연결 실패 → 새로 찾기)
//                   times = 줄마다 시각(ms) — 소리로 맞춘 싱크·밀린 만큼 옮긴 시각을 그대로 되살린다
//                   doneWindows = 음성 인식 결과(시각 포함) — 가사를 바꿔도 소리를 다시 듣지 않고 맞춘다, 덜 들은 곡은 이어서
//                   inline = 출처에서 다시 받을 수 없는 가사(사용자가 붙여넣은 가사)만 본문을 둔다
//                   못 찾음: { v: 2, data: { unavailable, notFound } }
//   (v1은 본문 data·번역 augment까지 통째로 두었다 — 읽기는 그대로 되고, migrate()가 v2로 줄인다.
//    발음·번역은 저장하지 않는다: 번역 캐시(mt-cache-v3)가 맡고, 없으면 다시 붙인다)
// 정리: 어느 로컬 재생목록에도 없는 곡의 파일은 지운다. 재생목록은 끝까지 받아 본 경우에만 곡 목록을 바꾼다
// (도중에 끊긴 수집으로 곡을 잘못 지우지 않게). 재생목록 자체가 로컬에서 지워지면 그 목록을 빼고 정리한다.
// 용량: 전체 1GB를 넘지 않게 — 넘으면 오래전에 저장한 곡부터 지운다(사용자 명세).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SAFE_ID = /^[\w-]{6,20}$/;
const LIMIT_BYTES = 1024 * 1024 * 1024;
// 다시 받을 수 있는 출처(lyrics-search.js fetchLyricsByRef) — 그 밖(직접 붙여넣기 등)은 본문을 둔다
const REFETCHABLE = new Set(['alsong', 'lrclib', 'netease', 'bugs', 'utaten', 'genius', 'uta5', 'desc', 'kugou']);

// 줄 글자 지문 — 받은 본문이 저장 때와 같은 가사인지
function lineSig(texts) {
  return crypto.createHash('sha1').update(texts.map((t) => String(t)).join('\n')).digest('hex').slice(0, 16);
}

// v1(본문 통째) → v2(연결 정보 + 시각). 이미 v2면 그대로
function compactEntry(entry) {
  if (!entry || entry.v === 2) return entry;
  const { data, augment, heard, ...rest } = entry;
  if (!data || data.unavailable || !Array.isArray(data.lines) || !data.lines.length) return { ...rest, v: 2, data: data || null };
  const { lines, baseLines, ...ref } = data;
  const texts = lines.map((l) => String(l.text));
  const out = {
    ...rest, v: 2, ref, n: lines.length, sig: lineSig(texts),
    times: lines.map((l) => Math.max(0, Math.round(Number(l.time) || 0))),
  };
  if (!REFETCHABLE.has(ref.source)) out.inline = texts;
  return out;
}

class LyricsStore {
  constructor(dir) {
    this.dir = dir;
    this.index = { version: 1, lists: {} };
    this.scans = new Map(); // listId → Set(videoId) — 수집 중(끝나면 index에 반영)
    this.localLists = null; // 로컬 재생목록 listId 집합(playlists.json에서)
    this.gcTimer = null;
    this.sizes = new Map(); // videoId → { bytes, at(저장 시각 ms) } — 용량 한도용
    this.total = 0;
  }

  // 파일 크기 목록을 디스크에서 다시 잰다(시작할 때 한 번)
  scanSizes() {
    this.sizes.clear();
    this.total = 0;
    let names = [];
    try { names = fs.readdirSync(this.dir); } catch { return; }
    for (const name of names) {
      if (!name.endsWith('.json') || name === 'index.json') continue;
      try {
        const st = fs.statSync(path.join(this.dir, name));
        this.sizes.set(name.slice(0, -5), { bytes: st.size, at: st.mtimeMs });
        this.total += st.size;
      } catch {}
    }
  }

  noteSize(videoId, bytes) {
    const prev = this.sizes.get(videoId);
    if (prev) this.total -= prev.bytes;
    if (bytes == null) { this.sizes.delete(videoId); return; }
    this.sizes.set(videoId, { bytes, at: Date.now() });
    this.total += bytes;
  }

  // 1GB를 넘으면 오래전에 저장한 곡부터 지운다(keep: 방금 저장한 곡은 남긴다)
  enforceLimit(keep) {
    if (this.total <= this.limitBytes) return;
    const oldest = [...this.sizes.entries()].filter(([id]) => id !== keep).sort((a, b) => a[1].at - b[1].at);
    for (const [id] of oldest) {
      if (this.total <= this.limitBytes) break;
      this.remove(id);
    }
  }

  get limitBytes() { return LIMIT_BYTES; }

  // v1 파일을 v2로 줄인다 — 몇 개씩 나눠 배경에서(시작을 늦추지 않게)
  migrate() {
    let names = [];
    try { names = fs.readdirSync(this.dir).filter((n) => n.endsWith('.json') && n !== 'index.json'); } catch { return; }
    const step = () => {
      for (const name of names.splice(0, 20)) {
        const file = path.join(this.dir, name);
        try {
          const entry = JSON.parse(fs.readFileSync(file, 'utf8'));
          if (!entry || entry.v === 2) continue;
          const text = JSON.stringify(compactEntry(entry));
          fs.writeFileSync(file, text);
          this.noteSize(name.slice(0, -5), Buffer.byteLength(text));
        } catch {}
      }
      if (names.length) { const t = setTimeout(step, 50); if (t.unref) t.unref(); }
    };
    step();
  }

  // 이 재생목록(+ 내 편집으로 더한 곡)의 곡 가운데 저장된 것: 곡 수·용량·다른 재생목록과 겹치는 곡 수
  listUsage(listId) {
    const ids = this.listVideoIds(listId);
    const others = new Set();
    for (const [id, vids] of Object.entries(this.index.lists)) {
      if (id === listId || id === `${listId}#added`) continue;
      for (const v of vids) others.add(v);
    }
    let songs = 0;
    let bytes = 0;
    let shared = 0;
    for (const id of ids) {
      const s = this.sizes.get(id);
      if (!s) continue;
      songs += 1;
      bytes += s.bytes;
      if (others.has(id)) shared += 1;
    }
    return { songs, bytes, shared, totalBytes: this.total, limitBytes: this.limitBytes };
  }

  listVideoIds(listId) {
    const ids = new Set([...(this.index.lists[listId] || []), ...(this.index.lists[`${listId}#added`] || [])]);
    const scan = this.scans.get(listId);
    if (scan) for (const id of scan) ids.add(id);
    return ids;
  }

  // 이 재생목록 곡의 가사를 지운다(다른 재생목록에도 있는 곡도 — 다음에 들을 때 다시 찾는다). 반환: 지운 곡 id 목록
  clearList(listId) {
    const removed = [];
    for (const id of this.listVideoIds(listId)) {
      if (!this.sizes.has(id)) continue;
      this.remove(id);
      removed.push(id);
    }
    return removed;
  }

  load(localListIds) {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(this.dir, 'index.json'), 'utf8'));
      if (parsed && parsed.lists && typeof parsed.lists === 'object') this.index = { version: 1, lists: parsed.lists };
    } catch {}
    this.scanSizes();
    this.setLocalLists(localListIds);
    const t = setTimeout(() => this.migrate(), 8000); // 시작 직후 디스크를 다투지 않게 조금 뒤에
    if (t.unref) t.unref();
  }

  writeIndex() {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      fs.writeFileSync(path.join(this.dir, 'index.json'), JSON.stringify(this.index));
    } catch {}
  }

  file(videoId) {
    return SAFE_ID.test(String(videoId || '')) ? path.join(this.dir, `${videoId}.json`) : null;
  }

  isLocalList(listId) {
    return !!(this.localLists && this.localLists.has(listId));
  }

  // 지금 로컬 재생목록 중 하나에 든 곡인가 (끝까지 받은 목록 + 수집 중인 목록)
  isLocalVideo(videoId) {
    for (const [listId, ids] of Object.entries(this.index.lists)) if (this.isLocalList(listId) && ids.includes(videoId)) return true;
    for (const [listId, ids] of this.scans) if (this.isLocalList(listId) && ids.has(videoId)) return true;
    return false;
  }

  get(videoId) {
    const f = this.file(videoId);
    if (!f) return null;
    try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; }
  }

  // 로컬 곡일 때만 저장한다. 반환: 저장했는지
  // entry: { data(보강 전 가사 — 본문은 저장하지 않고 연결 정보로 줄인다), doneWindows, complete, userSelected }
  put(videoId, entry) {
    const f = this.file(videoId);
    if (!f || !this.isLocalVideo(videoId)) return false;
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const text = JSON.stringify(compactEntry({ ...entry, videoId, savedAt: new Date().toISOString() }));
      fs.writeFileSync(f, text);
      this.noteSize(videoId, Buffer.byteLength(text));
      this.enforceLimit(videoId);
      return true;
    } catch { return false; }
  }

  has(videoId) {
    return this.sizes.has(videoId);
  }

  remove(videoId) {
    const f = this.file(videoId);
    if (f) { try { fs.unlinkSync(f); } catch {} }
    this.noteSize(videoId, null);
  }

  // ── 재생목록 수집 추적 (main의 playlist:fetchFirst/fetchMore가 부른다) ──
  // 수집 중에는 곡을 목록에 "더하기만" 한다(앱을 도중에 꺼도 이미 저장한 가사가 지워지지 않게).
  // 끝까지 받았을 때만 목록을 그대로 바꿔, 재생목록에서 빠진 곡의 가사가 정리되게 한다.
  beginScan(listId, videoIds) {
    if (!this.isLocalList(listId)) return;
    this.scans.set(listId, new Set(videoIds));
    this.mergeIntoIndex(listId, videoIds);
  }

  addScan(listId, videoIds, done) {
    const set = this.scans.get(listId);
    if (!set) return;
    for (const id of videoIds) set.add(id);
    if (done) {
      this.index.lists[listId] = [...set];
      this.scans.delete(listId);
      this.writeIndex();
      this.scheduleGc();
    } else {
      this.mergeIntoIndex(listId, videoIds);
    }
  }

  mergeIntoIndex(listId, videoIds) {
    const cur = new Set(this.index.lists[listId] || []);
    const before = cur.size;
    for (const id of videoIds) cur.add(id);
    if (cur.size !== before) { this.index.lists[listId] = [...cur]; this.writeIndex(); }
  }

  // playlists.json이 바뀔 때마다(로컬 재생목록 추가·삭제) — 사라진 목록은 빼고 정리
  setLocalLists(listIds) {
    this.localLists = new Set(listIds || []);
    let changed = false;
    for (const listId of Object.keys(this.index.lists)) {
      if (!this.localLists.has(listId)) { delete this.index.lists[listId]; changed = true; }
    }
    if (changed) this.writeIndex();
    this.scheduleGc();
  }

  setAddedLists(map) {
    let changed = false;
    for (const [listId, ids] of Object.entries(map || {})) {
      if (JSON.stringify(this.index.lists[listId] || []) === JSON.stringify(ids)) continue;
      this.index.lists[listId] = ids;
      changed = true;
    }
    if (changed) this.writeIndex();
  }

  scheduleGc() {
    clearTimeout(this.gcTimer);
    this.gcTimer = setTimeout(() => this.gc(), 3000);
    if (this.gcTimer.unref) this.gcTimer.unref();
  }

  // 어느 로컬 목록에도 없는 곡의 가사 파일을 지운다. 반환: 지운 영상 id 목록
  gc() {
    const keep = new Set();
    for (const ids of Object.values(this.index.lists)) for (const id of ids) keep.add(id);
    for (const ids of this.scans.values()) for (const id of ids) keep.add(id);
    const removed = [];
    let names = [];
    try { names = fs.readdirSync(this.dir); } catch { return removed; }
    for (const name of names) {
      if (!name.endsWith('.json') || name === 'index.json') continue;
      const id = name.slice(0, -5);
      if (keep.has(id)) continue;
      try { fs.unlinkSync(path.join(this.dir, name)); removed.push(id); this.noteSize(id, null); } catch {}
    }
    return removed;
  }
}

// playlists.json 항목(폴더 중첩) → 로컬 재생목록 listId 목록
function localListIds(items) {
  const out = [];
  (function walk(arr) {
    for (const it of arr || []) {
      if (!it || typeof it !== 'object') continue;
      if (it.type === 'folder') walk(it.items);
      else if (it.listId) {
        out.push(String(it.listId));
        if (editIds(it).length) out.push(`${it.listId}#added`);
      }
    }
  })(items);
  return out;
}

// 내 편집으로 담은 곡 id: 끝에 더한 곡(added) + 유튜브 링크를 합치기 전에 담아 둔 곡(head, 원본 앞에 온다)
function editIds(it) {
  const e = it && it.edits;
  if (!e) return [];
  return [...(Array.isArray(e.head) ? e.head : []), ...(Array.isArray(e.added) ? e.added : [])]
    .map((a) => String((a && a.id) || '')).filter(Boolean);
}

// 내 편집(미러)으로 더한 곡도 로컬 재생목록 곡이다 — '<listId>#added' 가상 목록으로 색인에 둔다(수집으로는 안 들어온다)
function addedLists(items) {
  const out = {};
  (function walk(arr) {
    for (const it of arr || []) {
      if (!it || typeof it !== 'object') continue;
      if (it.type === 'folder') walk(it.items);
      else if (it.listId && editIds(it).length) out[`${it.listId}#added`] = editIds(it);
    }
  })(items);
  return out;
}

module.exports = { LyricsStore, localListIds, addedLists, lineSig, compactEntry };
