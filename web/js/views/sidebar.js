// ── 사이드바: 저장한 재생목록·폴더 목록 (+ 로그인 시 계정 재생목록 섹션), 인라인 수정, 우클릭 메뉴, 추가 입력란 ──
// 행 클릭은 곡 구성 보기(browse), 재생은 행의 재생/셔플 버튼·우클릭 메뉴로.
import { on } from '../core/events.js';
import { extractListId } from '../core/util.js';
import { playlists, findLocation, removeItem, persistAndRender, fetchMissingMeta, editsSummary, allPlaylistRefs, isLocalOnly, newLocalListId, linkYouTubePlaylist } from '../core/playlists.js';
import { activeListId, activeSources, activeFolder, playPlaylist, playFolder } from '../core/sources.js';
import { accountState, accountPlaylists, accountLoading, refreshAccountPlaylists, doLogout } from '../core/account.js';
import { syncAddForm, layout, applyLayout } from '../core/layout.js';
import { saveSettings } from '../core/settings.js';
import { PENCIL_SVG, TRASH_SVG, FOLDER_SVG, FOLDER_OPEN_SVG, SHUFFLE_SVG, PLAY_SVG, PLUS_SVG, PERSON_SVG, REFRESH_SVG, LOGOUT_SVG, LIST_PLUS_SVG, INFO_SVG, LIST_SVG, PALETTE_SVG, OPEN_SVG } from '../ui/icons.js';
import { iconButton } from '../ui/dom.js';
import { openCtxMenu } from '../ui/ctx-menu.js';
import { showToast } from '../ui/toast.js';
import { makeDraggable, makeDropTarget } from './sidebar-dnd.js';
import { openPlaylistPage, openFolderPage, buildCover, folderColorEntries, countPlaylists } from './library-items.js';
import { openPlaylistDetail } from './playlist-detail.js';

const nameInput = document.getElementById('name-input');
const urlInput = document.getElementById('url-input');
const formError = document.getElementById('form-error');
export const listEl = document.getElementById('playlist-list');
let editingItem = null; // 사이드바에서 이름/링크 수정 중인 항목
let accountOpen = false; // 앱을 켜거나 로그인한 직후에는 계정 폴더를 접어 둔다 (로컬 목록이 먼저 보이게)

export function setEditingItem(item) { editingItem = item; }

// 다른 화면(재생목록 화면의 ⋯ 메뉴, 보관함 그리드)에서 이름·링크 수정을 부르면 사이드바를 펼쳐 그 자리에서 고친다
// 사이드바를 펼치고, item이 들어 있는 폴더들을 모두 열어 그 행이 트리에 보이게 한다
function revealInSidebar(item) {
  if (layout.sidebarCollapsed || layout.sidebarRail) {
    layout.sidebarCollapsed = false;
    layout.sidebarRail = false;
    applyLayout();
    saveSettings();
  }
  let loc = findLocation(item);
  while (loc && loc.folder) {
    loc.folder.open = true;
    loc = findLocation(loc.folder);
  }
}

export function editPlaylistInSidebar(item) {
  revealInSidebar(item);
  editingItem = item;
  renderList();
  const row = listEl.querySelector('.pl-edit-form');
  if (row) row.scrollIntoView({ block: 'nearest' });
}

// 폴더 색 고르기 — 같은 자리에 두 번째 메뉴로
function openColorMenu(folder, x, y) {
  setTimeout(() => openCtxMenu(x, y, folderColorEntries(folder)), 0);
}

// 다른 화면(보관함 그리드)도 같은 폴더/재생목록 메뉴를 쓴다
export function folderMenuEntries(folder, x, y) {
  return [
    { svg: OPEN_SVG, label: '열기', action: () => openFolderPage(folder) },
    { svg: PLAY_SVG, label: '폴더 전체 재생', action: () => playFolder(folder, false) },
    { svg: SHUFFLE_SVG, label: '폴더 전체 셔플 재생', action: () => playFolder(folder, true) },
    '-',
    { svg: LIST_PLUS_SVG, label: '이 폴더 안에 새 재생목록', action: () => { folder.open = true; createPlaylistAt(folder.items); } },
    { svg: PLUS_SVG, label: '이 폴더 안에 새 폴더', action: () => { folder.open = true; createFolder(folder.items); } },
    '-',
    { svg: PALETTE_SVG, label: '폴더 색…', action: () => openColorMenu(folder, x, y) },
    { svg: PENCIL_SVG, label: '폴더 이름 수정', action: () => editPlaylistInSidebar(folder) },
    { svg: TRASH_SVG, label: '폴더 삭제 (항목은 밖으로 이동)', action: () => removeFolder(folder) },
  ];
}

