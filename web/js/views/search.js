// ── 검색 화면: 유튜브 검색처럼 노래·동영상, 채널, 재생목록을 함께 보여 준다(탭으로 종류별 전체 보기 + 끝까지 내리면 더 불러오기) ──
// 결과는 main의 youtube-catalog(InnerTube search)에서 온다. 유튜브 기본 검색은 거의 영상만 주므로 '전체'는
// 필터 없는 검색 + 재생목록 검색 + 채널 검색을 동시에 보내 섞는다. 같은 검색어·탭으로 돌아오면(뒤로 가기) 다시 받지 않는다.
import { playVideoNow, enqueueVideo } from '../core/queue.js';
import { playPlaylist } from '../core/sources.js';
import { localPlaylist } from '../core/playlists.js';
import { PLAY_SVG, LIST_PLUS_SVG, QUEUE_ADD_SVG, PLUS_SVG, PERSON_SVG, LINK_SVG } from '../ui/icons.js';
import { iconButton } from '../ui/dom.js';
import { openCtxMenu } from '../ui/ctx-menu.js';
import { showToast } from '../ui/toast.js';
import { openAddToPlaylistMenu, songMenuExtras } from './add-to-playlist.js';
import { registerPage, navigate, currentRoute } from './router.js';
import { openPlaylistPage, savePlaylistToLibrary, canSaveList, thumbUrl } from './library-items.js';

const searchForm = document.getElementById('search-form');
const searchInput = document.getElementById('search-input');
const resultsEl = document.getElementById('search-results');
const statusEl = document.getElementById('search-status');
const titleEl = document.getElementById('search-title');
const tabs = document.querySelectorAll('#search-tabs .tab');
let searchToken = 0;
let shown = null; // { q, type } — 지금 그려진 결과

// ── 결과 항목 (채널 화면과 공용) ──

function channelLink(name, channelId) {
  const el = document.createElement(channelId ? 'button' : 'span');
  if (channelId) {
    el.className = 'inline-link';
    el.title = `${name || '게시자'} 채널 보기`;
    el.onclick = (e) => { e.stopPropagation(); navigate('channel', { id: channelId }); };
  }
  el.textContent = name || '';
  return el;
}

function copyLink(text) {
  navigator.clipboard.writeText(text).then(() => showToast('링크를 복사했습니다'), () => showToast('복사하지 못했습니다'));
}

function coverImg(src) {
  const img = document.createElement('img');
  img.src = src;
  img.loading = 'lazy';
  img.draggable = false;
  img.alt = '';
  return img;
}

// 영상(곡) 한 줄: 클릭 = 지금 재생, 버튼 = 대기열·재생목록에 추가, 게시자 이름 = 채널 화면
export function videoRow(item, opts = {}) {
  const li = document.createElement('li');
  li.className = 'v-row';
  const thumb = document.createElement('div');
  thumb.className = 'v-thumb';
  thumb.appendChild(coverImg(item.thumb || thumbUrl(item.id)));
  if (item.duration || item.live) {
    const d = document.createElement('span');
    d.className = 'v-dur';
    d.textContent = item.live ? 'LIVE' : item.duration;
    thumb.appendChild(d);
  }
  const meta = document.createElement('div');
  meta.className = 'q-meta';
  const title = document.createElement('div');
  title.className = 'q-title';
  title.textContent = item.title || item.id;
  title.title = item.title || '';
  const sub = document.createElement('div');
  sub.className = 'q-author';
  if (!opts.hideAuthor) sub.appendChild(channelLink(item.author, item.channelId));
  const extra = [item.views, item.published].filter(Boolean).join(' · ');
  if (extra) sub.appendChild(document.createTextNode((opts.hideAuthor || !item.author ? '' : ' · ') + extra));
  meta.append(title, sub);
  const actions = document.createElement('div');
  actions.className = 'row-actions';
  actions.appendChild(iconButton(QUEUE_ADD_SVG, '대기열에 추가', () => enqueueVideo(item)));
  const addBtn = iconButton(LIST_PLUS_SVG, '재생목록에 추가', () => openAddToPlaylistMenu(item, addBtn));
  actions.appendChild(addBtn);
  li.append(thumb, meta, actions);
  li.title = '클릭하면 이 곡을 끼워 듣고, 끝나면 듣던 곡으로 돌아갑니다';
  li.onclick = () => playVideoNow(item);
  li.oncontextmenu = (e) => {
    e.preventDefault();
    e.stopPropagation();
    const entries = [
      { svg: PLAY_SVG, label: '지금 재생 (끝나면 듣던 곡으로)', action: () => playVideoNow(item) },
      ...songMenuExtras(item).slice(0, 1),
      { svg: QUEUE_ADD_SVG, label: '대기열에 추가', action: () => enqueueVideo(item) },
      { svg: LIST_PLUS_SVG, label: '재생목록에 추가…', action: () => openAddToPlaylistMenu(item, null, { x: e.clientX, y: e.clientY }) },
      ...songMenuExtras(item).slice(1),
      '-',
    ];
    if (item.channelId) entries.push({ svg: PERSON_SVG, label: `${item.author || '게시자'} 채널 보기`, action: () => navigate('channel', { id: item.channelId }) });
    entries.push({ svg: LINK_SVG, label: '유튜브 링크 복사', action: () => copyLink('https://www.youtube.com/watch?v=' + item.id) });
    openCtxMenu(e.clientX, e.clientY, entries);
  };
  return li;
}

