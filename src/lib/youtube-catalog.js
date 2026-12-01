// 유튜브 카탈로그(검색·채널·재생목록 정보) — 유튜브 웹의 필터 없는 검색처럼 동영상·채널·재생목록이 함께 나온다.
// Electron 비의존 순수 Node 모듈: 요청은 main이 넘기는 innertube(endpoint, body)로만 보낸다(로그인 상태면 main이
// 인증 헤더를 섞으므로 여기서는 신경 쓰지 않는다 — 기본은 게스트).
//
// 유튜브 응답 모양은 자주 바뀐다 — 경로를 박지 않고 트리를 재귀로 훑어 렌더러 이름으로 항목을 고른다.
// 신형 lockupViewModel(contentType으로 동영상/재생목록/앨범 구분)과 구형 videoRenderer·channelRenderer·
// playlistRenderer·gridVideoRenderer 등을 모두 읽는다. 쇼츠·광고·칩(필터 버튼)·참여 패널은 내려가지 않는다.
//
// 항목 모양(type으로 구분):
//   video    {type:'video', id, title, author, channelId, seconds, duration, views, published, thumb, live}
//   channel  {type:'channel', id, name, handle, avatar, subscribers, videoCount}
//   playlist {type:'playlist', listId, title, author, channelId, count, thumb, firstVideoId, kind}
//            kind: 'playlist' | 'album'(OLAK5uy_) | 'mix'(RD…, 재생목록 페이지가 없어 로컬 저장 불가) | 'podcast'

// 검색 필터 params(유튜브 검색 필터 메뉴의 값 그대로 — 2026-12 실측)
const SEARCH_PARAMS = { videos: 'EgIQAQ%3D%3D', channels: 'EgIQAg%3D%3D', playlists: 'EgIQAw%3D%3D' };

// 채널 탭 params(2026-12 실측). 응답의 탭 목록에서 URL 끝(/videos 등)으로 다시 찾아 쓰므로 바뀌어도 한 번 더 요청하면 된다.
const TAB_PARAMS = {
  home: 'EghmZWF0dXJlZPIGBAoCMgA%3D',
  videos: 'EgZ2aWRlb3PyBgQKAjoA',
  releases: 'EghyZWxlYXNlc_IGBQoDsgEA',
  playlists: 'EglwbGF5bGlzdHPyBgQKAkIA',
};
const TAB_KEYS = { featured: 'home', videos: 'videos', releases: 'releases', playlists: 'playlists', shorts: 'shorts', streams: 'streams', podcasts: 'podcasts', posts: 'posts', community: 'posts', search: 'search' };

// 내려가지 않는 노드: 쇼츠, 광고, 필터 칩, 참여 패널(채널 설명 등), 검색어 추천 카드
const SKIP_KEYS = new Set([
  'shortsLockupViewModel', 'reelShelfRenderer', 'reelItemRenderer', 'gridShelfViewModel',
  'adSlotRenderer', 'promotedSparklesWebRenderer', 'promotedVideoRenderer', 'searchPyvRenderer', 'compactPromotedVideoRenderer',
  'chipCloudRenderer', 'chipBarViewModel', 'feedFilterChipBarRenderer',
  'engagementPanelSectionListRenderer', 'horizontalCardListRenderer', 'menu', 'menuButton',
  'backstagePostThreadRenderer', 'postRenderer', 'movieRenderer',
]);

// ── 작은 도우미 ──

// 문자열 / {simpleText} / {runs} / {content} 어느 모양이든 글자로
function text(x) {
  if (x == null) return '';
  if (typeof x === 'string') return x;
  if (typeof x.simpleText === 'string') return x.simpleText;
  if (typeof x.content === 'string') return x.content;
  if (Array.isArray(x.runs)) return x.runs.map((r) => r.text || '').join('');
  return '';
}

// 노드 아래 첫 번째 값(재귀). pred(key, value)가 참인 값
function deepFind(node, pred) {
  if (!node || typeof node !== 'object') return undefined;
  for (const [k, v] of Object.entries(node)) {
    if (pred(k, v)) return v;
    const r = deepFind(v, pred);
    if (r !== undefined) return r;
  }
  return undefined;
}

