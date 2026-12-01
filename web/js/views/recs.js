// ── 추천 곡: 재생 중인 재생목록(폴더 재생이면 전부)과 잘 어울리는 곡을 오른쪽 패널의 '추천' 탭에 표시 ──
// main의 playlist-recs.js가 '두 가수를 함께 담은 공개 재생목록'에 같이 실린 곡을 모아 고른다(게스트도 동작).
// 새로고침은 다른 가수 조합으로 다시 찾고, 이미 보여 준 곡과 대기열에 있는 곡은 뺀다.
import { on } from '../core/events.js';
import { titleCache, durationCache } from '../core/tracks.js';
import { queue, playVideoNow, enqueueVideo } from '../core/queue.js';
import { activeSources, activePlaylistName } from '../core/sources.js';
import { PLUS_SVG, LIST_PLUS_SVG } from '../ui/icons.js';
import { openAddToPlaylistMenu } from './add-to-playlist.js';

const recsPanel = document.getElementById('recs-panel');
const recsListEl = document.getElementById('recs-list');
const recsStatus = document.getElementById('recs-status');
const recsSeedEl = document.getElementById('recs-seed');
const recsBtn = document.getElementById('recs-btn');
let recsLoading = false;
let recsKey = ''; // 추천을 불러온 재생목록 묶음(activeSources)
let recsShown = new Set(); // 이 묶음에서 이미 보여 준 추천 — 새로고침 때 빼고 다음 묶음을

function setRecsStatus(message) {
  recsListEl.innerHTML = '';
  recsStatus.textContent = message || '';
  recsStatus.hidden = !message;
}

// reset=true면 새 재생목록 기준으로 처음부터, 아니면 같은 재생목록의 다음 추천 묶음
async function loadRecs(reset) {
  if (recsLoading) return;
  if (!activeSources.length) {
    recsListEl.innerHTML = '';
    recsSeedEl.textContent = '';
    setRecsStatus('저장된 재생목록이나 폴더를 재생하면 그 곡들과 어울리는 추천이 표시됩니다');
    return;
  }
  const key = activeSources.join(',');
  if (reset || recsKey !== key) {
    recsKey = key;
    recsShown = new Set();
  }
  const tracks = [...new Set(queue)].map((id) => {
    const info = titleCache.get(id);
    return info && info.title ? { id, title: info.title, author: info.author || '', seconds: durationCache.get(id) || 0 } : null;
  }).filter(Boolean);
  recsLoading = true;
  setRecsStatus('어울리는 곡 찾는 중… (몇 초 걸립니다)');
  recsSeedEl.textContent = activePlaylistName ? `"${activePlaylistName}" 기준` : '';
  let res = null;
  try {
    res = await window.recs.fetch(tracks, [...recsShown], activeSources);
  } catch {}
  recsLoading = false;
  if (recsKey !== activeSources.join(',')) return; // 그새 다른 재생목록으로 바뀜
  const items = (res && res.items) || [];
  for (const v of items) recsShown.add(v.id);
  const inQueue = new Set(queue);
  renderRecs(items.filter((v) => v && !inQueue.has(v.id)), items.length > 0);
}

// hadRaw: 추천이 오긴 했는데 전부 대기열에 이미 있어 걸러진 경우와, 아예 못 찾은 경우를 구분해 안내 문구를 다르게 낸다.
function renderRecs(items, hadRaw) {
  recsListEl.innerHTML = '';
  if (!items || items.length === 0) {
    setRecsStatus(hadRaw ? '새 추천이 없습니다 — 새로고침을 눌러 보세요' : '어울리는 곡을 찾지 못했습니다 — 새로고침을 눌러 다른 조합으로 찾아 보세요');
    return;
  }
  recsStatus.hidden = true;
  for (const item of items) {
    const li = document.createElement('li');
    const thumb = document.createElement('img');
    thumb.className = 'r-thumb';
    thumb.src = `https://i.ytimg.com/vi/${item.id}/mqdefault.jpg`;
    thumb.loading = 'lazy';
    thumb.draggable = false;
    const title = document.createElement('div');
    title.className = 'r-title';
    title.textContent = item.title || item.id;
    title.title = item.title || '';
    const author = document.createElement('div');
    author.className = 'r-author';
    author.textContent = item.duration ? `${item.author} · ${item.duration}` : item.author;
    const actions = document.createElement('div');
    actions.className = 'r-actions';
    const queueBtn = document.createElement('button');
    queueBtn.title = '대기열에 추가';
    queueBtn.innerHTML = PLUS_SVG;
    queueBtn.onclick = (e) => {
      e.stopPropagation();
      enqueueVideo(item);
      li.remove();
    };
    actions.appendChild(queueBtn);
    const addBtn = document.createElement('button');
    addBtn.title = '재생목록에 추가';
    addBtn.innerHTML = LIST_PLUS_SVG;
    addBtn.onclick = (e) => {
      e.stopPropagation();
      openAddToPlaylistMenu(item, addBtn);
    };
    actions.appendChild(addBtn);
    li.append(thumb, actions, title, author);
    li.title = '클릭하여 지금 재생';
    li.onclick = () => {
      playVideoNow(item);
      li.remove();
    };
    recsListEl.appendChild(li);
  }
}

// 오른쪽 패널 탭: 대기열 ↔ 추천
const queueTab = document.getElementById('queue-tab');
const queueListEl = document.getElementById('queue-list');
const recsRefresh = document.getElementById('recs-refresh');
function showRecsTab(on) {
  recsPanel.hidden = !on;
  queueListEl.hidden = on;
  recsBtn.classList.toggle('active', on);
  queueTab.classList.toggle('active', !on);
  recsRefresh.hidden = !on;
  if (on) loadRecs(false);
}

export function initRecs() {
  on('sources', () => { if (!recsPanel.hidden) loadRecs(true); }); // 추천 패널이 열려 있으면 새 재생목록 기준으로 갱신
  recsBtn.addEventListener('click', () => showRecsTab(true));
  queueTab.addEventListener('click', () => showRecsTab(false));
  recsRefresh.addEventListener('click', () => loadRecs(false)); // 다음 추천 배치
}
