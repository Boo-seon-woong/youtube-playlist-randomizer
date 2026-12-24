// ── 재생목록 화면: 저장한 재생목록이나 검색·채널에서 고른 유튜브 재생목록의 곡 목록. 재생은 버튼·곡 클릭으로 ──
// 재생 중인 대기열(셔플 순서 포함)을 덮어쓰지 않고 다른 재생목록을 살펴볼 수 있다.
// 곡 목록은 재생과 같은 스트리밍 수집(fetchFirst/fetchMore)으로 받아 도착하는 대로 이어 붙이고,
// 전곡을 받은 뒤 재생을 누르면 재수집 없이 그 목록으로 바로 대기열을 만든다.
import { on } from '../core/events.js';
import { cacheTitles } from '../core/tracks.js';
import { localPlaylist, dropRemoved, addedTail, withHead, fetchFirstPage, isLocalOnly, editsSummary, removeFromLocalPlaylist, removeItem, persistAndRender } from '../core/playlists.js';
import { playPlaylist, activeListId } from '../core/sources.js';
import { enqueueVideo, playVideoNow } from '../core/queue.js';
import { MINUS_SVG, PLUS_SVG, LIST_PLUS_SVG, INFO_SVG, PENCIL_SVG, TRASH_SVG, LINK_SVG, PERSON_SVG, QUEUE_ADD_SVG, PLAY_SVG } from '../ui/icons.js';
import { iconButton } from '../ui/dom.js';
import { showToast } from '../ui/toast.js';
import { openCtxMenu } from '../ui/ctx-menu.js';
import { registerPage, navigate } from './router.js';
import { openAddToPlaylistMenu, songMenuExtras } from './add-to-playlist.js';
import { openPlaylistDetail } from './playlist-detail.js';
import { savePlaylistToLibrary, canSaveList, thumbUrl } from './library-items.js';
import { editPlaylistInSidebar } from './sidebar.js';

export const browsePanel = document.getElementById('browse-panel');
const browseListEl = document.getElementById('browse-list');
const browseStatus = document.getElementById('browse-status');
const browseThumb = document.getElementById('browse-thumb');
const browseName = document.getElementById('browse-name');
const browseSub = document.getElementById('browse-sub');
const browseKicker = document.getElementById('browse-kicker');
const browseResetBtn = document.getElementById('browse-reset');
const browseSaveBtn = document.getElementById('browse-save');
let browse = null; // { listId, name, thumb, author, channelId, items, done, error }
let browseToken = 0;

function renderBrowseHead() {
  const local = localPlaylist(browse.listId);
  browseName.textContent = local ? local.name : browse.name;
  browseName.title = browseName.textContent;
  const n = browse.items.length;
  const edits = editsSummary(local);
  const localOnly = isLocalOnly(browse.listId);
  browseKicker.textContent = local ? (local.liked ? '내 보관함 · 좋아요' : localOnly ? '내 보관함 · 재생목록 (유튜브 링크 없음)' : '내 보관함 · 재생목록') : browse.author ? `유튜브 재생목록 · ${browse.author}` : '유튜브 재생목록';
  browseSub.textContent = browse.error ? '곡 목록을 불러오지 못했습니다 (비공개이거나 빈 재생목록)' : browse.done ? `${n}곡${edits ? ` · ${edits}` : ''}` : `${n}곡 불러오는 중…`;
  browseResetBtn.hidden = !(browse.done && edits); // 링크 없는 재생목록은 editsSummary가 비어 숨는다(누르면 곡이 전부 사라진다)
  browseSaveBtn.hidden = !!local || !canSaveList(browse.listId);
  const firstId = browse.items[0] ? browse.items[0].id : browse.thumb;
  browseThumb.hidden = !firstId;
  if (firstId) browseThumb.src = thumbUrl(firstId);
  const emptyLocal = localOnly && browse.done && n === 0;
  browseStatus.hidden = !(browse.error || (n === 0 && !browse.done) || emptyLocal);
  browseStatus.textContent = browse.error ? '곡 목록을 불러오지 못했습니다'
    : emptyLocal ? (local && local.liked ? '아직 좋아요한 곡이 없습니다 — 곡 메뉴나 하단 재생 바의 ♡로 담습니다'
      : '빈 재생목록입니다 — 검색에서 곡을 찾아 "재생목록에 추가"로 담거나, ⋯ 메뉴에서 유튜브 재생목록을 합치세요')
      : '불러오는 중…';
  browsePanel.classList.toggle('is-playing', browse.listId === activeListId);
}

function renumber() {
  Array.from(browseListEl.children).forEach((row, k) => { const idx = row.querySelector('.q-idx'); if (idx) idx.textContent = k + 1; });
}