// 노드 아래 첫 채널 id(browseEndpoint.browseId가 UC…)
const channelIdIn = (node) => deepFind(node, (k, v) => k === 'browseId' && typeof v === 'string' && /^UC[\w-]{20,}$/.test(v)) || '';
const videoIdIn = (node) => deepFind(node, (k, v) => k === 'videoId' && typeof v === 'string' && v.length === 11) || '';
const isShort = (node) => deepFind(node, (k) => k === 'reelWatchEndpoint') !== undefined;

const fixUrl = (u) => (typeof u === 'string' && u.startsWith('//') ? 'https:' + u : u || '');
// thumbnails/sources 배열에서 목록 칸에 충분한 크기(가로 320 이상 중 가장 작은 것, 없으면 가장 큰 것) — maxres(1280)는 낭비
function imageIn(node) {
  const arr = deepFind(node, (k, v) => (k === 'thumbnails' || k === 'sources') && Array.isArray(v) && v.length && v[0] && typeof v[0].url === 'string');
  if (!arr) return '';
  const bySize = [...arr].sort((a, b) => (a.width || 0) - (b.width || 0));
  return fixUrl((bySize.find((t) => (t.width || 0) >= 320) || bySize[bySize.length - 1]).url);
}

const TIME_RE = /^(?:\d+:)?\d{1,2}:\d{2}$/;
const toSeconds = (s) => (TIME_RE.test(String(s || '').trim()) ? String(s).trim().split(':').reduce((acc, p) => acc * 60 + Number(p), 0) : 0);
const videoThumb = (id) => (id ? `https://i.ytimg.com/vi/${id}/mqdefault.jpg` : '');

// "동영상 27개" / "2곡" / "27 videos" / "1,234 本の動画" → 숫자. 시간("1:11:17")·숫자 없는 배지("믹스 재생목록")는 null
function countFrom(s) {
  s = String(s || '');
  if (!s || s.includes(':')) return null;
  const m = s.replace(/[,.\s](?=\d{3}\b)/g, '').match(/\d+/);
  return m ? Number(m[0]) : null;
}

const VIEWS_RE = /조회수|시청|views?\b|watching|回視聴|視聴|人が視聴/i;
const SUBS_RE = /구독자|subscribers?|登録者/i;
const VIDEOS_RE = /동영상|videos?\b|本の動画/i;
const LIVE_RE = /^(?:live|라이브|ライブ|実況)$/i;

function playlistKind(listId, contentType) {
  if (/ALBUM/.test(contentType || '') || /^OLAK5uy_/.test(listId)) return 'album';
  if (/PODCAST/.test(contentType || '')) return 'podcast';
  if (/^RD/.test(listId)) return 'mix';
  return 'playlist';
}

// ── 항목 파서 ──

// 구형 videoRenderer / gridVideoRenderer / compactVideoRenderer
function videoFromRenderer(r) {
  if (!r.videoId || isShort(r.navigationEndpoint) || r.upcomingEventData) return null;
  const owner = r.ownerText || r.longBylineText || r.shortBylineText;
  const status = deepFind(r.thumbnailOverlays, (k) => k === 'thumbnailOverlayTimeStatusRenderer');
  const duration = text(r.lengthText) || text(status && status.text);
  const live = !duration && JSON.stringify(r.badges || '').includes('LIVE');
  return {
    type: 'video',
    id: r.videoId,
    title: text(r.title),
    author: text(owner),
    channelId: channelIdIn(owner),
    seconds: toSeconds(duration),
    duration: TIME_RE.test(duration) ? duration : '',
    views: text(r.viewCountText) || text(r.shortViewCountText),
    published: text(r.publishedTimeText),
    thumb: videoThumb(r.videoId),
    live,
  };
}

// lockupViewModel의 메타 줄 조각들(평평하게)
function lockupParts(meta) {
  const rows = (meta && meta.metadata && meta.metadata.contentMetadataViewModel && meta.metadata.contentMetadataViewModel.metadataRows) || [];
  return rows.map((row) => (row.metadataParts || []).map((p) => ({ text: text(p.text), channelId: channelIdIn(p.text) })));
}

