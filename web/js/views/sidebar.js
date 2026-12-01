// ── 사이드바: 저장한 재생목록·폴더 목록 (+ 로그인 시 계정 재생목록 섹션), 인라인 수정, 우클릭 메뉴, 추가 입력란 ──
// 행 클릭은 곡 구성 보기(browse), 재생은 행의 재생/셔플 버튼·우클릭 메뉴로.
import { on } from '../core/events.js';
import { extractListId } from '../core/util.js';
import { playlists, findLocation, removeItem, persistAndRender, fetchMissingMeta, editsSummary } from '../core/playlists.js';
import { activeListId, activeSources, activeFolder, playPlaylist, playFolder } from '../core/sources.js';
import { accountState, accountPlaylists, accountLoading, refreshAccountPlaylists, doLogout } from '../core/account.js';
import { syncAddForm } from '../core/layout.js';
import { PENCIL_SVG, TRASH_SVG, FOLDER_SVG, FOLDER_OPEN_SVG, SHUFFLE_SVG, PLAY_SVG, PLUS_SVG, PERSON_SVG, REFRESH_SVG, LOGOUT_SVG, LIST_PLUS_SVG, INFO_SVG, LIST_SVG } from '../ui/icons.js';
import { iconButton } from '../ui/dom.js';
import { openCtxMenu } from '../ui/ctx-menu.js';
import { makeDraggable, makeDropTarget } from './sidebar-dnd.js';
import { openBrowse } from './browse.js';
import { openPlaylistDetail } from './playlist-detail.js';

const nameInput = document.getElementById('name-input');
const urlInput = document.getElementById('url-input');
const formError = document.getElementById('form-error');
export const listEl = document.getElementById('playlist-list');
let editingItem = null; // 사이드바에서 이름/링크 수정 중인 항목
let accountOpen = false; // 앱을 켜거나 로그인한 직후에는 계정 폴더를 접어 둔다 (로컬 목록이 먼저 보이게)

export function setEditingItem(item) { editingItem = item; }

// 새 폴더를 arr의 index 자리(생략 시 맨 뒤)에 만들고 바로 이름 입력으로 들어간다
function createFolder(arr, index) {
  const folder = { type: 'folder', name: '새 폴더', open: true, items: [] };
  arr.splice(index == null ? arr.length : index, 0, folder);
  editingItem = folder;
  persistAndRender();
}