// from 이후의 곡만 이어 붙인다 (배치마다 전체를 다시 그리지 않음)
function appendBrowseRows(from) {
  for (let i = from; i < browse.items.length; i++) {
    const it = browse.items[i];
    const li = document.createElement('li');
    const num = document.createElement('span');
    num.className = 'q-idx';
    num.textContent = i + 1;
    const thumb = document.createElement('img');
    thumb.className = 'q-thumb';
    thumb.src = thumbUrl(it.id);
    thumb.loading = 'lazy';
    thumb.draggable = false;
    const meta = document.createElement('div');
    meta.className = 'q-meta';
    const title = document.createElement('div');
    title.className = 'q-title';
    title.textContent = it.title || it.id;
    const author = document.createElement('div');
    author.className = 'q-author';
    author.textContent = it.author || '';
    meta.append(title, author);
    if (it.added && !isLocalOnly(browse.listId)) { // 링크 없는 재생목록은 전부 내가 담은 곡이라 표시하지 않는다
      const badge = document.createElement('span');
      badge.className = 'q-badge added';
      badge.textContent = '내가 더함';
      author.prepend(badge);
    }
    li.append(num, thumb, meta);
    const actions = document.createElement('div');
    actions.className = 'row-actions';
    actions.appendChild(iconButton(QUEUE_ADD_SVG, '대기열에 추가', () => enqueueVideo(it)));
    const addBtn = iconButton(LIST_PLUS_SVG, '다른 재생목록에 추가', () => openAddToPlaylistMenu(it, addBtn));
    actions.appendChild(addBtn);
    const local = localPlaylist(browse.listId);
    if (local) {
      // 내 편집(미러): 원본은 그대로 두고 이 앱에서만 뺀다 — 원본에 새로 생긴 곡은 계속 반영된다
      const listId = browse.listId;
      actions.appendChild(iconButton(MINUS_SVG, isLocalOnly(local) ? '이 재생목록에서 빼기' : '이 재생목록에서 빼기 (앱 안에서만 — 원본 유튜브 재생목록은 그대로)', () => {
        removeFromLocalPlaylist(local, it.id);
        if (browse && browse.listId === listId) {
          browse.items = browse.items.filter((x) => x.id !== it.id);
          li.remove();
          renumber();
          renderBrowseHead();
        }
        showToast(`"${local.name}"에서 뺐습니다`);
      }));
    }
    li.appendChild(actions);
    li.title = '클릭하면 이 곡부터 재생목록을 재생합니다';
    li.onclick = () => playFromBrowse(false, it.id);
    li.oncontextmenu = (e) => {
      e.preventDefault();
      e.stopPropagation();
      openCtxMenu(e.clientX, e.clientY, [
        { svg: PLAY_SVG, label: '여기부터 재생', action: () => playFromBrowse(false, it.id) },
        { svg: PLAY_SVG, label: '이 곡만 끼워 듣기 (끝나면 듣던 곡으로)', action: () => playVideoNow(it) },
        ...songMenuExtras(it).slice(0, 1),
        { svg: QUEUE_ADD_SVG, label: '대기열에 추가', action: () => enqueueVideo(it) },
        { svg: LIST_PLUS_SVG, label: '다른 재생목록에 추가…', action: () => openAddToPlaylistMenu(it, null, { x: e.clientX, y: e.clientY }) },
        ...songMenuExtras(it).slice(1),
      ]);
    };
    browseListEl.appendChild(li);
  }
}

async function openBrowse(params) {
  // 같은 재생목록으로 돌아온 경우(뒤로 가기 등) 이미 받은 목록을 그대로 보여 준다
  if (browse && browse.listId === params.listId && !browse.error) {
    renderBrowseHead();
    return;
  }
  const token = ++browseToken;
  const local = localPlaylist(params.listId);
  browse = {
    listId: params.listId,
    name: params.name || (local && local.name) || params.listId,
    thumb: params.thumb || (local && local.thumb),
    author: params.author || '',
    channelId: params.channelId || '',
    items: [],
    cont: null, // 다음 페이지 자리 — 덜 받은 채로 재생을 누르면 여기서부터 이어받는다
    done: false,
    error: false,
  };
  browseListEl.innerHTML = '';
  renderBrowseHead();
  let first = null;
  try {
    first = await fetchFirstPage(params.listId);
  } catch {}
  if (token !== browseToken) return;
  if (!first || (first.items.length === 0 && !isLocalOnly(params.listId))) {
    browse.error = true;
    browse.done = true;
    renderBrowseHead();
    return;
  }
  const firstItems = withHead(params.listId, dropRemoved(params.listId, first.items));
  cacheTitles(firstItems);
  browse.items.push(...firstItems);
  browse.cont = first.cont;
  appendBrowseRows(0);
  renderBrowseHead();
  let cont = first.cont;
  let guard = 50;
  while (cont && guard-- > 0) {
    let more = null;
    try {
      more = await window.playlist.fetchMore(cont);
    } catch {}
    if (token !== browseToken) return;
    if (!more) break;
    const pageItems = dropRemoved(params.listId, more.items);
    cacheTitles(pageItems);
    const from = browse.items.length;
    browse.items.push(...pageItems);
    browse.cont = more.cont;
    appendBrowseRows(from);
    renderBrowseHead();
    cont = more.cont;
  }
  // 원본을 끝까지 받았으면 내가 더한 곡을 끝에 붙인다
  const tail = addedTail(params.listId, new Set(browse.items.map((it) => it.id)));
  if (tail.length) {
    cacheTitles(tail);
    const from = browse.items.length;
    browse.items.push(...tail);
    appendBrowseRows(from);
  }
  browse.done = true;
  renderBrowseHead();
}

