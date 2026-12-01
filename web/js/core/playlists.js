// ── 저장한 재생목록(로컬 라이브러리) 데이터 모델 ──
// playlists 항목: {type:'playlist', name, url, listId} 또는 {type:'folder', name, open, items:[...]}
// 폴더 안에 폴더를 넣을 수 있다(중첩 깊이 제한 없음). 구버전 데이터({name,url,listId})는
// 로드 시 type을 붙여 마이그레이션.
import { emit } from './events.js';
import { titleCache, durationCache } from './tracks.js';

export let playlists = [];

export function setPlaylists(items) { playlists = items; }

export function normalizeItems(raw) {
  return (raw || []).map((it) => {
    if (it.type === 'folder') return { ...it, items: normalizeItems(it.items) };
    return it.type ? it : { type: 'playlist', ...it };
  }).filter((it) => it.type === 'folder' || it.listId); // 링크를 입력하기 전에 저장된 '새 재생목록' 자리는 버린다
}

export function findLocation(item, arr = playlists, folder = null) {
  for (let i = 0; i < arr.length; i++) {
    if (arr[i] === item) return { arr, index: i, folder };
    if (arr[i].type === 'folder') {
      const loc = findLocation(item, arr[i].items, arr[i]);
      if (loc) return loc;
    }
  }
  return null;
}

export function removeItem(item) {
  const loc = findLocation(item);
  if (loc) loc.arr.splice(loc.index, 1);
}

export async function persistAndRender() {
  await window.store.save(playlists);
  emit('library');
}

export function allPlaylistRefs(arr = playlists) {
  const refs = [];
  for (const item of arr) {
    if (item.type === 'folder') refs.push(...allPlaylistRefs(item.items));
    else refs.push(item);
  }
  return refs;
}

// folder 안(자손 포함)에 item이 들어 있는지 — 폴더를 자기 자신의 하위로 넣는 순환 방지용
export function folderContains(folder, item) {
  for (const it of folder.items) {
    if (it === item) return true;
    if (it.type === 'folder' && folderContains(it, item)) return true;
  }
  return false;
}

// ── 내 편집(미러): 저장한 재생목록에 곡을 더하고 빼기 ──
// 원본(유튜브 재생목록)은 그대로 두고, 재생목록 항목에 우리 쪽 변경만 저장한다: edits = { added: [{id,title,author,seconds}], removed: [id] }.
// 재생·곡 구성·폴더 재생 때마다 원본을 새로 받아 뺀 곡은 거르고 더한 곡은 끝에 붙인다 — 원본이 바뀌어도(곡 추가·삭제) 그대로
// 반영되면서 우리 변경은 유지된다. 로그인 없이 되고, 남의 재생목록에도 쓸 수 있다(계정 재생목록은 저장하지 않으므로 제외).
export const trackSource = new Map(); // 대기열 곡 id → 그 곡을 가져온 재생목록 id (폴더 재생에서 '재생목록에서 빼기'용)

export function localPlaylist(listId) {
  return allPlaylistRefs().find((p) => p.listId === listId) || null;
}

function playlistEdits(listId) {
  const pl = localPlaylist(listId);
  return pl && pl.edits ? pl.edits : null;
}

export function dropRemoved(listId, items) {
  const e = playlistEdits(listId);
  if (!e || !e.removed || !e.removed.length) return items;
  const removed = new Set(e.removed);
  return items.filter((it) => !removed.has(it.id));
}

// 원본 끝까지 받은 뒤 붙일 '더한 곡' (원본에 이미 생긴 곡은 빼고)
export function addedTail(listId, seenIds) {
  const e = playlistEdits(listId);
  return e && e.added ? e.added.filter((it) => !seenIds.has(it.id)).map((it) => ({ ...it, added: true })) : [];
}

export function addToLocalPlaylist(pl, item) {
  const e = pl.edits || (pl.edits = { added: [], removed: [] });
  e.removed = e.removed.filter((id) => id !== item.id);
  if (!e.added.some((it) => it.id === item.id)) {
    e.added.push({ id: item.id, title: item.title || '', author: item.author || '', seconds: item.seconds || durationCache.get(item.id) || 0 });
  }
  if (pl.count != null) pl.count += 1;
  persistAndRender();
  emit('playlist:added', pl, item); // 그 재생목록의 곡 구성을 보는 중이면 행을 이어 붙인다
}

