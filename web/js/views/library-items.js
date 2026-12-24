// ── 보관함 항목 공용: 표지(재생목록 썸네일 · 폴더 콜라주+색), 폴더 색 메뉴, 재생목록 화면 열기, 보관함에 저장 ──
// 사이드바 트리·보관함 그리드·홈 화면이 같은 표지와 동작을 쓴다.
import { playlists, localPlaylist, persistAndRender, fetchMissingMeta } from '../core/playlists.js';
import { FOLDER_SVG, dotSvg } from '../ui/icons.js';
import { showToast } from '../ui/toast.js';
import { navigate } from './router.js';

// 폴더 색 — 어두운 배경 위에서 서로 잘 구분되는 8색(기본 = 색 없음)
export const FOLDER_COLORS = [
  { name: '빨강', value: '#f25f5c' },
  { name: '주황', value: '#f59e42' },
  { name: '노랑', value: '#e9c46a' },
  { name: '초록', value: '#52b788' },
  { name: '청록', value: '#2ec4b6' },
  { name: '파랑', value: '#4d96ff' },
  { name: '보라', value: '#9b5de5' },
  { name: '분홍', value: '#f15bb5' },
];

export const thumbUrl = (id) => `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;

// 폴더 안(하위 폴더 포함)에서 표지로 쓸 재생목록 썸네일을 앞에서부터 최대 n개
export function folderThumbs(folder, n = 4) {
  const out = [];
  const walk = (items) => {
    for (const it of items) {
      if (out.length >= n) return;
      if (it.type === 'folder') walk(it.items);
      else if (it.thumb && !out.includes(it.thumb)) out.push(it.thumb);
    }
  };
  walk(folder.items || []);
  return out;
}

export function countPlaylists(folder) {
  let n = 0;
  const walk = (items) => { for (const it of items) { if (it.type === 'folder') walk(it.items); else n++; } };
  walk(folder.items || []);
  return n;
}

function img(src) {
  const el = document.createElement('img');
  el.src = src;
  el.alt = '';
  el.loading = 'lazy';
  el.draggable = false; // 이미지 자체 드래그가 행/카드 드래그를 가로채지 않도록
  return el;
}

// 표지: 재생목록 = 첫 곡 썸네일, 폴더 = 하위 재생목록 썸네일 2×2 콜라주(1~3개면 한 장) + 폴더 색 테두리/바탕.
// cls는 크기별 클래스(사이드바: 'cover sm', 그리드: 'cover lg').
export function buildCover(item, cls) {
  const box = document.createElement('div');
  box.className = cls;
  if (item.type === 'folder') {
    box.classList.add('folder-cover');
    if (item.color) box.style.setProperty('--folder-color', item.color);
    const thumbs = folderThumbs(item);
    if (thumbs.length >= 4) {
      box.classList.add('collage');
      for (const t of thumbs) box.appendChild(img(thumbUrl(t)));
    } else if (thumbs.length > 0) {
      box.appendChild(img(thumbUrl(thumbs[0])));
    } else {
      box.classList.add('empty');
      box.innerHTML = FOLDER_SVG;
    }
    const badge = document.createElement('span');
    badge.className = 'folder-badge';
    badge.innerHTML = FOLDER_SVG;
    box.appendChild(badge);
  } else if (item.thumb) {
    box.appendChild(img(thumbUrl(item.thumb)));
  } else {
    box.classList.add('empty');
  }
  return box;
}

// 폴더 색 고르기 메뉴 항목 (우클릭 메뉴에 이어 붙인다)
export function folderColorEntries(folder) {
  const set = (value) => {
    if (value) folder.color = value;
    else delete folder.color;
    persistAndRender();
  };
  return [
    { svg: dotSvg(null), label: '색 없음', action: () => set(null), cls: folder.color ? '' : 'checked' },
    ...FOLDER_COLORS.map((c) => ({ svg: dotSvg(c.value), label: c.name, action: () => set(c.value), cls: folder.color === c.value ? 'checked' : '' })),
  ];
}

// 재생목록 화면 열기 — 저장 재생목록이든 검색·채널에서 본 유튜브 재생목록이든 같은 화면
export function openPlaylistPage(pl) {
  navigate('playlist', {
    listId: pl.listId,
    name: pl.name || pl.title || '',
    thumb: pl.thumb || pl.firstVideoId || '',
    author: pl.author || '',
    channelId: pl.channelId || '',
    count: pl.count != null ? pl.count : null,
    local: !!localPlaylist(pl.listId),
  });
}

// 유튜브 믹스(RD…)는 재생목록 페이지가 없어 다시 불러올 수 없다 — 저장 불가
export const canSaveList = (listId) => !!listId && !/^(RD|local-)/.test(listId); // 자동 믹스·지운 앱 전용 재생목록은 저장할 원본이 없다

// 검색·채널에서 찾은 재생목록을 보관함 맨 아래에 저장(링크만) — 이미 있으면 알리기만
export function savePlaylistToLibrary(p) {
  if (!canSaveList(p.listId)) return showToast('유튜브 자동 믹스는 보관함에 저장할 수 없습니다');
  if (localPlaylist(p.listId)) return showToast('이미 보관함에 있는 재생목록입니다');
  const item = {
    type: 'playlist',
    name: p.title || p.name || p.listId,
    url: 'https://www.youtube.com/playlist?list=' + p.listId,
    listId: p.listId,
  };
  // thumb는 영상 id만 저장한다(검색 결과의 thumb는 이미지 주소라 쓰지 않음)
  const vid = p.firstVideoId || (/^[\w-]{11}$/.test(p.thumb || '') ? p.thumb : '');
  if (vid) item.thumb = vid;
  if (p.count != null) item.count = p.count;
  playlists.push(item);
  persistAndRender();
  fetchMissingMeta();
  showToast(`"${item.name}"을(를) 보관함에 저장했습니다`);
  return item;
}

// 폴더를 화면 기록(보관함 경로)에 담을 때 쓰는 임시 id — 객체 자체에 저장하지 않는다(playlists.json 오염 방지)
const folderIds = new WeakMap();
let nextFolderId = 1;
export function folderId(folder) {
  if (!folderIds.has(folder)) folderIds.set(folder, nextFolderId++);
  return folderIds.get(folder);
}

export function findFolderById(id, arr = playlists, trail = []) {
  for (const it of arr) {
    if (it.type !== 'folder') continue;
    if (folderIds.get(it) === id) return { folder: it, trail: [...trail, it] };
    const found = findFolderById(id, it.items, [...trail, it]);
    if (found) return found;
  }
  return null;
}

export function openFolderPage(folder) {
  navigate('library', folder ? { folder: folderId(folder) } : {});
}