// 썸네일 배지 글자들(재생시간 "3:31", "동영상 27개", "라이브", "믹스 재생목록")
function badgeTexts(contentImage) {
  const out = [];
  (function walk(n) {
    if (!n || typeof n !== 'object') return;
    if (n.thumbnailBadgeViewModel && typeof n.thumbnailBadgeViewModel.text === 'string') {
      out.push({ text: n.thumbnailBadgeViewModel.text, style: n.thumbnailBadgeViewModel.badgeStyle || '' });
    }
    for (const v of Object.values(n)) walk(v);
  })(contentImage);
  return out;
}

function videoFromLockup(vm) {
  if (isShort(vm.rendererContext) || isShort(vm.itemPlayback)) return null;
  const meta = vm.metadata && vm.metadata.lockupMetadataViewModel;
  const parts = lockupParts(meta).flat();
  const chPart = parts.find((p) => p.channelId);
  const views = parts.find((p) => VIEWS_RE.test(p.text));
  const published = parts.find((p) => p !== chPart && p !== views && p.text && !/^[•·]$/.test(p.text));
  const badges = badgeTexts(vm.contentImage);
  const time = badges.find((b) => TIME_RE.test(b.text));
  const live = badges.some((b) => LIVE_RE.test(b.text.trim()) || /LIVE/.test(b.style));
  if (!time && !live && badges.some((b) => /upcoming|예정|プレミア/i.test(b.text + b.style))) return null;
  return {
    type: 'video',
    id: vm.contentId,
    title: text(meta && meta.title),
    author: chPart ? chPart.text : '',
    channelId: chPart ? chPart.channelId : '',
    seconds: time ? toSeconds(time.text) : 0,
    duration: time ? time.text : '',
    views: views ? views.text : '',
    published: published ? published.text : '',
    thumb: videoThumb(vm.contentId),
    live,
  };
}

function playlistFromLockup(vm) {
  const meta = vm.metadata && vm.metadata.lockupMetadataViewModel;
  const rows = lockupParts(meta);
  const first = rows[0] || [];
  // 첫 줄 = [게시자, '재생목록'] 또는 채널 탭에서는 ['재생목록']만 — 조각이 하나뿐이면 종류 표기라 게시자가 아니다
  const owner = first.length >= 2 ? first[0] : null;
  const count = badgeTexts(vm.contentImage).map((b) => countFrom(b.text)).find((n) => n != null);
  const firstVideoId = videoIdIn(vm.itemPlayback) || videoIdIn(vm.contentImage) || videoIdIn(vm.rendererContext) || '';
  return {
    type: 'playlist',
    listId: vm.contentId,
    title: text(meta && meta.title),
    author: owner ? owner.text : '',
    channelId: owner ? owner.channelId : (first[0] && first[0].channelId) || '',
    count: count == null ? null : count,
    thumb: imageIn(vm.contentImage) || videoThumb(firstVideoId),
    firstVideoId,
    kind: playlistKind(vm.contentId, vm.contentType),
  };
}

// 구형 playlistRenderer / gridPlaylistRenderer / radioRenderer(믹스)
function playlistFromRenderer(r, mix) {
  if (!r.playlistId) return null;
  const owner = r.shortBylineText || r.longBylineText || r.ownerText;
  const ownerRuns = (owner && owner.runs) || [];
  const firstVideoId = videoIdIn(r.navigationEndpoint) || '';
  const count = r.videoCount != null ? countFrom(r.videoCount) : countFrom(text(r.videoCountText) || text(r.videoCountShortText) || text(r.thumbnailText));
  return {
    type: 'playlist',
    listId: r.playlistId,
    title: text(r.title),
    author: ownerRuns.length ? ownerRuns[0].text || '' : text(owner),
    channelId: channelIdIn(owner),
    count: count == null ? null : count,
    thumb: imageIn(r.thumbnails || r.thumbnail || r.thumbnailRenderer) || videoThumb(firstVideoId),
    firstVideoId,
    kind: mix ? 'mix' : playlistKind(r.playlistId),
  };
}

