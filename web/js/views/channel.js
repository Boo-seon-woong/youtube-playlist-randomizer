// ── 채널(게시자) 화면: 검색·곡의 게시자 이름에서 들어온다. 탭 = 동영상(최신순)·인기·발표곡·재생목록·홈 ──
// 결과는 main의 youtube-catalog channel(). 채널에 없는 탭은 숨기고('- Topic' 채널은 홈 탭뿐), 끝까지 내리면 더 불러온다.
// 채널 탭의 영상에는 게시자 이름이 비어 있어 header.name으로 채운다.
import { registerPage, navigate } from './router.js';
import { videoRow, playlistCard, channelCard, attachLoadMore } from './search.js';

const bannerEl = document.getElementById('channel-banner');
const avatarEl = document.getElementById('channel-avatar');
const nameEl = document.getElementById('channel-name');
const subEl = document.getElementById('channel-sub');
const tabsEl = document.getElementById('channel-tabs');
const resultsEl = document.getElementById('channel-results');
const statusEl = document.getElementById('channel-status');

// 앱이 보여 줄 수 있는 탭만, 이 순서로 (쇼츠·커뮤니티·라이브 등은 음악 앱에서 뺀다)
const TAB_LABELS = { videos: '동영상', popular: '인기', releases: '발표곡', playlists: '재생목록', home: '홈' };
let token = 0;
let shown = null; // { id, tab, header, tabs }

function setStatus(text) {
  statusEl.textContent = text || '';
  statusEl.hidden = !text;
}

function renderHeader(header) {
  nameEl.textContent = (header && header.name) || '채널';
  subEl.textContent = header ? [header.handle, header.subscribers, header.videoCount].filter(Boolean).join(' · ') : '';
  bannerEl.hidden = !(header && header.banner);
  if (header && header.banner) bannerEl.style.backgroundImage = `url("${header.banner}")`;
  avatarEl.hidden = !(header && header.avatar);
  if (header && header.avatar) avatarEl.src = header.avatar;
}

function renderTabs(id, available, current) {
  tabsEl.innerHTML = '';
  const keys = Object.keys(TAB_LABELS).filter((k) => (k === 'popular' ? available.includes('videos') : available.includes(k)));
  if (!keys.includes(current)) keys.unshift(current);
  for (const key of keys) {
    const b = document.createElement('button');
    b.className = 'tab' + (key === current ? ' active' : '');
    b.textContent = TAB_LABELS[key] || key;
    b.onclick = () => navigate('channel', { id, tab: key }, { replace: true });
    tabsEl.appendChild(b);
  }
}

// 항목 종류가 섞여 올 수 있다(홈 탭) — 영상은 목록, 재생목록·채널은 카드 그리드에 나눠 담는다
function makeAdder(header) {
  const videoList = document.createElement('ol');
  videoList.className = 'v-list';
  const grid = document.createElement('div');
  grid.className = 'card-grid';
  resultsEl.append(videoList, grid);
  const seen = new Set();
  return (items) => {
    for (const it of items) {
      const key = it.type + ':' + (it.id || it.listId);
      if (seen.has(key)) continue;
      seen.add(key);
      if (it.type === 'video') {
        if (!it.author && header) it.author = header.name;
        videoList.appendChild(videoRow(it, { hideAuthor: it.channelId === (header && header.id) }));
      } else if (it.type === 'playlist') {
        if (!it.author && header) it.author = header.name;
        grid.appendChild(playlistCard(it));
      } else if (it.type === 'channel') {
        grid.appendChild(channelCard(it));
      }
    }
  };
}

async function show(params) {
  const id = params.id;
  const tab = params.tab || 'videos';
  if (shown && shown.id === id && shown.tab === tab) return; // 뒤로 가기로 돌아옴
  const my = ++token;
  if (!shown || shown.id !== id) renderHeader(null);
  resultsEl.innerHTML = '';
  setStatus('불러오는 중…');
  let res = null;
  try { res = await window.ytsearch.channel(id, { tab }); } catch {}
  if (my !== token) return;
  if (!res) {
    shown = null;
    setStatus('채널을 불러오지 못했습니다');
    return;
  }
  const header = res.header ? { ...res.header, id: res.header.id || id } : { id, name: '' };
  shown = { id, tab };
  renderHeader(header);
  renderTabs(id, res.tabs || [], res.tab || tab);
  const add = makeAdder(header);
  add(res.items || []);
  setStatus((res.items || []).length ? '' : '이 탭에는 항목이 없습니다');
  let cont = res.continuation;
  const more = async () => {
    let next = null;
    try { next = await window.ytsearch.channel(id, { continuation: cont }); } catch {}
    if (my !== token || !next) return;
    add(next.items || []);
    cont = next.continuation;
    if (cont) attachLoadMore(resultsEl, more);
  };
  if (cont) attachLoadMore(resultsEl, more);
}

export function initChannel() {
  registerPage('channel', show);
}
