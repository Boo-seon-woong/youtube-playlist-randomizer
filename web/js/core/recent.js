// ── 최근 재생: 재생한 재생목록·폴더를 최근 순으로 기억(홈 화면 '최근 재생'). settings.json의 recent에 저장 ──
// 재생목록 = { kind:'playlist', listId, name, thumb }, 폴더 = { kind:'folder', name, path:[상위 폴더 이름…, 폴더 이름] }
import { on } from './events.js';
import { activeListId, activeFolder, activePlaylistName, activePlaylistThumb, renameSource } from './sources.js';
import { findLocation, localPlaylist } from './playlists.js';
import { saveSettings } from './settings.js';

const MAX_RECENT = 12;
export let recent = [];

export function restoreRecent(saved) {
  recent = Array.isArray(saved) ? saved.filter((r) => r && (r.listId || (r.kind === 'folder' && Array.isArray(r.path)))).slice(0, MAX_RECENT) : [];
}

function folderPath(folder) {
  const path = [folder.name];
  let loc = findLocation(folder);
  while (loc && loc.folder) {
    path.unshift(loc.folder.name);
    loc = findLocation(loc.folder);
  }
  return path;
}

function record() {
  let entry = null;
  if (activeFolder) {
    entry = { kind: 'folder', name: activeFolder.name, path: folderPath(activeFolder) };
  } else if (activeListId) {
    const local = localPlaylist(activeListId);
    entry = { kind: 'playlist', listId: activeListId, name: (local && local.name) || activePlaylistName || activeListId, thumb: (local && local.thumb) || activePlaylistThumb || '' };
  }
  if (!entry) return;
  const key = (r) => (r.kind === 'folder' ? 'f:' + r.path.join('/') : 'p:' + r.listId);
  recent = [entry, ...recent.filter((r) => key(r) !== key(entry))].slice(0, MAX_RECENT);
  saveSettings();
}

export function initRecent() {
  on('sources', record);
  // 링크 없는 재생목록에 유튜브 재생목록을 합치면 키가 바뀐다 — 최근 재생 항목도 따라간다
  on('playlist:relinked', (oldId, newId) => {
    renameSource(oldId, newId); // 지금 재생 중인 재생목록 표시·곡 출처도
    let changed = false;
    for (const r of recent) if (r.listId === oldId) { r.listId = newId; changed = true; }
    if (changed) saveSettings();
  });
}