// channelRenderer: 핸들이 있는 채널은 subscriberCountText 칸에 "@핸들", videoCountText 칸에 구독자 수가 온다(실측)
function channelFromRenderer(r) {
  if (!r.channelId) return null;
  const fields = [text(r.subscriberCountText), text(r.videoCountText)];
  const url = deepFind(r.navigationEndpoint, (k) => k === 'canonicalBaseUrl') || '';
  const handle = fields.find((s) => s.startsWith('@')) || (/^\/@/.test(url) ? decodeURIComponent(url.slice(1)) : '');
  return {
    type: 'channel',
    id: r.channelId,
    name: text(r.title),
    handle,
    avatar: imageIn(r.thumbnail),
    subscribers: fields.find((s) => SUBS_RE.test(s)) || '',
    videoCount: fields.find((s) => VIDEOS_RE.test(s) && !SUBS_RE.test(s)) || '',
  };
}

// 신형 채널 lockup(아직 검색에는 안 나오지만 대비): contentId가 채널 id
function channelFromLockup(vm) {
  const meta = vm.metadata && vm.metadata.lockupMetadataViewModel;
  const parts = lockupParts(meta).flat().map((p) => p.text);
  return {
    type: 'channel',
    id: vm.contentId,
    name: text(meta && meta.title),
    handle: parts.find((s) => s.startsWith('@')) || '',
    avatar: imageIn(vm.contentImage),
    subscribers: parts.find((s) => SUBS_RE.test(s)) || '',
    videoCount: parts.find((s) => VIDEOS_RE.test(s) && !SUBS_RE.test(s)) || '',
  };
}

// 검색의 아티스트 카드(officialCardViewModel.header.pageHeaderViewModel — 2026-12 실험 모양, channelRenderer 대신 나온다)
function channelFromPageHeader(phv) {
  const subIds = deepFind(phv, (k, v) => k === 'channelIds' && Array.isArray(v) && typeof v[0] === 'string');
  // 구독 버튼의 채널 id, 없으면 동그란 프로필 사진일 때만 링크의 채널 id(재생목록 머리말을 채널로 오인하지 않게)
  const id = (subIds && subIds[0]) || (JSON.stringify(phv.image || '').includes('CIRCLE') ? channelIdIn(phv) : '');
  if (!id) return null;
  const parts = [];
  (function walk(n) {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n.metadataParts)) n.metadataParts.forEach((p) => parts.push(text(p.text)));
    for (const v of Object.values(n)) walk(v);
  })(phv.metadata);
  return {
    type: 'channel',
    id,
    name: text(deepFind(phv.title, (k) => k === 'text')),
    handle: parts.find((s) => s.startsWith('@')) || '',
    avatar: imageIn(phv.image),
    subscribers: parts.find((s) => SUBS_RE.test(s)) || '',
    videoCount: parts.find((s) => VIDEOS_RE.test(s) && !SUBS_RE.test(s)) || '',
  };
}

function itemFrom(key, v) {
  switch (key) {
    case 'pageHeaderViewModel':
      return channelFromPageHeader(v);
    case 'videoRenderer':
    case 'gridVideoRenderer':
    case 'compactVideoRenderer':
      return videoFromRenderer(v);
    case 'lockupViewModel': {
      const t = v.contentType || '';
      if (!v.contentId) return null;
      if (t === 'LOCKUP_CONTENT_TYPE_VIDEO') return videoFromLockup(v);
      if (/PLAYLIST|ALBUM|PODCAST/.test(t)) return playlistFromLockup(v);
      if (/CHANNEL/.test(t)) return channelFromLockup(v);
      return null;
    }
    case 'channelRenderer':
    case 'gridChannelRenderer':
      return channelFromRenderer(v);
    case 'playlistRenderer':
    case 'gridPlaylistRenderer':
    case 'compactPlaylistRenderer':
      return playlistFromRenderer(v, false);
    case 'radioRenderer':
    case 'compactRadioRenderer':
      return playlistFromRenderer(v, true);
    default:
      return undefined; // 항목 렌더러가 아님 — 안으로 내려간다
  }
}

const itemKey = (it) => (it.type === 'playlist' ? 'p:' + it.listId : it.type[0] + ':' + it.id);