export function removeFromLocalPlaylist(pl, id) {
  const e = pl.edits || (pl.edits = { added: [], removed: [] });
  const wasAdded = e.added.some((it) => it.id === id);
  e.added = e.added.filter((it) => it.id !== id);
  if (!wasAdded && !e.removed.includes(id)) e.removed.push(id); // 원본 곡이면 '뺀 곡'으로 기록
  if (pl.count != null) pl.count = Math.max(0, pl.count - 1);
  persistAndRender();
}

// 뺀 곡 되살리기 (내 편집에서 그 기록만 지운다 — 다음 재생부터 원본대로 다시 들어온다)
export function restoreRemoved(pl, id) {
  const e = pl.edits;
  if (!e) return;
  e.removed = e.removed.filter((x) => x !== id);
  if (pl.count != null) pl.count += 1;
  if (!e.added.length && !e.removed.length) delete pl.edits;
  persistAndRender();
}

// 내 편집을 다른 프로그램이 읽을 수 있는 텍스트로: 한 줄에 하나 '+ <영상ID>' / '- <영상ID>', '#' 뒤는 주석(제목 — 가수).
// 영상 ID는 [A-Za-z0-9_-] 11자라 공백·'#'이 없으므로 줄을 공백으로 잘라 둘째 칸만 읽으면 된다.
export async function playlistDeltaText(pl) {
  const e = pl.edits || { added: [], removed: [] };
  const unknown = e.removed.filter((id) => !titleCache.has(id));
  if (unknown.length) {
    try {
      const map = await window.titles.fetch(unknown);
      for (const id of unknown) if (map && map[id]) titleCache.set(id, map[id]);
    } catch {}
  }
  const label = (info) => [info && info.title, info && info.author].filter(Boolean).join(' — ').replace(/[\r\n]+/g, ' ');
  const line = (sign, id, info) => (label(info) ? `${sign} ${id}  # ${label(info)}` : `${sign} ${id}`);
  return [
    '# YouTube Music Player 재생목록 델타 v1',
    `# 재생목록: ${pl.name}`,
    `# 원본: ${pl.url || `https://www.youtube.com/playlist?list=${pl.listId}`}`,
    '# + = 끝에 추가(이미 있으면 건너뜀, 적힌 순서대로) / - = 이 영상을 모두 제거(같은 영상이 여러 번 있으면 전부)',
    `list ${pl.listId}`,
    ...e.added.map((it) => line('+', it.id, it)),
    ...e.removed.map((id) => line('-', id, titleCache.get(id))),
    '',
  ].join('\n');
}

export function editsSummary(pl) {
  const e = pl && pl.edits;
  if (!e || (!e.added.length && !e.removed.length)) return '';
  return `내 편집 +${e.added.length} −${e.removed.length}`;
}

// 사이드바 썸네일/곡 수: 첫 곡 ID(thumb)와 총 곡 수(count)를 playlists.json에 캐시.
// 없는 항목만 백그라운드로 한 번 수집하고, 재생 시 전곡 수집 결과로 최신화된다.
let metaFetchInFlight = false;

export async function fetchMissingMeta() {
  if (metaFetchInFlight) return;
  metaFetchInFlight = true;
  try {
    const missing = allPlaylistRefs().filter((p) => !p.thumb);
    if (missing.length === 0) return;
    let changed = false;
    await Promise.all(missing.map(async (p) => {
      try {
        const meta = await window.playlist.meta(p.listId);
        if (meta && meta.firstVideoId) {
          p.thumb = meta.firstVideoId;
          if (meta.count != null) p.count = meta.count;
          changed = true;
        }
      } catch {}
    }));
    if (changed) {
      await window.store.save(playlists);
      emit('library');
    }
  } finally {
    metaFetchInFlight = false;
  }
}
