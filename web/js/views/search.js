// ── 유튜브 검색: 결과를 플레이어 위 오버레이로 표시, 곡 단위 재생/대기열/계정 목록 추가 ──
import { playVideoNow, enqueueVideo } from '../core/queue.js';
import { applyLayout } from '../core/layout.js';
import { PLAY_SVG, PLUS_SVG, LIST_PLUS_SVG } from '../ui/icons.js';
import { iconButton } from '../ui/dom.js';
import { openAddToPlaylistMenu } from './add-to-playlist.js';

const searchForm = document.getElementById('search-form');
const searchInput = document.getElementById('search-input');
export const searchPanel = document.getElementById('search-panel');
const searchList = document.getElementById('search-list');
const searchStatus = document.getElementById('search-status');

export function closeSearchPanel() {
  searchPanel.hidden = true;
  applyLayout();
}

function renderSearchResults(items) {
  searchList.innerHTML = '';
  if (!items || items.length === 0) {
    searchStatus.textContent = '검색 결과가 없습니다';
    searchStatus.hidden = false;
    return;
  }
  searchStatus.hidden = true;
  for (const item of items) {
    const li = document.createElement('li');
    const thumb = document.createElement('img');
    thumb.className = 's-thumb';
    thumb.src = `https://i.ytimg.com/vi/${item.id}/mqdefault.jpg`;
    thumb.loading = 'lazy';
    thumb.draggable = false;
    const meta = document.createElement('div');
    meta.className = 'q-meta';
    const title = document.createElement('div');
    title.className = 'q-title';
    title.textContent = item.title || item.id;
    const author = document.createElement('div');
    author.className = 'q-author';
    author.textContent = item.duration ? `${item.author} · ${item.duration}` : item.author;
    meta.append(title, author);
    li.append(thumb, meta, iconButton(PLAY_SVG, '지금 재생', () => playVideoNow(item)), iconButton(PLUS_SVG, '대기열에 추가', () => enqueueVideo(item)));
    const addBtn = iconButton(LIST_PLUS_SVG, '재생목록에 추가', () => openAddToPlaylistMenu(item, addBtn));
    li.appendChild(addBtn);
    li.onclick = () => playVideoNow(item);
    searchList.appendChild(li);
  }
}

export function initSearch() {
  document.getElementById('search-close').addEventListener('click', closeSearchPanel);
  searchForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const query = searchInput.value.trim();
    if (!query) return;
    searchPanel.hidden = false;
    applyLayout(); // 검색 결과도 플레이어 영역 오버레이 — 영상 최소화 중이면 열려 있는 동안만 펼친다
    searchList.innerHTML = '';
    searchStatus.textContent = '검색 중…';
    searchStatus.hidden = false;
    let items = [];
    try {
      items = await window.ytsearch.videos(query);
    } catch {}
    renderSearchResults(items);
  });
}