// 트리를 훑어 항목(나온 순서대로, 페이지 안 중복 제거)과 "더 보기" 토큰(목록 끝의 마지막 것)을 모은다
function collect(root) {
  const items = [];
  const seen = new Set();
  let continuation = null;
  (function walk(n) {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) return n.forEach(walk);
    for (const [k, v] of Object.entries(n)) {
      if (SKIP_KEYS.has(k) || !v || typeof v !== 'object') continue;
      if (k === 'continuationItemRenderer' || k === 'continuationItemViewModel') {
        const tok = deepFind(v, (kk, vv) => kk === 'token' && typeof vv === 'string');
        if (tok) continuation = tok;
        continue;
      }
      const it = itemFrom(k, v);
      if (it === undefined) { walk(v); continue; }
      if (it && !seen.has(itemKey(it))) {
        seen.add(itemKey(it));
        items.push(it);
      }
    }
  })(root);
  return { items, continuation };
}

// 결과 본문: 이어받기 응답이면 onResponseReceived*, 채널·재생목록이면 선택된 탭 내용, 검색이면 contents.
// 머리말(header)·참여 패널의 토큰을 다음 페이지로 오인하지 않게 본문만 훑는다.
function contentRoot(data) {
  if (!data || typeof data !== 'object') return null;
  if (data.onResponseReceivedCommands || data.onResponseReceivedActions || data.onResponseReceivedEndpoints) {
    return [data.onResponseReceivedCommands, data.onResponseReceivedActions, data.onResponseReceivedEndpoints];
  }
  const tab = selectedTab(data);
  if (tab) return tab.content;
  return data.contents;
}

// 탭 params는 protobuf — 첫 필드(0x12, 길이, 글자)가 탭 이름("videos", "featured"…). URL이 없을 때의 예비 수단
function tabNameFromParams(params) {
  try {
    const b = Buffer.from(decodeURIComponent(String(params || '')).replace(/-/g, '+').replace(/_/g, '/'), 'base64');
    return b[0] === 0x12 && b[1] > 0 ? b.subarray(2, 2 + b[1]).toString('latin1') : '';
  } catch {
    return '';
  }
}

function tabsOf(data) {
  const out = [];
  (function walk(n) {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) return n.forEach(walk);
    for (const [k, v] of Object.entries(n)) {
      if ((k === 'tabRenderer' || k === 'expandableTabRenderer') && v && typeof v === 'object') {
        const url = deepFind(v.endpoint, (kk) => kk === 'url') || '';
        const be = v.endpoint && v.endpoint.browseEndpoint;
        const seg = String(url).split('?')[0].split('/').pop() || tabNameFromParams(be && be.params);
        out.push({ key: TAB_KEYS[seg] || seg, title: v.title || '', params: (be && be.params) || '', selected: !!v.selected, renderer: v });
        continue;
      }
      if (k === 'header' || SKIP_KEYS.has(k)) continue;
      walk(v);
    }
  })(data.contents);
  return out;
}

function selectedTab(data) {
  const t = tabsOf(data).find((x) => x.selected);
  return t ? t.renderer : null;
}

// ── 응답 파서(시험에서 바로 부른다) ──

function parseSearch(data) {
  return collect(contentRoot(data));
}

function parseChannelHeader(data) {
  const md = (data.metadata && data.metadata.channelMetadataRenderer) || {};
  const h = { id: md.externalId || '', name: md.title || '', handle: '', avatar: imageIn(md.avatar), banner: '', subscribers: '', videoCount: '', description: md.description || '' };
  const vanity = String(md.vanityChannelUrl || '').match(/\/(@[^/?]+)/);
  if (vanity) h.handle = decodeURIComponent(vanity[1]);
  const header = data.header || {};
  const phv = deepFind(header, (k) => k === 'pageHeaderViewModel');
  if (phv) {
    h.name = text(deepFind(phv.title, (k) => k === 'text')) || h.name;
    h.avatar = imageIn(phv.image) || h.avatar;
    h.banner = imageIn(phv.banner);
    const parts = [];
    (function walk(n) {
      if (!n || typeof n !== 'object') return;
      if (Array.isArray(n.metadataParts)) n.metadataParts.forEach((p) => parts.push(text(p.text)));
      for (const v of Object.values(n)) walk(v);
    })(phv.metadata);
    h.handle = parts.find((s) => s.startsWith('@')) || h.handle;
    h.subscribers = parts.find((s) => SUBS_RE.test(s)) || '';
    h.videoCount = parts.find((s) => VIDEOS_RE.test(s) && !SUBS_RE.test(s)) || '';
  }
  const c4 = header.c4TabbedHeaderRenderer; // 구형 머리말
  if (c4) {
    h.id = c4.channelId || h.id;
    h.name = c4.title || h.name;
    h.avatar = imageIn(c4.avatar) || h.avatar;
    h.banner = imageIn(c4.banner) || h.banner;
    h.handle = text(c4.channelHandleText) || h.handle;
    h.subscribers = text(c4.subscriberCountText) || h.subscribers;
    h.videoCount = text(c4.videosCountText) || h.videoCount;
  }
  return h;
}