// 새 재생목록을 arr의 index 자리(생략 시 맨 뒤)에 — 우클릭한 위치에 바로 이름·링크 입력란을 연다(예전엔 늘 맨 위 목록 끝에 생겼다).
// 링크를 넣고 저장하기 전까지는 자리만 있고, 취소하면 자리째 지운다.
let newPlaylistItem = null;
function createPlaylistAt(arr, index) {
  if (newPlaylistItem) removeItem(newPlaylistItem); // 입력 중이던 다른 새 자리는 버린다
  const pl = { type: 'playlist', name: '', url: '', listId: '' };
  arr.splice(index == null ? arr.length : index, 0, pl);
  newPlaylistItem = pl;
  editingItem = pl;
  renderList();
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
  if (item.type === 'playlist') {
    urlIn = document.createElement('input');
    urlIn.value = item.url;
    urlIn.placeholder = '유튜브 재생목록 링크';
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
    if (urlIn) {
      const url = urlIn.value.trim();
      const listId = extractListId(url);
      if (!listId) {
        err.textContent = '유효한 재생목록 링크가 아닙니다 (list= 파라미터 필요)';
        err.hidden = false;
        return;
      }
      if (item.listId !== listId) {
        // 다른 재생목록으로 바뀌면 썸네일/곡 수 다시 수집
        delete item.thumb;
        delete item.count;
      }
      item.url = url;
      item.listId = listId;
    }
    item.name = name;
    if (item === newPlaylistItem) newPlaylistItem = null;
    editingItem = null;
    persistAndRender();
    fetchMissingMeta();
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
  let thumb;
  if (pl.thumb) {
    thumb = document.createElement('img');
    thumb.src = `https://i.ytimg.com/vi/${pl.thumb}/mqdefault.jpg`;
    thumb.loading = 'lazy';
    thumb.draggable = false; // 이미지 자체 드래그가 행 드래그를 가로채지 않도록
  } else {
    thumb = document.createElement('div');
  }
  thumb.className = 'pl-thumb';

  const meta = document.createElement('div');
  meta.className = 'pl-meta';
  const name = document.createElement('span');
  name.className = 'pl-name';
  name.textContent = pl.name;
  name.title = pl.url;
  const sub = document.createElement('span');
  sub.className = 'pl-sub';
  sub.textContent = (pl.count != null ? `재생목록 · ${pl.count}곡` : '재생목록') + (editsSummary(pl) ? ' · 내 편집' : '');
  meta.append(name, sub);

  // 행 클릭은 곡 구성 보기이므로, 바로 재생하는 버튼을 따로 둔다 (중앙을 최소화한 상태에서도 재생 가능)
  const playBtn = iconButton(PLAY_SVG, '재생', () => playPlaylist(pl.listId, false));
  playBtn.classList.add('pl-play'); // 레일 상태에서 썸네일 위에 겹쳐 보여줄 버튼
  const shuffleBtn = iconButton(SHUFFLE_SVG, '셔플 재생', () => playPlaylist(pl.listId, true));
  li.append(thumb, meta, playBtn, shuffleBtn);
  if (!pl.account) {
    const editBtn = iconButton(PENCIL_SVG, '이름/링크 수정', () => {
      editingItem = pl;
      renderList();
    });
    const deleteBtn = iconButton(TRASH_SVG, '삭제', () => {
      removeItem(pl);
      persistAndRender();
    });
    li.append(editBtn, deleteBtn);
  }
  li.title = `${pl.name} — 클릭하여 곡 구성 보기 · 우클릭으로 더 보기`; // 레일에서는 이름이 안 보인다
  li.onclick = () => openBrowse(pl); // 바로 재생하지 않고 중앙에 곡 구성만 표시 — 재생은 그 화면의 버튼으로
  li.oncontextmenu = (e) => {
    e.preventDefault();
    e.stopPropagation();
    const entries = [
      { svg: LIST_SVG, label: '곡 구성 보기', action: () => openBrowse(pl) },
      { svg: PLAY_SVG, label: '재생', action: () => playPlaylist(pl.listId, false) },
      { svg: SHUFFLE_SVG, label: '셔플 재생', action: () => playPlaylist(pl.listId, true) },
    ];
    if (!pl.account) {
      entries.push(
        '-',
        {
          svg: LIST_PLUS_SVG,
          label: '바로 아래에 새 재생목록',
          action: () => {
            const loc = findLocation(pl);
            createPlaylistAt(loc.arr, loc.index + 1);
          },
        },
        {
          svg: FOLDER_SVG,
          label: '같은 위치에 새 폴더',
          action: () => {
            const loc = findLocation(pl);
            createFolder(loc.arr, loc.index + 1);
          },
        },
        '-',
        { svg: INFO_SVG, label: '세부 정보 (내 편집 · 가사 용량)', action: () => openPlaylistDetail(pl) },
        { svg: PENCIL_SVG, label: '이름/링크 수정', action: () => { editingItem = pl; renderList(); } },
        { svg: TRASH_SVG, label: '삭제', action: () => { removeItem(pl); persistAndRender(); } }
      );
    }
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
  const icon = document.createElement('span');
  icon.className = 'pl-folder-icon';
  icon.innerHTML = folder.open ? FOLDER_OPEN_SVG : FOLDER_SVG;

  const meta = document.createElement('div');
  meta.className = 'pl-meta';
  const name = document.createElement('span');
  name.className = 'pl-name';
  name.textContent = folder.name;
  const sub = document.createElement('span');
  sub.className = 'pl-sub';
  sub.textContent = `폴더 · ${folder.items.length}개 항목`;
  meta.append(name, sub);

  const removeFolder = () => {
    const loc = findLocation(folder);
    loc.arr.splice(loc.index, 1, ...folder.items); // 폴더 자리를 안의 항목들로 대체
    persistAndRender();
  };

  const editBtn = iconButton(PENCIL_SVG, '폴더 이름 수정', () => {
    editingItem = folder;
    renderList();
  });
  const deleteBtn = iconButton(TRASH_SVG, '폴더 삭제 (안의 항목은 한 단계 밖으로 이동)', removeFolder);

  if (folder === activeFolder) li.classList.add('active');
  // 폴더 재생: 안의 재생목록(하위 폴더 포함) 전부를 한 대기열로
  const playBtn = iconButton(PLAY_SVG, '폴더 전체 재생', () => playFolder(folder, false));
  const shuffleBtn = iconButton(SHUFFLE_SVG, '폴더 전체 셔플 재생', () => playFolder(folder, true));
  li.append(icon, meta, playBtn, shuffleBtn, editBtn, deleteBtn);
  li.style.cursor = 'pointer';
  li.title = '클릭하여 접기/펼치기 · 우클릭으로 더 보기 · 재생목록이나 폴더를 여기로 드래그하면 폴더 안에 들어갑니다';
  li.onclick = () => {
    folder.open = !folder.open;
    persistAndRender();
  };
  li.oncontextmenu = (e) => {
    e.preventDefault();
    e.stopPropagation();
    openCtxMenu(e.clientX, e.clientY, [
      { svg: PLAY_SVG, label: '폴더 전체 재생', action: () => playFolder(folder, false) },
      { svg: SHUFFLE_SVG, label: '폴더 전체 셔플 재생', action: () => playFolder(folder, true) },
      '-',
      {
        svg: LIST_PLUS_SVG,
        label: '이 폴더 안에 새 재생목록',
        action: () => {
          folder.open = true;
          createPlaylistAt(folder.items);
        },
      },
      {
        svg: PLUS_SVG,
        label: '이 폴더 안에 새 폴더',
        action: () => {
          folder.open = true;
          createFolder(folder.items);
        },
      },
      '-',
      { svg: PENCIL_SVG, label: '폴더 이름 수정', action: () => { editingItem = folder; renderList(); } },
      { svg: TRASH_SVG, label: '폴더 삭제 (항목은 밖으로 이동)', action: removeFolder },
    ]);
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
    const listId = extractListId(url);
    if (!listId) return showError('유효한 재생목록 링크가 아닙니다 (list= 파라미터 필요)');
    showError('');
    playlists.push({ type: 'playlist', name, url, listId });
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
