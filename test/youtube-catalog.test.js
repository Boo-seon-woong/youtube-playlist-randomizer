// youtube-catalog.js 파서 시험 — 픽스처는 2026-12 실제 InnerTube 응답(익명, hl=ko)을 파서가 쓰는 만큼만 줄인 것
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createCatalog, parseSearch, parseChannel, parsePlaylistInfo, SEARCH_PARAMS } = require('../src/lib/youtube-catalog');

const fx = (name) => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'catalog', name + '.json'), 'utf8'));
const IU = 'UC3SyT4_WLHzN7JmHQwKQZww';
const ids = (items) => items.map((i) => i.id || i.listId);

test('unfiltered search mixes channel, videos and playlists (legacy channelRenderer shape)', () => {
  const r = parseSearch(fx('search-all'));
  assert.deepEqual(r.items[0], {
    type: 'channel', id: IU, name: '이지금 [IU Official]', handle: '@dlwlrma',
    avatar: r.items[0].avatar, subscribers: '구독자 1040만명', videoCount: '',
  });
  assert.match(r.items[0].avatar, /^https:\/\/yt3\./);
  const v = r.items.find((i) => i.id === 'RdUV9Ms5GM4');
  assert.deepEqual(v, {
    type: 'video', id: 'RdUV9Ms5GM4', title: "IU 'Dear my crazy soulmate' MV", author: '이지금 [IU Official]', channelId: IU,
    seconds: 211, duration: '3:31', views: '조회수 61,967,552회', published: '2개월 전',
    thumb: 'https://i.ytimg.com/vi/RdUV9Ms5GM4/mqdefault.jpg', live: false,
  });
  const mix = r.items.find((i) => i.type === 'playlist');
  assert.equal(mix.listId, 'RDEM79RRQ105L7V61p68gX8ahw');
  assert.equal(mix.kind, 'mix');
  assert.equal(mix.count, null);
  assert.ok(r.continuation && r.continuation.length > 20);
});

test('shorts shelves are skipped and ids are unique within a page', () => {
  for (const name of ['search-all', 'search-all-card', 'search-continuation']) {
    const r = parseSearch(fx(name));
    const keys = r.items.map((i) => i.type + (i.id || i.listId));
    assert.equal(new Set(keys).size, keys.length, name);
    // 쇼츠 그리드의 영상은 lengthText가 없다 — 하나라도 섞였으면 재생시간 0인 영상이 생긴다
    assert.ok(r.items.filter((i) => i.type === 'video').every((i) => i.seconds > 0 || i.live), name);
  }
});

test('artist card search shape (officialCardViewModel) yields the channel and its lockup videos', () => {
  const r = parseSearch(fx('search-all-card'));
  assert.equal(r.items[0].type, 'channel');
  assert.equal(r.items[0].id, IU);
  assert.equal(r.items[0].name, '아이유');
  assert.equal(r.items[0].handle, '@dlwlrma');
  assert.equal(r.items[0].subscribers, '구독자 1040만명');
  assert.equal(r.items[0].videoCount, '동영상 610개');
  const lockupVideo = r.items.find((i) => i.id === 'e_BV2nE3AoU'); // 카드 안 가로 선반(lockupViewModel)
  assert.equal(lockupVideo.author, '이지금 [IU Official]');
  assert.equal(lockupVideo.channelId, IU);
  assert.equal(lockupVideo.seconds, 123);
  assert.ok(r.items.some((i) => i.type === 'playlist' && i.kind === 'playlist'));
});

test('search continuation page parses appended items and the next token', () => {
  const r = parseSearch(fx('search-continuation'));
  assert.ok(r.items.length >= 5);
  assert.ok(r.items.every((i) => i.type === 'video' && i.title && i.author && i.channelId));
  assert.ok(r.continuation);
});

