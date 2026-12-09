// ── 재생 대기열 패널: 지금 재생 중인 대기열(셔플 순서 포함)을 그대로 보여 준다 ──
import { on } from '../core/events.js';
import { titleCache, durationCache } from '../core/tracks.js';
import { queue, queueIndex, setQueueIndex, fallbackIds, unplayableIds, playCurrent, removeFromQueue, interlude } from '../core/queue.js';
import { trackSource, localPlaylist, removeFromLocalPlaylist } from '../core/playlists.js';
import { TRASH_SVG, LIST_PLUS_SVG, MINUS_SVG } from '../ui/icons.js';
import { openCtxMenu } from '../ui/ctx-menu.js';
import { showToast } from '../ui/toast.js';
import { openAddToPlaylistMenu, songMenuExtras } from './add-to-playlist.js';

const queueList = document.getElementById('queue-list');
const queueCount = document.getElementById('queue-count');

function renderQueue() {
  queueList.innerHTML = '';
  queueCount.textContent = queue.length ? `${queue.length}곡` : '';
  queue.forEach((id, i) => {
    const li = document.createElement('li');
    li.dataset.videoId = id;

    const num = document.createElement('span');
    num.className = 'q-idx';
    num.textContent = i + 1;

    const thumb = document.createElement('img');
    thumb.className = 'q-thumb';
    thumb.src = `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;
    thumb.loading = 'lazy';

    const meta = document.createElement('div');
    meta.className = 'q-meta';
    const title = document.createElement('div');
    title.className = 'q-title';
    const author = document.createElement('div');
    author.className = 'q-author';
    const info = titleCache.get(id);
    title.textContent = (info && info.title) || id;
    author.textContent = (info && info.author) || '';
    meta.append(title, author);
    li.title = (info && info.title) || id; // 레일에서는 제목이 안 보인다

    const del = document.createElement('button');
    del.className = 'q-del';
    del.title = '대기열에서만 빼기 (이번 재생만 — 재생목록은 그대로)';
    del.innerHTML = TRASH_SVG;
    del.onclick = (e) => {
      e.stopPropagation();
      removeFromQueue(i);
    };

    li.append(num, thumb, meta, del);
    li.onclick = () => {
      setQueueIndex(i);
      playCurrent();
    };
    li.oncontextmenu = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const item = { id, title: (info && info.title) || id, author: (info && info.author) || '', seconds: durationCache.get(id) || 0 };
      // 대기열 편집(이번 재생만)과 재생목록 편집(내 편집 — 저장되어 다음 재생·재시작에도 유지)은 다른 작업이다 — 메뉴에서 나눠 보인다
      const entries = [
        { svg: LIST_PLUS_SVG, label: '재생목록에 더하기 (저장됨)…', action: () => openAddToPlaylistMenu(item, null, { x: e.clientX, y: e.clientY }) },
        ...songMenuExtras(item).slice(1), // 좋아요
      ];
      const src = localPlaylist(trackSource.get(id));
      if (src) {
        entries.push({
          svg: MINUS_SVG,
          label: `재생목록 "${src.name}"에서 빼기 (저장됨)`,
          action: () => {
            removeFromLocalPlaylist(src, id);
            trackSource.delete(id);
            const at = queue.indexOf(id);
            if (at >= 0 && at !== queueIndex) removeFromQueue(at);
            showToast(`재생목록 "${src.name}"에서 뺐습니다 — 다음에 틀어도 빠져 있습니다 (우클릭 → 세부 정보에서 되돌리기)`);
          },
        });
      }
      entries.push('-', { svg: TRASH_SVG, label: '대기열에서만 빼기 (이번 재생만)', action: () => { const at = queue.indexOf(id); if (at >= 0) removeFromQueue(at); } });
      openCtxMenu(e.clientX, e.clientY, entries);
    };
    if (unplayableIds.has(id)) decorateUnplayable(li);
    else if (fallbackIds.has(id)) decorateFallback(li);
    if (interlude && id === interlude.id && (i === queueIndex || queue[queueIndex] !== interlude.id)) {
      // 끼워 듣기 곡: 끝나면 대기열에서 빠지고 바로 위 곡(듣던 곡)의 멈춘 자리로 돌아간다
      const badge = document.createElement('span');
      badge.className = 'q-badge';
      badge.textContent = '끼워 듣기';
      author.prepend(badge);
      li.title = `${li.title} — 끼워 듣는 곡: 끝나면 듣던 곡으로 돌아갑니다`;
    }
    queueList.appendChild(li);
  });
  updateQueueHighlight();
}

function decorateUnplayable(li) {
  li.classList.add('unplayable');
  li.title = `${li.title ? li.title + ' — ' : ''}재생 불가 (삭제되었거나 비공개인 영상)`;
}

function decorateFallback(li) {
  li.title = `${li.title ? li.title + ' — ' : ''}임베드 차단 곡 — 유튜브 페이지로 직접 재생됩니다`;
  if (!li.querySelector('.q-badge')) {
    const badge = document.createElement('span');
    badge.className = 'q-badge';
    badge.textContent = '직접 재생';
    li.querySelector('.q-author').prepend(badge);
  }
}

function markUnplayable(id) {
  for (const li of queueList.children) {
    if (li.dataset.videoId === id) decorateUnplayable(li);
  }
}

function markFallback(id) {
  for (const li of queueList.children) {
    if (li.dataset.videoId === id) decorateFallback(li);
  }
}

function updateQueueHighlight() {
  Array.from(queueList.children).forEach((li, i) => li.classList.toggle('current', i === queueIndex));
  const current = queueList.children[queueIndex];
  if (current) current.scrollIntoView({ block: 'nearest' });
}

function updateQueueTitles() {
  for (const li of queueList.children) {
    const info = titleCache.get(li.dataset.videoId);
    if (info) {
      li.querySelector('.q-title').textContent = info.title;
      li.querySelector('.q-author').textContent = info.author || '';
    }
  }
}

export function initQueuePanel() {
  on('queue', renderQueue);
  on('queue:current', updateQueueHighlight);
  on('queue:titles', updateQueueTitles);
  on('queue:status', (text) => { queueCount.textContent = text; });
  on('track:fallback', markFallback);
  on('track:unplayable', markUnplayable);
}