export function playlistMenuEntries(pl) {
  const entries = [
    { svg: LIST_SVG, label: '열기', action: () => openPlaylistPage(pl) },
    { svg: PLAY_SVG, label: '재생', action: () => playPlaylist(pl.listId, false) },
    { svg: SHUFFLE_SVG, label: '셔플 재생', action: () => playPlaylist(pl.listId, true) },
  ];
  if (!pl.account) {
    entries.push(
      '-',
      { svg: LIST_PLUS_SVG, label: '바로 아래에 새 재생목록', action: () => { const loc = findLocation(pl); createPlaylistAt(loc.arr, loc.index + 1); } },
      { svg: FOLDER_SVG, label: '같은 위치에 새 폴더', action: () => { const loc = findLocation(pl); createFolder(loc.arr, loc.index + 1); } },
      '-',
      { svg: INFO_SVG, label: '세부 정보 (내 편집 · 가사 용량)', action: () => openPlaylistDetail(pl) },
      { svg: PENCIL_SVG, label: isLocalOnly(pl) && !pl.liked ? '이름 수정 · 유튜브 재생목록 합치기…' : '이름/링크 수정', action: () => editPlaylistInSidebar(pl) },
      { svg: TRASH_SVG, label: '삭제', action: () => { removeItem(pl); persistAndRender(); } }
    );
  }
  return entries;
}

function removeFolder(folder) {
  const loc = findLocation(folder);
  if (!loc) return;
  loc.arr.splice(loc.index, 1, ...folder.items); // 폴더 자리를 안의 항목들로 대체
  persistAndRender();
}

// 새 폴더를 arr의 index 자리(생략 시 맨 뒤)에 만들고 바로 이름 입력으로 들어간다
export function createFolder(arr, index) {
  const folder = { type: 'folder', name: '새 폴더', open: true, items: [] };
  arr.splice(index == null ? arr.length : index, 0, folder);
  revealInSidebar(folder);
  editingItem = folder;
  persistAndRender();
}

// 새 재생목록을 arr의 index 자리(생략 시 맨 뒤)에 — 우클릭한 위치에 바로 이름·링크 입력란을 연다(예전엔 늘 맨 위 목록 끝에 생겼다).
// 링크는 선택: 비워 두면 앱 안에서만 쓰는 재생목록(local-…)이 되고, 나중에 링크를 넣으면 그 유튜브 재생목록을 합친다.
// 저장하기 전까지는 자리만 있고, 취소하면 자리째 지운다.
let newPlaylistItem = null;
export function createPlaylistAt(arr, index) {
  if (newPlaylistItem) removeItem(newPlaylistItem); // 입력 중이던 다른 새 자리는 버린다
  const pl = { type: 'playlist', name: '', url: '', listId: '' };
  arr.splice(index == null ? arr.length : index, 0, pl);
  newPlaylistItem = pl;
  revealInSidebar(pl);
  editingItem = pl;
  renderList();
  const row = listEl.querySelector('.pl-edit-form');
  if (row) row.scrollIntoView({ block: 'nearest' });
}

function buildAccountHeaderRow() {
  const li = document.createElement('li');
  li.classList.add('folder-row', 'account-head');
  const icon = document.createElement('span');
  icon.className = 'pl-folder-icon account-icon';
  if (accountState.photo) {
    const img = document.createElement('img');
    img.src = accountState.photo;
    img.alt = '';
    img.draggable = false;
    icon.appendChild(img);
  } else {
    icon.innerHTML = PERSON_SVG;
  }
  const meta = document.createElement('div');
  meta.className = 'pl-meta';
  const name = document.createElement('span');
  name.className = 'pl-name';
  name.textContent = '내 YouTube 플레이리스트';
  const sub = document.createElement('span');
  sub.className = 'pl-sub';
  sub.textContent = `${accountState.name || '계정'} · ${accountPlaylists.length}개`;
  meta.append(name, sub);
  const refreshBtn = iconButton(REFRESH_SVG, '계정 재생목록 새로고침', refreshAccountPlaylists);
  li.append(icon, meta, refreshBtn);
  li.style.cursor = 'pointer';
  li.title = '클릭하여 접기/펼치기 — 구글 계정의 재생목록입니다';
  li.onclick = () => {
    accountOpen = !accountOpen;
    renderList();
  };
  li.oncontextmenu = (e) => {
    e.preventDefault();
    e.stopPropagation();
    openCtxMenu(e.clientX, e.clientY, [
      { svg: REFRESH_SVG, label: '새로고침', action: refreshAccountPlaylists },
      { svg: LOGOUT_SVG, label: '로그아웃', action: doLogout },
    ]);
  };
  return li;
}