// 재생목록 화면의 재생/셔플/곡 클릭 → 대기열 교체. 받아 둔 곡으로 바로 시작하고, 덜 받았으면 나머지만 이어받는다
// (예전엔 덜 받은 상태면 첫 페이지부터 다시 받아, 100곡 뒤의 곡을 눌러도 1번 곡이 나왔다).
function playFromBrowse(shuffle, startId) {
  if (!browse) return;
  const info = { name: browse.name, thumb: (browse.items[0] && browse.items[0].id) || browse.thumb || '' };
  const preset = browse.items.length && !browse.error ? { items: browse.items.slice(), cont: browse.done ? null : browse.cont, startId, ...info } : { startId, ...info };
  playPlaylist(browse.listId, shuffle, preset);
}

function reloadBrowse() {
  if (!browse) return;
  const params = { listId: browse.listId, name: browse.name, thumb: browse.thumb, author: browse.author, channelId: browse.channelId };
  browse = null;
  openBrowse(params);
}

function openMoreMenu(anchor) {
  if (!browse) return;
  const local = localPlaylist(browse.listId);
  const rect = anchor.getBoundingClientRect();
  const entries = [];
  if (local) {
    entries.push(
      { svg: INFO_SVG, label: '세부 정보 (내 편집 · 가사 용량)', action: () => openPlaylistDetail(local) },
      { svg: PENCIL_SVG, label: isLocalOnly(local) && !local.liked ? '이름 수정 · 유튜브 재생목록 합치기' : '이름/링크 수정', action: () => editPlaylistInSidebar(local) },
      { svg: TRASH_SVG, label: '보관함에서 삭제', action: () => { removeItem(local); persistAndRender(); renderBrowseHead(); showToast(`"${local.name}"을(를) 보관함에서 지웠습니다`); } },
      '-'
    );
  } else if (canSaveList(browse.listId)) {
    entries.push({ svg: PLUS_SVG, label: '보관함에 저장', action: () => { savePlaylistToLibrary(browse); renderBrowseHead(); } }, '-');
  }
  if (isLocalOnly(browse.listId)) { // 유튜브에 없는 재생목록 — 링크 복사는 없다
    if (entries[entries.length - 1] === '-') entries.pop();
    if (entries.length) openCtxMenu(rect.left, rect.bottom + 6, entries);
    return;
  }
  if (browse.channelId) entries.push({ svg: PERSON_SVG, label: `${browse.author || '게시자'} 채널 보기`, action: () => navigate('channel', { id: browse.channelId }) });
  entries.push({ svg: LINK_SVG, label: '유튜브 링크 복사', action: () => {
    navigator.clipboard.writeText('https://www.youtube.com/playlist?list=' + browse.listId).then(() => showToast('링크를 복사했습니다'), () => showToast('복사하지 못했습니다'));
  } });
  openCtxMenu(rect.left, rect.bottom + 6, entries);
}

export function initBrowse() {
  registerPage('playlist', openBrowse);
  // 저장 재생목록에 곡을 더했을 때 그 재생목록을 보는 중이면 행을 이어 붙인다
  // 좋아요한 곡은 최근 것이 맨 위라 이어 붙이지 않고 다시 그린다(취소하면 행도 빠진다)
  on('likes', () => {
    const local = browse && localPlaylist(browse.listId);
    if (local && local.liked && !browsePanel.hidden) reloadBrowse();
  });
  // 유튜브 재생목록을 합친 재생목록을 보는 중이면 새 키로 다시 받는다(담아 둔 곡이 앞, 원본 곡이 뒤)
  on('playlist:relinked', (oldId, newId) => {
    if (browse && browse.listId === oldId) { browse.listId = newId; reloadBrowse(); }
  });
  on('playlist:added', (pl, item) => {
    if (pl.liked) return;
    if (browse && browse.listId === pl.listId && !browse.items.some((it) => it.id === item.id)) {
      browse.items.push({ ...item, added: true });
      appendBrowseRows(browse.items.length - 1);
      renderBrowseHead();
    }
  });
  // 재생 중 표시·저장 여부(보관함 변경) 갱신
  on('library', () => { if (browse && !browsePanel.hidden) renderBrowseHead(); });
  document.getElementById('browse-play').addEventListener('click', () => playFromBrowse(false));
  document.getElementById('browse-shuffle').addEventListener('click', () => playFromBrowse(true));
  browseSaveBtn.addEventListener('click', () => { if (browse) { savePlaylistToLibrary(browse); renderBrowseHead(); } });
  const moreBtn = document.getElementById('browse-more');
  moreBtn.addEventListener('click', (e) => { e.stopPropagation(); openMoreMenu(moreBtn); });
  browseResetBtn.addEventListener('click', () => {
    if (!browse) return;
    const local = localPlaylist(browse.listId);
    if (!local || !local.edits) return;
    delete local.edits;
    persistAndRender();
    showToast('내 편집을 지우고 원본 그대로로 되돌렸습니다');
    reloadBrowse();
  });
}