const playlistInfo = (item) => ({ name: item.title, thumb: item.firstVideoId || '' });

// 재생목록 카드: 클릭 = 재생목록 화면, 재생 버튼 = 바로 재생, + = 보관함에 저장
export function playlistCard(item) {
  const card = document.createElement('div');
  card.className = 'card';
  const cover = document.createElement('div');
  cover.className = 'cover lg';
  const src = item.thumb || (item.firstVideoId ? thumbUrl(item.firstVideoId) : '');
  if (src) cover.appendChild(coverImg(src));
  else cover.classList.add('empty');
  if (item.count != null) {
    const c = document.createElement('span');
    c.className = 'cover-count';
    c.textContent = `${item.count}곡`;
    cover.appendChild(c);
  }
  const play = document.createElement('button');
  play.className = 'card-play';
  play.title = '재생';
  play.innerHTML = PLAY_SVG;
  play.onclick = (e) => { e.stopPropagation(); playPlaylist(item.listId, false, playlistInfo(item)); };
  cover.appendChild(play);
  if (canSaveList(item.listId)) {
    const save = document.createElement('button');
    save.className = 'card-save';
    const mark = (saved) => { save.classList.toggle('saved', saved); save.title = saved ? '보관함에 있음' : '보관함에 저장'; };
    save.innerHTML = PLUS_SVG;
    mark(!!localPlaylist(item.listId));
    save.onclick = (e) => {
      e.stopPropagation();
      if (localPlaylist(item.listId)) { showToast('이미 보관함에 있습니다'); return; }
      savePlaylistToLibrary(item);
      mark(!!localPlaylist(item.listId));
    };
    cover.appendChild(save);
  }
  const name = document.createElement('div');
  name.className = 'card-title';
  name.textContent = item.title;
  name.title = item.title;
  const sub = document.createElement('div');
  sub.className = 'card-sub';
  const kind = { album: '앨범', mix: '믹스', podcast: '팟캐스트' }[item.kind] || '재생목록';
  sub.appendChild(document.createTextNode(kind + (item.author ? ' · ' : '')));
  if (item.author) sub.appendChild(channelLink(item.author, item.channelId));
  card.append(cover, name, sub);
  card.onclick = () => openPlaylistPage({ ...item, name: item.title, thumb: item.firstVideoId });
  card.oncontextmenu = (e) => {
    e.preventDefault();
    e.stopPropagation();
    const entries = [{ svg: PLAY_SVG, label: '재생', action: () => playPlaylist(item.listId, false, playlistInfo(item)) }];
    if (canSaveList(item.listId) && !localPlaylist(item.listId)) entries.push({ svg: PLUS_SVG, label: '보관함에 저장', action: () => savePlaylistToLibrary(item) });
    entries.push('-');
    if (item.channelId) entries.push({ svg: PERSON_SVG, label: `${item.author || '게시자'} 채널 보기`, action: () => navigate('channel', { id: item.channelId }) });
    entries.push({ svg: LINK_SVG, label: '유튜브 링크 복사', action: () => copyLink('https://www.youtube.com/playlist?list=' + item.listId) });
    openCtxMenu(e.clientX, e.clientY, entries);
  };
  return card;
}