// 이름(+재생목록이면 링크) 인라인 수정 폼
function buildEditForm(item) {
  const form = document.createElement('form');
  form.className = 'pl-edit-form';
  const nameIn = document.createElement('input');
  nameIn.value = item.name;
  nameIn.placeholder = item.type === 'folder' ? '폴더 이름' : '플레이리스트 이름';
  form.appendChild(nameIn);
  let urlIn = null;
  const linkOptional = item.type === 'playlist' && (item === newPlaylistItem || isLocalOnly(item));
  if (item.type === 'playlist' && !item.liked) { // 좋아요한 곡에는 유튜브 재생목록을 합치지 않는다
    urlIn = document.createElement('input');
    urlIn.value = item.url || '';
    urlIn.placeholder = linkOptional ? '유튜브 재생목록 링크 (선택 — 넣으면 그 재생목록 곡을 합칩니다)' : '유튜브 재생목록 링크';
    form.appendChild(urlIn);
  }
  const err = document.createElement('p');
  err.className = 'error';
  err.hidden = true;
  const buttons = document.createElement('div');
  buttons.className = 'pl-edit-buttons';
  const saveBtn = document.createElement('button');
  saveBtn.type = 'submit';
  saveBtn.textContent = '저장';
  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.textContent = '취소';
  cancelBtn.onclick = () => {
    if (item === newPlaylistItem) { removeItem(item); newPlaylistItem = null; }
    editingItem = null;
    renderList();
  };
  buttons.append(saveBtn, cancelBtn);
  form.append(buttons, err);
  form.onsubmit = (e) => {
    e.preventDefault();
    const name = nameIn.value.trim();
    if (!name) {
      err.textContent = '이름을 입력하세요';
      err.hidden = false;
      return;
    }
    let merged = 0;
    const wasNew = item === newPlaylistItem;
    if (urlIn) {
      const url = urlIn.value.trim();
      const listId = url ? extractListId(url) : null;
      if (!url && linkOptional) {
        // 링크 없이 — 앱 안에서만 쓰는 재생목록
        if (!item.listId) { item.listId = newLocalListId(); item.count = 0; }
      } else if (!listId) {
        err.textContent = url ? '유효한 재생목록 링크가 아닙니다 (list= 파라미터 필요)' : '유튜브 재생목록 링크를 입력하세요';
        err.hidden = false;
        return;
      } else if (isLocalOnly(item)) {
        if (allPlaylistRefs().some((p) => p !== item && p.listId === listId)) {
          err.textContent = '이 유튜브 재생목록은 이미 보관함에 있습니다';
          err.hidden = false;
          return;
        }
        merged = ((item.edits && item.edits.added) || []).length;
        linkYouTubePlaylist(item, url, listId); // 담아 둔 곡은 앞에, 유튜브 재생목록 곡은 그 뒤에
      } else {
        if (item.listId !== listId) {
          // 다른 재생목록으로 바뀌면 썸네일/곡 수 다시 수집
          delete item.thumb;
          delete item.count;
        }
        item.url = url;
        item.listId = listId;
      }
    }
    item.name = name;
    if (item === newPlaylistItem) newPlaylistItem = null;
    editingItem = null;
    persistAndRender();
    fetchMissingMeta();
    if (merged) showToast(`유튜브 재생목록을 합쳤습니다 — 담아 둔 ${merged}곡이 앞에 옵니다`);
    else if (wasNew && isLocalOnly(item)) showToast('재생목록을 만들었습니다 — 곡 메뉴의 "재생목록에 추가"로 담으세요');
  };
  return form;
}