// 채널 탭 응답: 머리말 + 탭 목록 + 선택된 탭의 항목. 채널 탭의 동영상·재생목록은 게시자 칸이 비어 있어 채널 이름으로 채운다.
function parseChannel(data) {
  const header = parseChannelHeader(data);
  const tabs = tabsOf(data);
  const sel = tabs.find((t) => t.selected);
  const { items, continuation } = collect(contentRoot(data));
  fillOwner(items, header);
  return { header, tab: sel ? sel.key : '', tabs: tabs.map((t) => t.key), items, continuation };
}

function fillOwner(items, header) {
  if (!header || !header.id) return;
  for (const it of items) {
    if (it.type === 'channel') continue;
    if (!it.author && (!it.channelId || it.channelId === header.id)) {
      it.author = header.name;
      it.channelId = header.id;
    }
  }
}

// 인기순 칩의 이어받기 토큰(동영상 탭 머리의 '최신순/인기순/날짜순' — 글자로 찾고 없으면 두 번째 칩)
function popularChipToken(data) {
  const chips = [];
  (function walk(n) {
    if (!n || typeof n !== 'object') return;
    if (n.chipViewModel) chips.push(n.chipViewModel);
    if (n.chipCloudChipRenderer) chips.push(n.chipCloudChipRenderer);
    for (const v of Object.values(n)) walk(v);
  })(selectedTab(data));
  const chip = chips.find((c) => /인기|popular|人気/i.test(text(c.text) || c.text || '')) || chips[1];
  return chip ? deepFind(chip, (k, v) => k === 'token' && typeof v === 'string') || null : null;
}

// 재생목록 정보(로컬 재생목록으로 저장할 때): browse VL<id> 응답
function parsePlaylistInfo(data, listId) {
  if (!data || typeof data !== 'object') return null;
  const md = (data.metadata && data.metadata.playlistMetadataRenderer) || {};
  const mf = (data.microformat && data.microformat.microformatDataRenderer) || {};
  const header = data.header || {};
  const phv = deepFind(header, (k) => k === 'pageHeaderViewModel');
  const plh = header.playlistHeaderRenderer;
  const sidebar = deepFind(data.sidebar, (k) => k === 'playlistSidebarPrimaryInfoRenderer');
  const ownerR = deepFind(data.sidebar, (k) => k === 'videoOwnerRenderer');
  const title = md.title || mf.title || (phv && text(deepFind(phv.title, (k) => k === 'text'))) || (plh && text(plh.title)) || '';
  if (!title) return null;

  let author = '';
  let channelId = '';
  if (ownerR) {
    author = text(ownerR.title);
    channelId = channelIdIn(ownerR);
  } else if (phv) {
    // "게시자: 이름"(by …) 조각 — 채널 링크가 걸린 첫 조각
    const part = deepFind(phv.metadata, (k, v) => k === 'text' && v && typeof v.content === 'string' && channelIdIn(v));
    if (part) { author = part.content.replace(/^(게시자|by|作成者)\s*[:：]?\s*/i, ''); channelId = channelIdIn(part); }
  }
  if (!author && plh) author = text(plh.ownerText) || text(plh.subtitle).split(/\s*[•·]\s*/)[0];

  // 곡 수: 사이드바 stats[0]("동영상 27개") → 머리말 numVideosText → 머리말 메타 조각
  let count = null;
  if (sidebar && Array.isArray(sidebar.stats)) count = countFrom(text(sidebar.stats[0]));
  if (count == null && plh) count = countFrom(text(plh.numVideosText));
  if (count == null && phv) {
    const s = deepFind(phv.metadata, (k, v) => k === 'content' && typeof v === 'string' && VIDEOS_RE.test(v) && /\d/.test(v));
    if (s) count = countFrom(s);
  }
  const { items } = collect(contentRoot(data));
  const first = items.find((it) => it.type === 'video');
  const firstVideoId = first ? first.id : '';
  const id = listId || String(md.playUrl || mf.urlCanonical || '').split('list=')[1] || '';
  return {
    type: 'playlist',
    listId: id,
    title,
    author,
    channelId,
    count,
    thumb: imageIn(mf.thumbnail) || videoThumb(firstVideoId),
    firstVideoId,
    kind: playlistKind(id),
  };
}

