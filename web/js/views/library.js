// ── 보관함 화면: 저장한 재생목록·폴더를 카드 그리드로. 폴더를 누르면 그 안으로 들어가고(경로 표시), 재생목록은 재생목록 화면 ──
// 카드를 폴더 카드나 경로(상위 폴더) 위로 끌어 놓으면 그 폴더로 옮긴다. 순서 바꾸기는 사이드바 트리에서.
import { on } from '../core/events.js';
import { playlists } from '../core/playlists.js';
import { playPlaylist, playFolder, activeListId, activeFolder, activeSources } from '../core/sources.js';
import { accountState, accountPlaylists } from '../core/account.js';
import { PLAY_SVG } from '../ui/icons.js';
import { openCtxMenu } from '../ui/ctx-menu.js';
import { registerPage, currentRoute } from './router.js';
import { buildCover, openPlaylistPage, openFolderPage, findFolderById, folderId, countPlaylists } from './library-items.js';
import { folderMenuEntries, playlistMenuEntries, createFolder, createPlaylistAt } from './sidebar.js';
import { makeDraggable, makeDropTarget, makeRootDropTarget } from './sidebar-dnd.js';

const grid = document.getElementById('library-grid');
const crumbs = document.getElementById('library-crumbs');
const titleEl = document.getElementById('library-title');
const subEl = document.getElementById('library-sub');
const emptyEl = document.getElementById('library-empty');
const playBtn = document.getElementById('library-play');
const shuffleBtn = document.getElementById('library-shuffle');
let current = null; // 지금 보는 폴더 (null = 최상위)

// 카드 하나 — 보관함·홈 화면 공용
export function buildCard(item, opts = {}) {
  const card = document.createElement('div');
  card.className = 'card';
  const isFolder = item.type === 'folder';
  if (isFolder && item.color) card.style.setProperty('--folder-color', item.color);
  const playing = isFolder ? item === activeFolder : (item.listId === activeListId || (activeFolder && activeSources.includes(item.listId)));
  card.classList.toggle('playing', !!playing);
  const cover = buildCover(item, 'cover lg');
  const play = document.createElement('button');
  play.className = 'card-play';
  play.title = isFolder ? '폴더 전체 재생' : '재생';
  play.innerHTML = PLAY_SVG;
  play.onclick = (e) => {
    e.stopPropagation();
    if (isFolder) playFolder(item, false);
    else playPlaylist(item.listId, false);
  };
  cover.appendChild(play);
  const name = document.createElement('div');
  name.className = 'card-title';
  name.textContent = item.name;
  name.title = item.name;
  const sub = document.createElement('div');
  sub.className = 'card-sub';
  sub.textContent = opts.sub || (isFolder ? `폴더 · 재생목록 ${countPlaylists(item)}개` : item.account ? '내 YouTube 재생목록' : item.count != null ? `재생목록 · ${item.count}곡` : '재생목록');
  card.append(cover, name, sub);
  card.onclick = () => (isFolder ? openFolderPage(item) : openPlaylistPage(item));
  card.oncontextmenu = (e) => {
    e.preventDefault();
    e.stopPropagation();
    openCtxMenu(e.clientX, e.clientY, isFolder ? folderMenuEntries(item, e.clientX, e.clientY) : playlistMenuEntries(item));
  };
  if (!item.account && opts.draggable !== false) {
    makeDraggable(card, item);
    if (isFolder) makeDropTarget(card, item, true);
  }
  return card;
}

function crumb(label, folder) {
  const btn = document.createElement('button');
  btn.className = 'crumb';
  btn.textContent = label;
  btn.onclick = () => openFolderPage(folder);
  if (folder) makeDropTarget(btn, folder, true);
  else makeRootDropTarget(btn);
  return btn;
}

function render() {
  const items = current ? current.items : playlists;
  // 경로: 보관함 › 폴더 › 하위 폴더 (각 단계로 이동·끌어 놓기)
  crumbs.innerHTML = '';
  if (current) {
    const found = findFolderById(folderId(current));
    const trail = found ? found.trail : [current];
    crumbs.appendChild(crumb('보관함', null));
    for (const f of trail.slice(0, -1)) {
      crumbs.appendChild(document.createTextNode(' › '));
      crumbs.appendChild(crumb(f.name, f));
    }
  }
  crumbs.hidden = !current;
  titleEl.textContent = current ? current.name : '보관함';
  titleEl.style.setProperty('--folder-color', (current && current.color) || '');
  titleEl.classList.toggle('tinted', !!(current && current.color));
  const nFolders = items.filter((it) => it.type === 'folder').length;
  const nLists = items.length - nFolders;
  subEl.textContent = [nFolders ? `폴더 ${nFolders}개` : '', nLists ? `재생목록 ${nLists}개` : ''].filter(Boolean).join(' · ') || '비어 있음';
  playBtn.hidden = !current || countPlaylists(current) === 0;
  shuffleBtn.hidden = playBtn.hidden;

  grid.innerHTML = '';
  for (const it of items) {
    if (it.type === 'playlist' && !it.listId) continue; // 사이드바에서 입력 중인 새 자리
    grid.appendChild(buildCard(it));
  }
  // 최상위에서는 로그인한 계정의 유튜브 재생목록도 따로 보여 준다
  if (!current && accountState.loggedIn && accountPlaylists.length) {
    const head = document.createElement('h3');
    head.className = 'grid-section';
    head.textContent = '내 YouTube 재생목록';
    grid.appendChild(head);
    for (const pl of accountPlaylists) grid.appendChild(buildCard(pl));
  }
  emptyEl.hidden = items.length > 0;
  emptyEl.textContent = current
    ? '빈 폴더입니다 — 재생목록 카드나 사이드바의 재생목록을 여기로 끌어 오세요'
    : '아직 저장한 재생목록이 없습니다 — "재생목록 추가"로 유튜브 재생목록 링크를 저장하거나, 검색에서 재생목록을 찾아 저장해 보세요';
}

function show(params) {
  const found = params.folder ? findFolderById(params.folder) : null;
  current = found ? found.folder : null;
  render();
}

export function initLibrary() {
  registerPage('library', show);
  on('library', () => {
    if (currentRoute().name !== 'library') return;
    // 지금 보는 폴더가 지워졌으면 최상위로
    if (current && !findFolderById(folderId(current))) current = null;
    render();
  });
  playBtn.addEventListener('click', () => current && playFolder(current, false));
  shuffleBtn.addEventListener('click', () => current && playFolder(current, true));
  document.getElementById('library-new-folder').addEventListener('click', () => createFolder(current ? current.items : playlists));
  document.getElementById('library-add').addEventListener('click', () => createPlaylistAt(current ? current.items : playlists));
}