test('playlist-filtered search: owner, count, first video, thumbnail', () => {
  const r = parseSearch(fx('search-playlists'));
  const p = r.items[0];
  assert.deepEqual({ ...p, thumb: undefined }, {
    type: 'playlist', listId: 'PLxhgfZjTcCPRhvppzNLwRUlOyMBLF9n7M', title: '노래모음 아이유 (IU) - Best Songs 20곡 [광고없음]',
    author: '발라드 명곡 모음 - PlayList', channelId: 'UC3GL81nTKPxOWHYx3bOsJdA', count: 27, thumb: undefined,
    firstVideoId: 'Be3wk6837TI', kind: 'playlist',
  });
  assert.match(p.thumb, /i\.ytimg\.com\/vi\/Be3wk6837TI\//);
  assert.ok(r.items.filter((i) => i.type === 'playlist').every((i) => i.count > 0 && i.firstVideoId));
});

test('channel-filtered search includes Topic channels (no handle)', () => {
  const r = parseSearch(fx('search-channels'));
  assert.deepEqual(ids(r.items).slice(0, 2), ['UCvpredjG93ifbCP1Y77JyFA', 'UCI6B8NkZKqlFWoiC_xE-hzA']);
  assert.equal(r.items[0].handle, '@YOASOBI_Official');
  assert.equal(r.items[1].name, 'YOASOBI - Topic');
  assert.equal(r.items[1].handle, '');
});

test('channel videos tab: header, tab list, owner filled from header', () => {
  const r = parseChannel(fx('channel-videos'));
  assert.equal(r.tab, 'videos');
  assert.deepEqual(r.tabs, ['home', 'videos', 'shorts', 'releases', 'playlists', 'posts', 'search']);
  assert.equal(r.header.id, IU);
  assert.equal(r.header.name, '이지금 [IU Official]');
  assert.equal(r.header.handle, '@dlwlrma');
  assert.equal(r.header.subscribers, '구독자 1040만명');
  assert.equal(r.header.videoCount, '동영상 610개');
  assert.match(r.header.avatar, /^https:/);
  assert.match(r.header.banner, /^https:/);
  assert.ok(r.items.length >= 5 && r.items.every((i) => i.type === 'video' && i.author === r.header.name && i.channelId === IU && i.seconds > 0 && i.views && i.published));
  assert.ok(r.continuation, '탭 머리말·설명 패널이 아니라 목록 끝의 토큰');
});

test('channel popular (chip continuation) and releases/playlists tabs', () => {
  const pop = parseSearch(fx('channel-popular'));
  assert.equal(pop.items[0].id, 'JleoAppaxi0');
  assert.equal(pop.items[0].views, '조회수 1.1억회');

  const rel = parseChannel(fx('channel-releases'));
  assert.equal(rel.tab, 'releases');
  assert.ok(rel.items.every((i) => i.type === 'playlist' && i.kind === 'album' && i.count > 0 && i.firstVideoId));
  assert.equal(rel.items[1].title, "IU 5th Album 'LILAC'");
  // 앨범 안의 childVideoRenderer가 동영상으로 새어 나오지 않는다
  assert.equal(rel.items.filter((i) => i.type === 'video').length, 0);

  const pl = parseChannel(fx('channel-playlists'));
  assert.equal(pl.tab, 'playlists');
  assert.equal(pl.continuation, null);
  assert.deepEqual(pl.items[0], {
    type: 'playlist', listId: 'PLcvvkF9wk-hs', title: '이 별로부터', author: '이지금 [IU Official]', channelId: IU, count: 11,
    thumb: pl.items[0].thumb, firstVideoId: '3RwRrxiG5j4', kind: 'playlist',
  });
});

test('Topic channel has only the home tab with albums', () => {
  const r = parseChannel(fx('channel-topic-home'));
  assert.equal(r.tab, 'home');
  assert.deepEqual(r.tabs, ['home']);
  assert.equal(r.header.id, 'UCI6B8NkZKqlFWoiC_xE-hzA');
  assert.ok(r.items.length && r.items.every((i) => i.kind === 'album' && i.listId.startsWith('OLAK5uy_')));
});

test('playlistInfo for a user playlist and an album', () => {
  const p = parsePlaylistInfo(fx('playlist'), 'PLxhgfZjTcCPRhvppzNLwRUlOyMBLF9n7M');
  assert.equal(p.title, '노래모음 아이유 (IU) - Best Songs 20곡 [광고없음]');
  assert.equal(p.author, '발라드 명곡 모음 - PlayList');
  assert.equal(p.channelId, 'UC3GL81nTKPxOWHYx3bOsJdA');
  assert.equal(p.count, 27);
  assert.equal(p.firstVideoId, 'Be3wk6837TI');
  assert.equal(p.kind, 'playlist');

  const a = parsePlaylistInfo(fx('playlist-album'), 'OLAK5uy_kwlUEAcLsCI8lk6V12fyd299NrWKlCSXA');
  assert.equal(a.title, "IU 5th Album 'LILAC'");
  assert.equal(a.author, '아이유(IU)');
  assert.equal(a.count, 10);
  assert.equal(a.kind, 'album');
  assert.equal(parsePlaylistInfo({}, 'PLx'), null);
});

// ── 요청 흐름(가짜 innertube) ──
function fakeTransport(routes) {
  const calls = [];
  const innertube = async (endpoint, body) => {
    calls.push({ endpoint, ...body });
    for (const [match, res] of routes) if (match(endpoint, body)) return typeof res === 'string' ? fx(res) : res;
    throw new Error('unexpected ' + endpoint + ' ' + JSON.stringify(body));
  };
  return { innertube, calls };
}

test('search sends the filter params and continuation', async () => {
  const t = fakeTransport([[(e, b) => e === 'search', 'search-all']]);
  const cat = createCatalog({ innertube: t.innertube });
  await cat.search('아이유');
  await cat.search('아이유', { type: 'playlists' });
  await cat.search('', { continuation: 'TOK' });
  assert.deepEqual(t.calls, [
    { endpoint: 'search', query: '아이유' },
    { endpoint: 'search', query: '아이유', params: SEARCH_PARAMS.playlists },
    { endpoint: 'search', continuation: 'TOK' },
  ]);
});

test('channel popular = videos tab + 인기순 chip continuation; continuation pages keep the channel id', async () => {
  const t = fakeTransport([
    [(e, b) => b.browseId === IU, 'channel-videos'],
    [(e, b) => !!b.continuation, 'channel-popular'],
  ]);
  const cat = createCatalog({ innertube: t.innertube });
  const r = await cat.channel(IU, { tab: 'popular' });
  assert.equal(r.tab, 'popular');
  assert.equal(r.header.name, '이지금 [IU Official]');
  assert.equal(r.items[0].id, 'JleoAppaxi0');
  assert.equal(r.items[0].author, '이지금 [IU Official]');
  assert.equal(t.calls.length, 2);
  assert.ok(t.calls[1].continuation);

  const more = await cat.channel(IU, { continuation: 'NEXT' });
  assert.ok(more.items.every((i) => i.channelId === IU));
});

test('channel re-requests with the tab params from the response when the hardcoded ones are stale', async () => {
  const videos = fx('channel-videos');
  const t = fakeTransport([
    [(e, b) => b.params === 'EglwbGF5bGlzdHPyBgQKAkIA', videos], // 낡은 params → 유튜브가 동영상 탭을 돌려준 상황
    [(e, b) => b.params === 'EglwbGF5bGlzdHPyBgoKCEIGCgIQaCIA', 'channel-playlists'],
  ]);
  const cat = createCatalog({ innertube: t.innertube });
  const r = await cat.channel(IU, { tab: 'playlists' });
  assert.equal(r.tab, 'playlists');
  assert.equal(t.calls.length, 2);
});

test('Topic channel asked for videos returns its home tab; mixes have no playlist page', async () => {
  const t = fakeTransport([[() => true, 'channel-topic-home']]);
  const cat = createCatalog({ innertube: t.innertube });
  const r = await cat.channel('UCI6B8NkZKqlFWoiC_xE-hzA', { tab: 'videos' });
  assert.equal(r.tab, 'home');
  assert.equal(t.calls.length, 1);
  assert.equal(await cat.playlistInfo('RDEM79RRQ105L7V61p68gX8ahw'), null);
  assert.equal(t.calls.length, 1);
});
