const { ipcMain } = require('electron');
const { UA, authHeaders, findToken } = require('./innertube');
const L = require('../lyrics/state');

// 재생목록 전체 곡 목록 수집: iframe 플레이어의 getPlaylist()는 200곡까지만 노출하므로
// 재생목록 페이지의 ytInitialData를 파싱하고 continuation API를 따라가 전곡을 가져온다.
// 첫 페이지와 continuation을 별도 IPC로 나눠, 렌더러가 첫 ~100곡으로 즉시 재생을 시작하고
// 나머지는 백그라운드로 스트리밍한다. 신형 lockupViewModel / 구형 playlistVideoRenderer 모두 지원.
function lockupToItem(vm) {
  if (!vm.contentId || (vm.contentType && vm.contentType !== 'LOCKUP_CONTENT_TYPE_VIDEO')) return null;
  const meta = vm.metadata && vm.metadata.lockupMetadataViewModel;
  const title = meta && meta.title && meta.title.content;
  let author = '';
  try {
    author = meta.metadata.contentMetadataViewModel.metadataRows[0].metadataParts[0].text.content || '';
  } catch {}
  // 길이는 썸네일 배지("3:45")에 있다 — 다음 곡 가사를 미리 찾을 때 재생시간 비교에 쓴다
  let seconds = 0;
  try {
    const m = JSON.stringify(vm.contentImage || '').match(/"text":"((?:\d+:)?\d{1,2}:\d{2})"/);
    if (m) seconds = m[1].split(':').reduce((acc, part) => acc * 60 + Number(part), 0);
  } catch {}
  return { id: vm.contentId, title: title || '', author, seconds };
}

function rendererToItem(r) {
  if (!r.videoId || r.isPlayable === false) return null;
  const title = r.title && r.title.runs && r.title.runs[0] && r.title.runs[0].text;
  const author = r.shortBylineText && r.shortBylineText.runs && r.shortBylineText.runs[0] && r.shortBylineText.runs[0].text;
  return { id: r.videoId, title: title || '', author: author || '', seconds: Number(r.lengthSeconds) || 0 };
}

// 재생목록 응답에는 곡 목록 말고도 "맞춤 동영상" 같은 섹션이 함께 실려 있고, 섹션마다 자기
// continuation 토큰을 갖는다. 트리 전체를 훑으면 두 가지가 어긋난다(실측):
//   1) 섹션의 추천 영상이 재생목록 곡으로 딸려 들어온다 → 실제보다 곡이 많아짐
//   2) 100곡 이하 재생목록은 곡 목록 토큰이 아예 없어서, 처음 발견된 섹션 토큰을 다음 페이지로
//      오인해 따라간다(50곡·25곡짜리 목록에서 확인) → 추천 곡이 뒤에 붙고, 반대로 토큰 순서가
//      바뀌면 남은 곡을 못 받아 실제보다 곡이 적어짐
// 그래서 "영상 항목이 들어 있는 첫 배열"만 재생목록 본문으로 보고, 그 배열 안의 continuation만
// 다음 페이지로 삼는다. 배열 단위 규칙이라 lockupViewModel/playlistVideoRenderer 어느 쪽이든,
// 노드 경로가 바뀌어도 동작한다.
function playlistItemFrom(child) {
  if (!child || typeof child !== 'object') return null;
  if (child.lockupViewModel) return lockupToItem(child.lockupViewModel);
  if (child.playlistVideoRenderer) return rendererToItem(child.playlistVideoRenderer);
  return null;
}

function isVideoNode(child) {
  return !!(child && typeof child === 'object' && (child.lockupViewModel || child.playlistVideoRenderer));
}

function isContinuationNode(child) {
  return !!(child && typeof child === 'object' && (child.continuationItemViewModel || child.continuationItemRenderer));
}

function collectPlaylistNodes(node, out) {
  if (!node || typeof node !== 'object' || out.done) return;
  if (Array.isArray(node)) {
    const items = [];
    let token = null;
    let videoArray = false;
    for (const child of node) {
      if (isVideoNode(child)) {
        videoArray = true;
        const item = playlistItemFrom(child);
        if (item) items.push(item); // 비공개·삭제된 곡(재생 불가)은 여기서 걸러진다
        continue;
      }
      if (isContinuationNode(child)) {
        if (!token) token = findToken(child.continuationItemViewModel || child.continuationItemRenderer);
        continue;
      }
      collectPlaylistNodes(child, out);
      if (out.done) return;
    }
    if (videoArray) {
      out.items.push(...items);
      out.continuation = token;
      out.done = true; // 첫 영상 배열이 재생목록 본문 — 뒤따르는 추천 섹션은 보지 않는다
    }
    return;
  }
  for (const value of Object.values(node)) {
    collectPlaylistNodes(value, out);
    if (out.done) return;
  }
}