function buildPlaylistRow(pl, depth) {
  const li = document.createElement('li');
  li.classList.add('playlist-row');
  if (depth) li.style.marginLeft = depth * 24 + 'px';
  if (pl.listId === activeListId || (activeFolder && activeSources.includes(pl.listId))) li.classList.add('active');
  if (editingItem === pl) {
    li.appendChild(buildEditForm(pl));
    return li;
  }
  if (!pl.account) {
    // 계정 재생목록은 유튜브 계정이 원본이라 드래그 정리/수정/삭제 대상이 아니다
    makeDraggable(li, pl);
    makeDropTarget(li, pl);
  }

  // 첫 곡 썸네일 (fetchMissingMeta가 채우기 전에는 빈 타일)
  const thumb = buildCover(pl, 'pl-thumb');

  const meta = document.createElement('div');
  meta.className = 'pl-meta';
  const name = document.createElement('span');
  name.className = 'pl-name';
  name.textContent = pl.name;
  name.title = pl.url;
  const sub = document.createElement('span');
  sub.className = 'pl-sub';
  sub.textContent = (pl.count != null ? `${pl.liked ? '좋아요' : '재생목록'} · ${pl.count}곡` : '재생목록') + (editsSummary(pl) ? ' · 내 편집' : '');
  meta.append(name, sub);

  // 행 클릭은 곡 구성 보기이므로, 바로 재생하는 버튼을 따로 둔다 (중앙을 최소화한 상태에서도 재생 가능)
  const playBtn = iconButton(PLAY_SVG, '재생', () => playPlaylist(pl.listId, false));
  playBtn.classList.add('pl-play'); // 레일 상태에서 썸네일 위에 겹쳐 보여줄 버튼
  const shuffleBtn = iconButton(SHUFFLE_SVG, '셔플 재생', () => playPlaylist(pl.listId, true));
  li.append(thumb, meta, playBtn, shuffleBtn);
  if (!pl.account) {
    const editBtn = iconButton(PENCIL_SVG, isLocalOnly(pl) && !pl.liked ? '이름 수정 · 유튜브 재생목록 합치기' : '이름/링크 수정', () => {
      editingItem = pl;
      renderList();
    });
    li.append(editBtn);
    if (!pl.liked) { // 좋아요한 곡은 실수로 지우지 않게 행 버튼에서 빼고 우클릭 메뉴로만
      const deleteBtn = iconButton(TRASH_SVG, '삭제', () => {
        removeItem(pl);
        persistAndRender();
      });
      li.append(deleteBtn);
    }
  }
  li.title = `${pl.name} — 클릭하여 열기 · 우클릭으로 더 보기`; // 레일에서는 이름이 안 보인다
  li.onclick = () => openPlaylistPage(pl); // 바로 재생하지 않고 재생목록 화면을 연다 — 재생은 그 화면이나 행의 버튼으로
  li.oncontextmenu = (e) => {
    e.preventDefault();
    e.stopPropagation();
    const entries = playlistMenuEntries(pl);
    openCtxMenu(e.clientX, e.clientY, entries);
  };
  return li;
}

function buildFolderRow(folder, depth) {
  const li = document.createElement('li');
  li.classList.add('folder-row');
  if (depth) li.style.marginLeft = depth * 24 + 'px';
  if (editingItem === folder) {
    li.appendChild(buildEditForm(folder));
    return li;
  }
  makeDraggable(li, folder);
  makeDropTarget(li, folder);

  // 열림/닫힘은 폴더 아이콘 모양으로 표현 (별도 caret 컬럼을 두면 재생목록 행과 정렬이 어긋난다)
  const icon = buildCover(folder, 'pl-thumb');
  const badge = icon.querySelector('.folder-badge');
  if (badge) badge.innerHTML = folder.open ? FOLDER_OPEN_SVG : FOLDER_SVG;
  if (folder.color) li.style.setProperty('--folder-color', folder.color);

  const meta = document.createElement('div');
  meta.className = 'pl-meta';
  const name = document.createElement('span');
  name.className = 'pl-name';
  name.textContent = folder.name;
  const sub = document.createElement('span');
  sub.className = 'pl-sub';
  sub.textContent = `폴더 · 재생목록 ${countPlaylists(folder)}개`;
  meta.append(name, sub);

  const editBtn = iconButton(PENCIL_SVG, '폴더 이름 수정', () => {
    editingItem = folder;
    renderList();
  });
  const deleteBtn = iconButton(TRASH_SVG, '폴더 삭제 (안의 항목은 한 단계 밖으로 이동)', () => removeFolder(folder));

  if (folder === activeFolder) li.classList.add('active');
  // 폴더 재생: 안의 재생목록(하위 폴더 포함) 전부를 한 대기열로
  const playBtn = iconButton(PLAY_SVG, '폴더 전체 재생', () => playFolder(folder, false));
  const shuffleBtn = iconButton(SHUFFLE_SVG, '폴더 전체 셔플 재생', () => playFolder(folder, true));
  li.append(icon, meta, playBtn, shuffleBtn, editBtn, deleteBtn);
  li.style.cursor = 'pointer';
  li.title = '클릭하여 접기/펼치기 · 두 번 클릭하면 보관함에서 열기 · 우클릭으로 더 보기 · 재생목록이나 폴더를 여기로 드래그하면 폴더 안에 들어갑니다';
  li.onclick = () => {
    folder.open = !folder.open;
    persistAndRender();
  };
  li.ondblclick = (e) => { e.stopPropagation(); openFolderPage(folder); };
  li.oncontextmenu = (e) => {
    e.preventDefault();
    e.stopPropagation();
    openCtxMenu(e.clientX, e.clientY, folderMenuEntries(folder, e.clientX, e.clientY));
  };
  return li;
}

