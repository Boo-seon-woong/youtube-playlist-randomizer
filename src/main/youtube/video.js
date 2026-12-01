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

module.exports = { fetchTitles, fetchVideoMusicInfo, registerIpc };