export function channelCard(item) {
  const card = document.createElement('div');
  card.className = 'card channel-card';
  const avatar = document.createElement('div');
  avatar.className = 'avatar';
  if (item.avatar) avatar.appendChild(coverImg(item.avatar));
  else avatar.innerHTML = PERSON_SVG;
  const name = document.createElement('div');
  name.className = 'card-title';
  name.textContent = item.name;
  name.title = item.name;
  const sub = document.createElement('div');
  sub.className = 'card-sub';
  sub.textContent = [item.subscribers, item.videoCount].filter(Boolean).join(' · ') || '채널';
  card.append(avatar, name, sub);
  card.onclick = () => navigate('channel', { id: item.id });
  return card;
}

// 끝까지 내리면 더 불러오기 — 표지(sentinel)가 보이면 loadMore를 한 번 부르고, 더 있으면 loadMore가 다시 붙인다
export function attachLoadMore(container, loadMore) {
  const sentinel = document.createElement('div');
  sentinel.className = 'load-more';
  sentinel.textContent = '더 불러오는 중…';
  container.appendChild(sentinel);
  const io = new IntersectionObserver((entries) => {
    if (!entries.some((en) => en.isIntersecting)) return;
    io.disconnect();
    loadMore().finally(() => sentinel.remove());
  }, { rootMargin: '400px' });
  io.observe(sentinel);
}

// ── 검색 화면 ──

function sectionEl(title, onMore) {
  const sec = document.createElement('section');
  sec.className = 'home-section';
  const head = document.createElement('div');
  head.className = 'section-head';
  const h = document.createElement('h3');
  h.textContent = title;
  head.appendChild(h);
  if (onMore) {
    const more = document.createElement('button');
    more.className = 'link-btn';
    more.textContent = '모두 보기';
    more.onclick = onMore;
    head.appendChild(more);
  }
  sec.appendChild(head);
  return sec;
}

function setStatus(text) {
  statusEl.textContent = text || '';
  statusEl.hidden = !text;
}