function buildEmptyFolderHint(folder, depth) {
  const li = document.createElement('li');
  li.className = 'folder-empty';
  li.style.marginLeft = depth * 24 + 'px';
  li.textContent = '비어 있음 — 재생목록을 여기로 드래그';
  makeDropTarget(li, folder, true);
  return li;
}

export function renderList() {
  listEl.innerHTML = '';
  syncAddForm(); // 목록이 비면 추가 입력란을 펼친다
  // 로그인 시: 계정 재생목록 섹션을 로컬(게스트) 목록 위에 표시 — 로컬 목록은 그대로 유지된다
  if (accountState.loggedIn) {
    listEl.appendChild(buildAccountHeaderRow());
    if (accountOpen) {
      if (accountPlaylists.length === 0) {
        const hint = document.createElement('li');
        hint.className = 'folder-empty';
        hint.style.marginLeft = '24px';
        hint.textContent = accountLoading ? '계정 재생목록 불러오는 중…' : '계정에 재생목록이 없습니다';
        listEl.appendChild(hint);
      } else {
        for (const pl of accountPlaylists) listEl.appendChild(buildPlaylistRow(pl, 1));
      }
    }
    const sep = document.createElement('li');
    sep.className = 'list-sep';
    listEl.appendChild(sep);
  }
  const renderInto = (items, depth) => {
    for (const item of items) {
      if (item.type === 'folder') {
        listEl.appendChild(buildFolderRow(item, depth));
        if (item.open) {
          if (item.items.length === 0) listEl.appendChild(buildEmptyFolderHint(item, depth + 1));
          else renderInto(item.items, depth + 1);
        }
      } else {
        listEl.appendChild(buildPlaylistRow(item, depth));
      }
    }
  };
  renderInto(playlists, 0);
  // 수정 폼이 열렸으면 이름 입력창에 바로 포커스
  const focusIn = listEl.querySelector('.pl-edit-form input');
  if (focusIn) {
    focusIn.focus();
    focusIn.select();
  }
}

function showError(message) {
  formError.textContent = message;
  formError.hidden = !message;
}

export function initSidebar() {
  on('library', renderList);

  // 목록 빈 공간 우클릭 → 최상위에 새 폴더·새 재생목록
  listEl.addEventListener('contextmenu', (e) => {
    if (e.target !== listEl) return;
    e.preventDefault();
    e.stopPropagation();
    openCtxMenu(e.clientX, e.clientY, [
      { svg: LIST_PLUS_SVG, label: '새 재생목록', action: () => createPlaylistAt(playlists) },
      { svg: PLUS_SVG, label: '새 폴더', action: () => createFolder(playlists) },
    ]);
  });

  document.getElementById('add-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const name = nameInput.value.trim();
    const url = urlInput.value.trim();
    if (!name) return showError('플레이리스트 이름을 입력하세요');
    const listId = url ? extractListId(url) : newLocalListId(); // 링크는 선택 — 없으면 앱 안에서만 쓰는 재생목록
    if (!listId) return showError('유효한 재생목록 링크가 아닙니다 (list= 파라미터 필요)');
    showError('');
    playlists.push(url ? { type: 'playlist', name, url, listId } : { type: 'playlist', name, listId, count: 0 });
    await window.store.save(playlists);
    nameInput.value = '';
    urlInput.value = '';
    renderList();
    fetchMissingMeta();
  });

  document.getElementById('new-folder-btn').addEventListener('click', () => createFolder(playlists));

  document.getElementById('play-now-btn').addEventListener('click', () => {
    const listId = extractListId(urlInput.value.trim());
    if (!listId) return showError('유효한 재생목록 링크가 아닙니다 (list= 파라미터 필요)');
    showError('');
    playPlaylist(listId, false);
  });
}
