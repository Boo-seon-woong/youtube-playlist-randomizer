// ── 홈 화면: 지금 재생 중인 곡, 최근 재생한 재생목록·폴더, 내 보관함 바로가기. 처음 쓰는 사람에겐 시작 안내 ──
import { on } from '../core/events.js';
import { playlists, isLocalOnly, localPlaylist } from '../core/playlists.js';
import { recent } from '../core/recent.js';
import { lyricsPublishedState } from '../core/now-playing.js';
import { activePlaylistName } from '../core/sources.js';
import { setLyricsView } from '../core/lyrics-view.js';
import { registerPage, navigate, currentRoute } from './router.js';
import { buildCard } from './library.js';
import { thumbUrl } from './library-items.js';
import { createPlaylistAt } from './sidebar.js';

const page = document.getElementById('home-page');

function greeting() {
  const h = new Date().getHours();
  if (h < 5) return '늦은 밤이에요';
  if (h < 12) return '좋은 아침이에요';
  if (h < 18) return '좋은 오후예요';
  return '좋은 저녁이에요';
}

function section(title, action) {
  const sec = document.createElement('section');
  sec.className = 'home-section';
  const head = document.createElement('div');
  head.className = 'section-head';
  const h = document.createElement('h3');
  h.textContent = title;
  head.appendChild(h);
  if (action) {
    const a = document.createElement('button');
    a.className = 'link-btn';
    a.textContent = action.label;
    a.onclick = action.onClick;
    head.appendChild(a);
  }
  const row = document.createElement('div');
  row.className = 'card-row';
  sec.append(head, row);
  return { sec, row };
}

// 최근 재생 기록의 폴더는 이름 경로로 저장돼 있다 — 지금 보관함에서 같은 경로의 폴더를 찾는다
function folderByPath(path) {
  let items = playlists;
  let found = null;
  for (const name of path) {
    found = items.find((it) => it.type === 'folder' && it.name === name);
    if (!found) return null;
    items = found.items;
  }
  return found;
}

function nowPlayingCard() {
  const s = lyricsPublishedState;
  const card = document.createElement('div');
  card.className = 'np-card';
  const img = document.createElement('img');
  img.src = thumbUrl(s.id);
  img.alt = '';
  const meta = document.createElement('div');
  meta.className = 'np-card-meta';
  const kicker = document.createElement('p');
  kicker.className = 'browse-kicker';
  kicker.textContent = activePlaylistName ? `지금 재생 중 · ${activePlaylistName}` : '지금 재생 중';
  const title = document.createElement('h3');
  title.textContent = s.title || s.id;
  const artist = document.createElement('p');
  artist.className = 'page-sub';
  artist.textContent = s.artist || '';
  const actions = document.createElement('div');
  actions.className = 'page-actions';
  const video = document.createElement('button');
  video.className = 'pill primary';
  video.textContent = '영상 보기';
  video.onclick = () => navigate('nowplaying');
  const lyrics = document.createElement('button');
  lyrics.className = 'pill';
  lyrics.textContent = '가사 보기';
  lyrics.onclick = () => { navigate('nowplaying'); setLyricsView(true); };
  actions.append(video, lyrics);
  meta.append(kicker, title, artist, actions);
  card.append(img, meta);
  return card;
}

function render() {
  page.innerHTML = '';
  const head = document.createElement('header');
  head.className = 'page-head';
  const h = document.createElement('h2');
  h.className = 'page-title';
  h.textContent = greeting();
  head.appendChild(h);
  page.appendChild(head);

  if (lyricsPublishedState.id) page.appendChild(nowPlayingCard());

  // 최근 재생 — 지금 보관함에 없는 폴더(이름이 바뀌었거나 지워진)는 건너뛴다
  const recentCards = [];
  for (const r of recent) {
    if (isLocalOnly(r) && !localPlaylist(r.listId)) continue; // 지운 앱 전용 재생목록 — 열어도 받을 원본이 없다
    if (r.kind === 'folder') {
      const folder = folderByPath(r.path);
      if (folder) recentCards.push(buildCard(folder, { draggable: false }));
    } else {
      recentCards.push(buildCard({ type: 'playlist', name: r.name, listId: r.listId, thumb: r.thumb }, { draggable: false, sub: '재생목록' }));
    }
  }
  if (recentCards.length) {
    const { sec, row } = section('최근 재생');
    row.append(...recentCards.slice(0, 8));
    page.appendChild(sec);
  }

  if (playlists.length) {
    const { sec, row } = section('내 보관함', { label: '모두 보기', onClick: () => navigate('library') });
    for (const it of playlists.slice(0, 12)) {
      if (it.type === 'playlist' && !it.listId) continue;
      row.appendChild(buildCard(it));
    }
    page.appendChild(sec);
  } else {
    // 처음 쓰는 사람: 무엇을 하면 되는지 바로 보여 준다
    const hello = document.createElement('div');
    hello.className = 'onboard';
    hello.innerHTML = '<h3>유튜브 재생목록으로 시작하기</h3><p>유튜브 재생목록 링크를 저장하면 언제든 셔플·폴더 재생과 가사를 함께 들을 수 있습니다. 로그인은 필요 없습니다.</p>';
    const actions = document.createElement('div');
    actions.className = 'page-actions';
    const add = document.createElement('button');
    add.className = 'pill primary';
    add.textContent = '재생목록 링크 추가';
    add.onclick = () => createPlaylistAt(playlists);
    const search = document.createElement('button');
    search.className = 'pill';
    search.textContent = '검색해서 찾기';
    search.onclick = () => document.getElementById('search-input').focus();
    actions.append(add, search);
    hello.appendChild(actions);
    page.appendChild(hello);
  }
}

export function initHome() {
  registerPage('home', render);
  const refresh = () => { if (currentRoute().name === 'home') render(); };
  on('library', refresh);
  on('nowplaying', refresh);
}
