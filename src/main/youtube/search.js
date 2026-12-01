// 유튜브 검색(동영상·재생목록)과 재생목록 단위 추천
const { ipcMain } = require('electron');
const { recommendForPlaylist } = require('../../lib/playlist-recs');
const { innertube } = require('./innertube');
const { lockupToItem, fetchPlaylistFirst } = require('./playlist');
const { createCatalog } = require('../../lib/youtube-catalog');

// 유튜브식 검색·채널·재생목록 정보 (로그인 중이면 같은 인증 헤더로)
const catalog = createCatalog({ innertube });

// 유튜브 동영상 검색 (비로그인도 동작, params는 동영상 필터)
function collectSearchVideos(node, out) {
  if (!node || typeof node !== 'object') return;
  if (node.videoRenderer) {
    const r = node.videoRenderer;
    if (r.videoId) {
      out.push({
        id: r.videoId,
        title: (r.title && r.title.runs && r.title.runs[0] && r.title.runs[0].text) || '',
        author: (r.ownerText && r.ownerText.runs && r.ownerText.runs[0] && r.ownerText.runs[0].text) || '',
        duration: (r.lengthText && r.lengthText.simpleText) || '',
      });
    }
    return;
  }
  if (node.lockupViewModel) {
    const item = lockupToItem(node.lockupViewModel);
    if (item) {
      let duration = '';
      try {
        const m = JSON.stringify(node.lockupViewModel.contentImage || '').match(/"text":"(\d+:[\d:]+)"/);
        if (m) duration = m[1];
      } catch {}
      out.push({ ...item, duration });
    }
    return;
  }
  for (const value of Object.values(node)) collectSearchVideos(value, out);
}

async function searchVideos(query) {
  const data = await innertube('search', { query, params: 'EgIQAQ%3D%3D' });
  const out = [];
  collectSearchVideos(data, out);
  return out.slice(0, 30);
}

// 재생목록 검색(비로그인도 동작, params는 재생목록 필터) — 추천(playlist-recs.js)이 "가수A 가수B"로 취향이 겹치는 재생목록을 찾는다
function collectSearchPlaylists(node, out) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) return node.forEach((v) => collectSearchPlaylists(v, out));
  const vm = node.lockupViewModel;
  if (vm && vm.contentType === 'LOCKUP_CONTENT_TYPE_PLAYLIST' && vm.contentId) {
    const meta = vm.metadata && vm.metadata.lockupMetadataViewModel;
    const m = JSON.stringify(vm.contentImage || '').match(/"text":"(?:동영상 )?([\d,]+)(?:개|\s*videos?)/);
    out.push({ listId: vm.contentId, title: (meta && meta.title && meta.title.content) || '', count: m ? Number(m[1].replace(/,/g, '')) : 0 });
    return;
  }
  for (const v of Object.values(node)) collectSearchPlaylists(v, out);
}

async function searchPlaylists(query) {
  const data = await innertube('search', { query, params: 'EgIQAw%3D%3D' }, { anonymous: true });
  const out = [];
  collectSearchPlaylists(data, out);
  return out;
}

// 재생목록 단위 추천 — 지금 재생 중인 재생목록(폴더 재생이면 전부)의 곡과 잘 어울리는 곡. 게스트도 동작한다.
// 예전엔 재생목록 browse의 '맞춤 동영상' 섹션을 썼는데 사실상 소유자·로그인 전용이라 게스트는 늘 비어 있었다.
const formatSeconds = (sec) => (sec > 0 ? `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}` : '');

async function fetchPlaylistRecs(p) {
  const tracks = (Array.isArray(p && p.tracks) ? p.tracks : []).slice(0, 5000)
    .map((t) => ({ id: String(t.id || ''), title: String(t.title || ''), author: String(t.author || ''), seconds: Number(t.seconds) || 0 }))
    .filter((t) => t.id && t.title);
  if (tracks.length < 2) return { items: [] };
  const items = await recommendForPlaylist(tracks, {
    searchPlaylists,
    fetchPlaylist: async (listId) => (await fetchPlaylistFirst(listId)).items,
  }, { exclude: p.exclude, excludeLists: p.excludeLists });
  return { items: items.map((it) => ({ ...it, duration: formatSeconds(it.seconds) })) };
}

function registerIpc() {
  ipcMain.handle('search:videos', (_event, query) => searchVideos(query));
  ipcMain.handle('recs:fetch', (_event, p) => fetchPlaylistRecs(p));
  ipcMain.handle('catalog:search', (_event, query, opts) => catalog.search(String(query || ''), opts || {}));
  ipcMain.handle('catalog:channel', (_event, channelId, opts) => catalog.channel(String(channelId || ''), opts || {}));
  ipcMain.handle('catalog:playlist', (_event, listId) => catalog.playlistInfo(String(listId || '')));
}

module.exports = { searchVideos, searchPlaylists, fetchPlaylistRecs, registerIpc };