// ── 요청 묶음 ──

// innertube(endpoint, body) → 응답 JSON. main의 innertube()를 그대로 넘기면 된다.
function createCatalog({ innertube }) {
  if (typeof innertube !== 'function') throw new Error('createCatalog: innertube 함수가 필요합니다');

  // type: 'all'(기본, 유튜브 필터 없는 검색) | 'videos' | 'channels' | 'playlists'
  async function search(query, opts = {}) {
    const data = opts.continuation
      ? await innertube('search', { continuation: opts.continuation })
      : await innertube('search', { query: String(query || ''), ...(SEARCH_PARAMS[opts.type] ? { params: SEARCH_PARAMS[opts.type] } : {}) });
    return parseSearch(data);
  }

  // tab: 'videos'(기본, 최신순) | 'popular'(인기순) | 'releases'(발표곡 — 앨범·싱글) | 'playlists' | 'home'
  // continuation이 있으면 그 탭의 다음 페이지만({items, continuation}).
  // 채널에 그 탭이 없으면(예: '- Topic' 채널은 홈 탭뿐) 유튜브가 고른 탭의 내용을 돌려주고 tab에 실제 탭을 적는다.
  async function channel(channelId, opts = {}) {
    if (opts.continuation) {
      const page = collect(contentRoot(await innertube('browse', { continuation: opts.continuation })));
      // 채널 탭 항목은 게시자 칸이 비어 있다 — id만 채운다(이름은 첫 페이지 header.name)
      for (const it of page.items) if (it.type !== 'channel' && !it.channelId) it.channelId = channelId;
      return page;
    }
    const want = opts.tab || 'videos';
    const base = want === 'popular' ? 'videos' : want;
    let data = await innertube('browse', { browseId: channelId, ...(TAB_PARAMS[base] ? { params: TAB_PARAMS[base] } : {}) });
    let tabs = tabsOf(data);
    const sel = tabs.find((t) => t.selected);
    const target = tabs.find((t) => t.key === base);
    // 박아 둔 params가 낡았으면 응답의 탭 목록에 있는 params로 한 번 더
    if (target && (!sel || sel.key !== base) && target.params && target.params !== TAB_PARAMS[base]) {
      data = await innertube('browse', { browseId: channelId, params: target.params });
      tabs = tabsOf(data);
    }
    const result = parseChannel(data);
    if (want === 'popular' && result.tab === 'videos') {
      const tok = popularChipToken(data);
      if (tok) {
        const page = collect(contentRoot(await innertube('browse', { continuation: tok })));
        fillOwner(page.items, result.header);
        return { ...result, tab: 'popular', items: page.items, continuation: page.continuation };
      }
    }
    return result;
  }

  async function playlistInfo(listId) {
    const id = String(listId || '').replace(/^VL/, '');
    if (!id || /^RD/.test(id)) return null; // 믹스는 재생목록 페이지가 없다
    return parsePlaylistInfo(await innertube('browse', { browseId: 'VL' + id }), id);
  }

  return { search, channel, playlistInfo };
}

module.exports = { createCatalog, parseSearch, parseChannel, parsePlaylistInfo, SEARCH_PARAMS, TAB_PARAMS };