// 첫 페이지(~100곡)만 파싱해 즉시 반환 — 렌더러는 이 시점에 바로 재생을 시작하고,
// 나머지는 cont 정보로 fetchPlaylistMore를 반복 호출해 백그라운드로 이어 받는다.
async function fetchPlaylistFirst(listId) {
  const res = await fetch(`https://www.youtube.com/playlist?list=${listId}&hl=ko`, {
    headers: { 'User-Agent': UA, 'Accept-Language': 'ko,en;q=0.8', ...(await authHeaders()) },
  });
  if (!res.ok) throw new Error('playlist page HTTP ' + res.status);
  const html = await res.text();
  const keyMatch = html.match(/"INNERTUBE_API_KEY":"([^"]+)"/);
  const verMatch = html.match(/"INNERTUBE_CONTEXT_CLIENT_VERSION":"([^"]+)"/);
  const dataMatch = html.match(/ytInitialData\s*=\s*(\{.+?\})\s*;\s*<\/script>/s);
  if (!keyMatch || !dataMatch) throw new Error('playlist page parse failed');

  const out = { items: [], continuation: null, done: false };
  collectPlaylistNodes(JSON.parse(dataMatch[1]), out);
  return {
    items: out.items,
    cont: out.continuation
      ? { token: out.continuation, key: keyMatch[1], clientVersion: verMatch ? verMatch[1] : '2.20240701.00.00' }
      : null,
  };
}

// continuation 한 단계(다음 ~100곡)만 따라간다
async function fetchPlaylistMore(cont) {
  const res = await fetch(`https://www.youtube.com/youtubei/v1/browse?key=${cont.key}&prettyPrint=false`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': UA, ...(await authHeaders()) },
    body: JSON.stringify({
      context: { client: { clientName: 'WEB', clientVersion: cont.clientVersion, hl: 'ko' } },
      continuation: cont.token,
    }),
  });
  if (!res.ok) throw new Error('continuation HTTP ' + res.status);
  const out = { items: [], continuation: null, done: false };
  collectPlaylistNodes(await res.json(), out);
  return {
    items: out.items,
    cont: out.continuation ? { ...cont, token: out.continuation } : null,
  };
}

// 헤더의 "동영상 N개" 텍스트에서 총 곡 수 추출. 완전일치로만 매칭해야 한다 —
// 페이지 전체에는 UI 언어팩의 "동영상 1개..." 같은 가짜 매치가 앞서 존재한다.
function findVideoCountText(node) {
  if (!node || typeof node !== 'object') return null;
  for (const value of Object.values(node)) {
    if (typeof value === 'string') {
      const m = value.match(/^동영상\s*([\d,]+)개$/) || value.match(/^([\d,]+)개의\s*동영상$/) || value.match(/^([\d,]+)\s*videos?$/);
      if (m) return parseInt(m[1].replace(/,/g, ''), 10);
    } else {
      const found = findVideoCountText(value);
      if (found != null) return found;
    }
  }
  return null;
}

// 사이드바 표시용 경량 메타: 재생목록 첫 페이지만 요청해 첫 곡 ID(썸네일용)와 총 곡 수를 얻는다
async function fetchPlaylistMeta(listId) {
  const res = await fetch(`https://www.youtube.com/playlist?list=${listId}&hl=ko`, {
    headers: { 'User-Agent': UA, 'Accept-Language': 'ko,en;q=0.8', ...(await authHeaders()) },
  });
  if (!res.ok) return null;
  const html = await res.text();
  const dataMatch = html.match(/ytInitialData\s*=\s*(\{.+?\})\s*;\s*<\/script>/s);
  const out = { items: [], continuation: null };
  let count = null;
  if (dataMatch) {
    try {
      const data = JSON.parse(dataMatch[1]);
      collectPlaylistNodes(data, out);
      // 곡 수 텍스트는 헤더(신형 pageHeaderViewModel) 서브트리에서만 찾는다
      count = findVideoCountText(data.header);
      if (count == null) count = findVideoCountText(data.sidebar);
    } catch {}
  }
  if (count == null && out.items.length > 0 && !out.continuation) count = out.items.length;
  return { firstVideoId: out.items.length > 0 ? out.items[0].id : null, count };
}

function registerIpc() {
  // 로컬 재생목록의 곡 목록을 가사 저장소에 알린다(끝까지 받으면 빠진 곡의 가사를 지운다)
  ipcMain.handle('playlist:fetchFirst', async (_event, listId) => {
    const r = await fetchPlaylistFirst(listId);
    if (L.store) {
      const ids = (r.items || []).map((it) => it && it.id).filter(Boolean);
      L.store.beginScan(String(listId), ids);
      if (!r.cont) L.store.addScan(String(listId), [], true);
    }
    if (r.cont) r.cont.listId = String(listId);
    return r;
  });
  ipcMain.handle('playlist:fetchMore', async (_event, cont) => {
    const r = await fetchPlaylistMore(cont);
    if (L.store && cont && cont.listId) L.store.addScan(cont.listId, (r.items || []).map((it) => it && it.id).filter(Boolean), !r.cont);
    return r;
  });
  ipcMain.handle('playlist:meta', (_event, listId) => fetchPlaylistMeta(listId));
}

module.exports = { lockupToItem, fetchPlaylistFirst, fetchPlaylistMore, fetchPlaylistMeta, registerIpc };