const ITEM_TYPE = { videos: 'video', playlists: 'playlist', channels: 'channel' };
const norm = (s) => String(s || '').toLowerCase().replace(/[\s\-_·・()（）[\]【】'"]/g, '').replace(/topic$|주제$/, '');
const uniqueBy = (list, key) => {
  const seen = new Set();
  return list.filter((it) => !seen.has(key(it)) && seen.add(key(it)));
};

async function searchAll(q, token) {
  const [all, lists, chans] = await Promise.all([
    window.ytsearch.search(q, { type: 'all' }).catch(() => null),
    window.ytsearch.search(q, { type: 'playlists' }).catch(() => null),
    window.ytsearch.search(q, { type: 'channels' }).catch(() => null),
  ]);
  if (token !== searchToken) return;
  const base = (all && all.items) || [];
  const videos = base.filter((it) => it.type === 'video');
  const playlistsFound = uniqueBy([...base, ...((lists && lists.items) || [])].filter((it) => it.type === 'playlist'), (it) => it.listId);
  const channels = uniqueBy([...base, ...((chans && chans.items) || [])].filter((it) => it.type === 'channel'), (it) => it.id);
  resultsEl.innerHTML = '';
  if (!videos.length && !playlistsFound.length && !channels.length) {
    setStatus(all || lists || chans ? '검색 결과가 없습니다' : '검색하지 못했습니다 — 인터넷 연결을 확인해 주세요');
    return;
  }
  setStatus('');
  const sections = {};
  if (channels.length) {
    const sec = sectionEl('채널', channels.length > 6 ? () => navigate('search', { q, type: 'channels' }) : null);
    const row = document.createElement('div');
    row.className = 'card-row';
    for (const ch of channels.slice(0, 6)) row.appendChild(channelCard(ch));
    sec.appendChild(row);
    sections.channels = sec;
  }
  if (videos.length) {
    const sec = sectionEl('노래·동영상', () => navigate('search', { q, type: 'videos' }));
    const list = document.createElement('ol');
    list.className = 'v-list';
    for (const v of videos.slice(0, 12)) list.appendChild(videoRow(v));
    sec.appendChild(list);
    sections.videos = sec;
  }
  if (playlistsFound.length) {
    const sec = sectionEl('재생목록', () => navigate('search', { q, type: 'playlists' }));
    const row = document.createElement('div');
    row.className = 'card-row';
    for (const p of playlistsFound.slice(0, 12)) row.appendChild(playlistCard(p));
    sec.appendChild(row);
    sections.playlists = sec;
  }
  // 검색어가 첫 채널 이름과 거의 같으면(가수 이름 검색) 채널을 맨 위에
  const topChannel = channels.length && (norm(channels[0].name).includes(norm(q)) || norm(q).includes(norm(channels[0].name)));
  const order = topChannel ? ['channels', 'videos', 'playlists'] : ['videos', 'playlists', 'channels'];
  for (const key of order) if (sections[key]) resultsEl.appendChild(sections[key]);
}

async function searchTyped(q, type, token) {
  const want = ITEM_TYPE[type];
  let res = null;
  try { res = await window.ytsearch.search(q, { type }); } catch {}
  if (token !== searchToken) return;
  resultsEl.innerHTML = '';
  const first = ((res && res.items) || []).filter((it) => it.type === want);
  if (!first.length) {
    setStatus(res ? '검색 결과가 없습니다' : '검색하지 못했습니다 — 인터넷 연결을 확인해 주세요');
    return;
  }
  setStatus('');
  const container = document.createElement(type === 'videos' ? 'ol' : 'div');
  container.className = type === 'videos' ? 'v-list' : 'card-grid';
  resultsEl.appendChild(container);
  const seen = new Set();
  const add = (list) => {
    for (const it of list) {
      const key = it.id || it.listId;
      if (it.type !== want || seen.has(key)) continue;
      seen.add(key);
      container.appendChild(type === 'videos' ? videoRow(it) : type === 'playlists' ? playlistCard(it) : channelCard(it));
    }
  };
  add(first);
  let cont = res.continuation;
  const more = async () => {
    let next = null;
    try { next = await window.ytsearch.search(q, { type, continuation: cont }); } catch {}
    if (token !== searchToken || !next) return;
    add(next.items || []);
    cont = next.continuation;
    if (cont) attachLoadMore(resultsEl, more);
  };
  if (cont) attachLoadMore(resultsEl, more);
}

function show(params) {
  const q = (params.q || '').trim();
  const type = params.type || 'all';
  for (const t of tabs) t.classList.toggle('active', t.dataset.type === type);
  if (document.activeElement !== searchInput) searchInput.value = q;
  titleEl.textContent = q ? `"${q}" 검색 결과` : '검색';
  if (!q) {
    resultsEl.innerHTML = '';
    setStatus('위 검색창에 노래·가수·재생목록 이름을 입력하세요');
    shown = null;
    return;
  }
  if (shown && shown.q === q && shown.type === type) return; // 같은 결과로 돌아옴(뒤로 가기)
  shown = { q, type };
  const token = ++searchToken;
  resultsEl.innerHTML = '';
  setStatus('검색 중…');
  if (type === 'all') searchAll(q, token);
  else searchTyped(q, type, token);
}

export function initSearch() {
  registerPage('search', show);
  searchForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const q = searchInput.value.trim();
    if (!q) return;
    const cur = currentRoute();
    const type = cur.name === 'search' && cur.params.type ? cur.params.type : 'all';
    shown = null; // 같은 검색어를 다시 눌러도 새로 받는다
    navigate('search', { q, type });
    searchInput.blur();
  });
  for (const t of tabs) {
    t.addEventListener('click', () => {
      const q = (currentRoute().params.q || searchInput.value).trim();
      navigate('search', { q, type: t.dataset.type }, { replace: true });
    });
  }
  // Ctrl+K / Ctrl+F: 검색창으로
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && /^[kf]$/i.test(e.key)) {
      e.preventDefault();
      searchInput.focus();
      searchInput.select();
    }
  });
}
