// 영상 단위 정보: 제목/아티스트(oEmbed + 디스크 캐시) · 음악 카드와 설명란(next 응답)
const { ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');
const { TITLE_CACHE_FILE } = require('../store');
const { innertube } = require('./innertube');

// 영상 제목/아티스트 조회: 유튜브 oEmbed(키 불필요) + 디스크 캐시
let titleCache = null;

async function fetchTitle(videoId) {
  try {
    const url = `https://www.youtube.com/oembed?url=${encodeURIComponent('https://www.youtube.com/watch?v=' + videoId)}&format=json`;
    const res = await fetch(url);
    if (!res.ok) return null;
    const data = await res.json();
    return data.title ? { title: data.title, author: data.author_name || '' } : null;
  } catch {
    return null;
  }
}

async function fetchTitles(ids) {
  if (!titleCache) {
    try {
      titleCache = JSON.parse(fs.readFileSync(TITLE_CACHE_FILE(), 'utf8'));
    } catch {
      titleCache = {};
    }
  }
  const result = {};
  const toFetch = [];
  for (const id of ids) {
    if (titleCache[id]) result[id] = titleCache[id];
    else toFetch.push(id);
  }
  await Promise.all(toFetch.map(async (id) => {
    const title = await fetchTitle(id);
    result[id] = title;
    if (title) titleCache[id] = title;
  }));
  if (toFetch.length > 0) {
    fs.mkdirSync(path.dirname(TITLE_CACHE_FILE()), { recursive: true });
    fs.writeFileSync(TITLE_CACHE_FILE(), JSON.stringify(titleCache));
  }
  return result;
}

// 유튜브가 영상에 등록한 저작권 음악 정보(설명란의 '음악' 카드: 곡명·아티스트·앨범). 영상 제목으로 못 찾을 때
// 마지막 수단으로 이 곡명/아티스트로 다시 검색한다. next 응답의 videoAttributeViewModel에 실려 있다.
const videoMusicCache = new Map();

// 같은 응답에서 영상 설명란도 함께 받는다 — 설명란에 적힌 가사는 "그 곡의 가사"일 가능성이 가장 높은 텍스트 가사다.
// 반환: { title, artist, description } (음악 카드가 없으면 title·artist는 빈 문자열)
async function fetchVideoMusicInfo(videoId) {
  if (!videoId) return null;
  if (videoMusicCache.has(videoId)) return videoMusicCache.get(videoId);
  let info = null;
  try {
    const data = await innertube('next', { videoId });
    const text = (x) => (x && (x.content || x.simpleText || (x.runs || []).map((r) => r.text).join(''))) || '';
    info = { title: '', artist: '', description: '' };
    (function walk(node) {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) return node.forEach(walk);
      if (node.attributedDescription && !info.description) info.description = text(node.attributedDescription);
      const vm = node.videoAttributeViewModel;
      if (vm && vm.title && !info.title) {
        info.title = text(vm.title) || String(vm.title);
        info.artist = text(vm.subtitle) || String(vm.subtitle || '');
      }
      for (const value of Object.values(node)) walk(value);
    })(data);
  } catch {}
  videoMusicCache.set(videoId, info);
  return info;
}

function registerIpc() {
  ipcMain.handle('titles:fetch', (_event, ids) => fetchTitles(ids));
}

// 업로더가 적은 원제·채널명(oEmbed는 언어를 가리지 않는다) — 가사 검색용. 표시 제목 캐시(titles.json)와 섞지 않는다
const originalTitleCache = new Map(); // videoId → Promise<{title, author}|null>
function fetchOriginalTitle(videoId) {
  if (!videoId) return Promise.resolve(null);
  if (!originalTitleCache.has(videoId)) {
    const promise = fetchTitle(videoId);
    originalTitleCache.set(videoId, promise);
    promise.then((info) => { if (!info) originalTitleCache.delete(videoId); });
  }
  return originalTitleCache.get(videoId);
}

module.exports = { fetchTitles, fetchVideoMusicInfo, fetchOriginalTitle, registerIpc };
