// ── 저장한 재생목록(로컬 라이브러리) 데이터 모델 ──
// playlists 항목: {type:'playlist', name, url, listId} 또는 {type:'folder', name, open, items:[...]}
// 유튜브 링크 없이 앱에서 만든 재생목록은 listId가 'local-…'(isLocalOnly)이고 곡은 전부 내 편집(edits.added)에 담긴다.
// 나중에 유튜브 링크를 합치면(linkYouTubePlaylist) 그때까지 담은 곡은 edits.head로 옮겨 원본 곡보다 앞에 오고,
// listId가 그 유튜브 재생목록 id로 바뀐다. 좋아요는 liked:true인 로컬 재생목록 하나('좋아요한 곡')다.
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

const LOCAL_PREFIX = 'local-';
export function isLocalOnly(listIdOrPl) {
  const id = typeof listIdOrPl === 'string' ? listIdOrPl : listIdOrPl && listIdOrPl.listId;
  return typeof id === 'string' && id.startsWith(LOCAL_PREFIX);
}
export function newLocalListId() {
  return LOCAL_PREFIX + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

// 첫 페이지: 로컬 재생목록은 받을 원본이 없다(곡은 전부 내 편집) — 빈 원본으로 취급해 head/added만 쓴다
export function fetchFirstPage(listId) {
  if (isLocalOnly(listId)) return Promise.resolve({ items: [], cont: null });
  return window.playlist.fetchFirst(listId);
}

// 링크를 합치기 전에 담아 둔 곡 — 원본 곡보다 앞에 온다(첫 페이지 앞에 붙인다)
export function withHead(listId, items) {
  const e = playlistEdits(listId);
  if (!e || !e.head || !e.head.length) return items;
  const removed = new Set(e.removed || []);
  return [...e.head.filter((it) => !removed.has(it.id)).map((it) => ({ ...it, added: true })), ...items];
}

// 로컬 재생목록의 곡 수·표지(첫 곡) — 원본이 없으니 내 편집에서 바로 센다
function refreshLocalMeta(pl) {
  if (!isLocalOnly(pl)) return;
  const e = pl.edits || { added: [] };
  const all = [...(e.head || []), ...(e.added || [])];
  pl.count = all.length;
  if (all[0]) pl.thumb = all[0].id;
  else delete pl.thumb;
}

// 링크 없는 재생목록에 유튜브 재생목록을 합친다: 담아 둔 곡은 앞(head)으로, 키는 유튜브 재생목록 id로.
// 가사 저장소는 목록 정리를 3초 늦게 하므로(scheduleGc) 같은 저장에서 '<새 id>#added'로 옮겨 간 곡의 가사는 지워지지 않는다.
export function linkYouTubePlaylist(pl, url, listId) {
  const oldId = pl.listId;
  if (isLocalOnly(pl)) {
    const e = pl.edits || { added: [], removed: [] };
    e.head = [...(e.head || []), ...(e.added || [])];
    e.added = [];
    if (e.head.length || e.removed.length) pl.edits = e;
    else delete pl.edits;
  }
  pl.url = url;
  pl.listId = listId;
  delete pl.thumb;
  delete pl.count;
  if (oldId && oldId !== listId) emit('playlist:relinked', oldId, listId);
}

// ── 좋아요: 'liked' 표시가 붙은 로컬 재생목록 하나. 처음 누를 때 보관함 맨 위에 생긴다 ──
export function likedPlaylist() {
  return allPlaylistRefs().find((p) => p.liked) || null;
}
export function isLiked(id) {
  const pl = likedPlaylist();
  return !!(pl && pl.edits && pl.edits.added.some((it) => it.id === id));
}
export function toggleLike(item) {
  let pl = likedPlaylist();
  if (!pl) {
    pl = { type: 'playlist', name: '좋아요한 곡', listId: newLocalListId(), liked: true, edits: { added: [], removed: [] } };
    playlists.unshift(pl);
  }
  const e = pl.edits || (pl.edits = { added: [], removed: [] });
  const liked = e.added.some((it) => it.id === item.id);
  if (liked) e.added = e.added.filter((it) => it.id !== item.id);
  else e.added.unshift({ id: item.id, title: item.title || '', author: item.author || '', seconds: item.seconds || durationCache.get(item.id) || 0 }); // 최근에 누른 곡이 맨 위
  refreshLocalMeta(pl);
  persistAndRender();
  emit('likes', item.id, !liked);
  if (!liked) emit('playlist:added', pl, item);
  return !liked;
}

function playlistEdits(listId) {
  const pl = localPlaylist(listId);
  return pl && pl.edits ? pl.edits : null;
}

// 원본 페이지에서 뺀 곡과, 이미 앞(head)에 둔 곡을 거른다
export function dropRemoved(listId, items) {
  const e = playlistEdits(listId);
  if (!e) return items;
  const skip = new Set([...(e.removed || []), ...(e.head || []).map((it) => it.id)]);
  if (!skip.size) return items;
  return items.filter((it) => !skip.has(it.id));
}

// 원본 끝까지 받은 뒤 붙일 '더한 곡' (원본에 이미 생긴 곡은 빼고)
export function addedTail(listId, seenIds) {
  const e = playlistEdits(listId);
  const removed = new Set((e && e.removed) || []);
  return e && e.added ? e.added.filter((it) => !seenIds.has(it.id) && !removed.has(it.id)).map((it) => ({ ...it, added: true })) : [];
}

// 이미 담은 곡이면 아무것도 바꾸지 않고 false
export function addToLocalPlaylist(pl, item) {
  if (pl.liked) return isLiked(item.id) ? false : toggleLike(item);
  const e = pl.edits || (pl.edits = { added: [], removed: [] });
  if ([...(e.head || []), ...e.added].some((it) => it.id === item.id)) return false;
  e.removed = e.removed.filter((id) => id !== item.id);
  e.added.push({ id: item.id, title: item.title || '', author: item.author || '', seconds: item.seconds || durationCache.get(item.id) || 0 });
  if (isLocalOnly(pl)) refreshLocalMeta(pl);
  else if (pl.count != null) pl.count += 1;
  persistAndRender();
  emit('playlist:added', pl, item); // 그 재생목록의 곡 구성을 보는 중이면 행을 이어 붙인다
  return true;
}

export function removeFromLocalPlaylist(pl, id) {
  const e = pl.edits || (pl.edits = { added: [], removed: [] });
  const wasAdded = e.added.some((it) => it.id === id) || (e.head || []).some((it) => it.id === id);
  e.added = e.added.filter((it) => it.id !== id);
  if (e.head) e.head = e.head.filter((it) => it.id !== id);
  if (!wasAdded && !e.removed.includes(id)) e.removed.push(id); // 원본 곡이면 '뺀 곡'으로 기록
  if (isLocalOnly(pl)) refreshLocalMeta(pl);
  else if (pl.count != null) pl.count = Math.max(0, pl.count - 1);
  persistAndRender();
  if (pl.liked) emit('likes', id, false);
}

// 뺀 곡 되살리기 (내 편집에서 그 기록만 지운다 — 다음 재생부터 원본대로 다시 들어온다)
export function restoreRemoved(pl, id) {
  const e = pl.edits;
  if (!e) return;
  e.removed = e.removed.filter((x) => x !== id);
  if (pl.count != null) pl.count += 1;
  if (!e.added.length && !e.removed.length && !(e.head || []).length) delete pl.edits;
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
    ...[...(e.head || []), ...e.added].map((it) => line('+', it.id, it)),
    ...e.removed.map((id) => line('-', id, titleCache.get(id))),
    '',
  ].join('\n');
}

export function editsSummary(pl) {
  const e = pl && pl.edits;
  if (!e || isLocalOnly(pl)) return ''; // 링크 없는 재생목록은 곡 전부가 내가 담은 곡 — 편집 요약이 무의미하다
  const plus = e.added.length + (e.head || []).length;
  if (!plus && !e.removed.length) return '';
  return `내 편집 +${plus} −${e.removed.length}`;
}

// 사이드바 썸네일/곡 수: 첫 곡 ID(thumb)와 총 곡 수(count)를 playlists.json에 캐시.
// 없는 항목만 백그라운드로 한 번 수집하고, 재생 시 전곡 수집 결과로 최신화된다.
let metaFetchInFlight = false;

export async function fetchMissingMeta() {
  if (metaFetchInFlight) return;
  metaFetchInFlight = true;
  try {
    const missing = allPlaylistRefs().filter((p) => !p.thumb && !isLocalOnly(p));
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
