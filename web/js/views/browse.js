// ── 재생목록 곡 구성 보기: 사이드바 클릭 시 중앙 오버레이에 곡 목록만 표시, 재생은 버튼으로 ──
// 재생 중인 대기열(셔플 순서 포함)을 덮어쓰지 않고 다른 재생목록을 살펴볼 수 있다.
// 곡 목록은 재생과 같은 스트리밍 수집(fetchFirst/fetchMore)으로 받아 도착하는 대로 이어 붙이고,
// 전곡을 받은 뒤 재생을 누르면 재수집 없이 그 목록으로 바로 대기열을 만든다.
import { on } from '../core/events.js';
import { cacheTitles } from '../core/tracks.js';
import { localPlaylist, dropRemoved, addedTail, editsSummary, removeFromLocalPlaylist, persistAndRender } from '../core/playlists.js';
import { playPlaylist } from '../core/sources.js';
import { applyLayout } from '../core/layout.js';
import { MINUS_SVG } from '../ui/icons.js';
import { iconButton } from '../ui/dom.js';
import { showToast } from '../ui/toast.js';

export const browsePanel = document.getElementById('browse-panel');
const browseListEl = document.getElementById('browse-list');
const browseStatus = document.getElementById('browse-status');
const browseThumb = document.getElementById('browse-thumb');
const browseName = document.getElementById('browse-name');
const browseSub = document.getElementById('browse-sub');
const browseResetBtn = document.getElementById('browse-reset');
let browse = null; // { listId, name, thumb, items, done, error }
let browseToken = 0;

function renderBrowseHead() {
  browseName.textContent = browse.name;
  browseName.title = browse.name;
  const n = browse.items.length;
  const local = localPlaylist(browse.listId);
  const edits = editsSummary(local);
  browseSub.textContent = browse.error ? '곡 목록을 불러오지 못했습니다 (비공개이거나 빈 재생목록)' : browse.done ? `${n}곡${edits ? ` · ${edits}` : ''}` : `${n}곡 불러오는 중…`;
  browseResetBtn.hidden = !(browse.done && edits);
  const firstId = browse.items[0] ? browse.items[0].id : browse.thumb;
  browseThumb.hidden = !firstId;
  if (firstId) browseThumb.src = `https://i.ytimg.com/vi/${firstId}/mqdefault.jpg`;
  browseStatus.hidden = !(browse.error || (n === 0 && !browse.done));
  browseStatus.textContent = browse.error ? '곡 목록을 불러오지 못했습니다' : '불러오는 중…';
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
    thumb.src = `https://i.ytimg.com/vi/${it.id}/mqdefault.jpg`;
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
    if (it.added) {
      const badge = document.createElement('span');
      badge.className = 'q-badge added';
      badge.textContent = '내가 더함';
      author.prepend(badge);
    }
    li.append(num, thumb, meta);
    const local = localPlaylist(browse.listId);
    if (local) {
      // 내 편집(미러): 원본은 그대로 두고 이 앱에서만 뺀다 — 원본에 새로 생긴 곡은 계속 반영된다
      const listId = browse.listId;
      li.appendChild(iconButton(MINUS_SVG, '이 재생목록에서 빼기 (앱 안에서만 — 원본 유튜브 재생목록은 그대로)', () => {
        removeFromLocalPlaylist(local, it.id);
        if (browse && browse.listId === listId) {
          browse.items = browse.items.filter((x) => x.id !== it.id);
          li.remove();
          Array.from(browseListEl.children).forEach((row, k) => { const idx = row.querySelector('.q-idx'); if (idx) idx.textContent = k + 1; });
          renderBrowseHead();
        }
        showToast(`"${local.name}"에서 뺐습니다`);
      }));
    }
    li.title = '클릭하면 이 곡부터 재생목록을 재생합니다';
    li.onclick = () => playFromBrowse(false, it.id);
    browseListEl.appendChild(li);
  }
}

export async function openBrowse(pl) {
  const token = ++browseToken;
  browse = { listId: pl.listId, name: pl.name || pl.listId, thumb: pl.thumb, items: [], done: false, error: false };
  browseListEl.innerHTML = '';
  browseListEl.scrollTop = 0;
  renderBrowseHead();
  browsePanel.hidden = false;
  applyLayout(); // 곡 구성은 플레이어 영역에 그려진다 — 영상 최소화 중이면 열려 있는 동안만 펼친다(영상은 패널에 가려 안 보임)
  let first = null;
  try {
    first = await window.playlist.fetchFirst(pl.listId);
  } catch {}
  if (token !== browseToken) return;
  if (!first || first.items.length === 0) {
    browse.error = true;
    browse.done = true;
    renderBrowseHead();
    return;
  }
  const firstItems = dropRemoved(pl.listId, first.items);
  cacheTitles(firstItems);
  browse.items.push(...firstItems);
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
    const pageItems = dropRemoved(pl.listId, more.items);
    cacheTitles(pageItems);
    const from = browse.items.length;
    browse.items.push(...pageItems);
    appendBrowseRows(from);
    renderBrowseHead();
    cont = more.cont;
  }
  // 원본을 끝까지 받았으면 내가 더한 곡을 끝에 붙인다
  const tail = addedTail(pl.listId, new Set(browse.items.map((it) => it.id)));
  if (tail.length) {
    cacheTitles(tail);
    const from = browse.items.length;
    browse.items.push(...tail);
    appendBrowseRows(from);
  }
  browse.done = true;
  renderBrowseHead();
}

export function closeBrowse() {
  if (browsePanel.hidden) return;
  browseToken++; // 진행 중인 수집 중단
  browse = null;
  browsePanel.hidden = true;
  applyLayout();
}

// 곡 구성 화면의 재생/셔플/곡 클릭 → 대기열 교체. 전곡을 이미 받았으면 재수집 없이 바로 재생.
function playFromBrowse(shuffle, startId) {
  if (!browse) return;
  const preset = browse.done && !browse.error ? { items: browse.items.slice(), startId } : { startId };
  playPlaylist(browse.listId, shuffle, preset);
}

export function initBrowse() {
  on('show-player', closeBrowse);
  // 저장 재생목록에 곡을 더했을 때 그 재생목록을 보는 중이면 행을 이어 붙인다
  on('playlist:added', (pl, item) => {
    if (browse && browse.listId === pl.listId && !browse.items.some((it) => it.id === item.id)) {
      browse.items.push({ ...item, added: true });
      appendBrowseRows(browse.items.length - 1);
      renderBrowseHead();
    }
  });
  document.getElementById('browse-play').addEventListener('click', () => playFromBrowse(false));
  document.getElementById('browse-shuffle').addEventListener('click', () => playFromBrowse(true));
  document.getElementById('browse-close').addEventListener('click', closeBrowse);
  browseResetBtn.addEventListener('click', () => {
    if (!browse) return;
    const local = localPlaylist(browse.listId);
    if (!local || !local.edits) return;
    delete local.edits;
    persistAndRender();
    showToast('내 편집을 지우고 원본 그대로로 되돌렸습니다');
    openBrowse(local);
  });
}
