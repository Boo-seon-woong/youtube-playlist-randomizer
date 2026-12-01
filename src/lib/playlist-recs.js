// 재생목록 단위 추천 — "이 재생목록과 잘 어울리는 곡". Electron 비의존 순수 Node 모듈(검색·재생목록 수집은 main이 넘긴다).
//
// 방식: 재생목록 동시 등장(Spotify식 item-item 협업 필터링을 유튜브 공개 재생목록으로).
//  1) 우리 재생목록에서 서로 다른 두 가수를 뽑아("쏜애플 한로로") 재생목록을 검색한다 — 두 가수를 함께 담은 재생목록은
//     취향이 겹치는 사람이 만든 것일 가능성이 높다. 가수 하나·곡 하나로 검색하면 그 가수 전곡 모음만 나온다(실측).
//  2) 찾은 재생목록마다 우리 곡·우리 가수가 얼마나 겹치는지로 가중치를 매기고, 그 재생목록의 나머지 곡에 가중치를 더한다.
//     여러 재생목록에 함께 실린 곡은 가산(합의). 같은 가수는 2곡, 한 재생목록에서는 5곡까지, 새 가수는 1/3 이상.
//  3) 이미 있는 곡(같은 영상·같은 정제 제목·같은 가수의 업로드 차이·남의 커버)과 모음·장시간 영상은 뺀다.
// 비교(2026-10-11, 사용자 예시 재생목록 3개 — J-pop/보컬로이드 481곡, 한국 인디·서브컬처 56곡, 피아노·첼로 연주곡 17곡):
//  - 유튜브 믹스(RD<영상>, 비로그인 가능): 씨앗 가수 곡이 23~24/25 — 발견이 없다.
//  - YouTube Music 라디오(RDAMVM): 비로그인은 첫 곡 1개만 오고 이어받기가 비어 있다(막힘).
//  - 예전 '맞춤 동영상'(재생목록 browse 섹션): 사실상 소유자·로그인 전용, 게스트는 빈 목록.
//  - 이 방식: 세 재생목록 모두 결이 맞는 곡 20개(같은 장면의 새 가수 포함), 2~6초.

const normArtist = (a) => String(a || '')
  .replace(/\s*-\s*Topic$/i, '')
  .replace(/\b(official|vevo|channel|music)\b/gi, '')
  .replace(/[()（）[\]【】]/g, ' ')
  .split(/\s*[/|·]\s*/)[0]
  .replace(/\s+/g, ' ')
  .trim()
  .toLowerCase();

// 제목 정제: 괄호·MV/가사/커버/반주 표기를 걷어 내 업로드만 다른 같은 곡을 한 곡으로
const normTitle = (t) => String(t || '').toLowerCase()
  .replace(/\[[^\]]*\]|【[^】]*】|\([^)]*\)|（[^）]*）|『|』|「|」|official|music video|m\/v|mv|lyric video|lyrics?|audio|full ver\.?|self cover|covered by|cover|歌ってみた|inst(?:rumental)?|off vocal/gi, ' ')
  .replace(/[^\p{L}\p{N}]+/gu, ' ')
  .trim();

// 같은 가수 판정용 단어 묶음: 채널 이름 + 제목의 "가수 - 곡" 앞부분. 한 가수가 공식 채널·소속사·가사 채널·Topic으로 흩어져
// 채널 이름만으로는 같은 가수 2곡 제한이 안 걸렸다(실측: 한로로 6곡). 단어 하나라도 겹치면 같은 가수로 본다.
const GENERIC_WORDS = new Set(['official', 'music', 'channel', 'topic', 'records', 'record', 'entertainment', 'mv', 'm', 'v', 'the', 'vevo', 'tv', '및', 'ch', 'band', 'feat', 'ft', 'lyrics', 'lyric', 'video']);
function artistTokens(it) {
  const parts = [String(it.author || '').replace(/\s*-\s*Topic$/i, '')];
  const m = String(it.title || '').replace(/^\s*(?:\[[^\]]*\]|【[^】]*】)\s*/g, '').match(/^(.{1,40}?)\s+[-–—]\s+\S/);
  if (m) parts.push(m[1]);
  const words = parts.join(' ').toLowerCase().replace(/[()（）[\]【】『』「」]/g, ' ').split(/[^\p{L}\p{N}]+/u);
  return [...new Set(words.filter((w) => w.length >= 2 && !GENERIC_WORDS.has(w)))];
}

const displayArtist = (a) => String(a || '').replace(/\s*-\s*Topic$/i, '').split(/\s*[/|]\s*/)[0].trim();

// 서로 다른 두 가수 조합 n개 — 곡 수의 제곱근 가중 무작위(많이 담긴 가수가 자주, 한두 곡뿐인 가수도 나온다).
// 새로고침마다 조합이 바뀌어 다른 추천이 나온다.
function pickPairs(tracks, n) {
  const counts = new Map();
  const display = new Map();
  for (const t of tracks) {
    const a = normArtist(t.author);
    if (!a) continue;
    counts.set(a, (counts.get(a) || 0) + 1);
    if (!display.has(a)) display.set(a, displayArtist(t.author));
  }
  const artists = [...counts.keys()];
  if (artists.length < 2) return [];
  const weights = artists.map((a) => Math.sqrt(counts.get(a)));
  const total = weights.reduce((x, y) => x + y, 0);
  const pick = () => {
    let r = Math.random() * total;
    for (let i = 0; i < artists.length; i++) { r -= weights[i]; if (r <= 0) return artists[i]; }
    return artists[artists.length - 1];
  };
  const pairs = new Set();
  for (let guard = 0; pairs.size < n && guard < n * 20; guard++) {
    const a = pick();
    const b = pick();
    if (a !== b) pairs.add([a, b].sort().join('\u0000'));
  }
  return [...pairs].map((k) => k.split('\u0000').map((a) => display.get(a)));
}

// 동시 요청 제한 — 검색 18개를 한꺼번에 보내면 결과가 통째로 비었다(실측)
async function pool(items, n, fn) {
  const queue = items.slice();
  await Promise.all(Array.from({ length: Math.min(n, queue.length) }, async () => {
    while (queue.length) {
      const x = queue.shift();
      try { await fn(x); } catch {}
    }
  }));
}

// tracks: [{id, title, author, seconds}] — 재생 중인 재생목록(폴더 재생이면 전부)의 곡
// deps: { searchPlaylists(query) → [{listId, title, count}], fetchPlaylist(listId) → [{id, title, author, seconds}] }
// opts: { exclude: [영상 id] (이미 보여 준 추천), excludeLists: [재생목록 id], limit }
async function recommendForPlaylist(tracks, deps, opts = {}) {
  const limit = opts.limit || 20;
  const ownIds = new Set(tracks.map((t) => t.id));
  const shown = new Set(opts.exclude || []);
  const skipLists = new Set(opts.excludeLists || []);
  const ownTitles = new Set(tracks.map((t) => normTitle(t.title)).filter((x) => x.length >= 2));
  const ownArtists = new Set(tracks.map((t) => normArtist(t.author)).filter(Boolean));
  const ownArtistWords = new Set(tracks.flatMap(artistTokens));
  const ownByArtist = new Map();
  for (const t of tracks) {
    const a = normArtist(t.author);
    const k = normTitle(t.title);
    if (k.length < 3) continue;
    if (!ownByArtist.has(a)) ownByArtist.set(a, []);
    ownByArtist.get(a).push(k);
  }
  const ownTitleList = [...ownTitles].filter((o) => o.length >= 5 || /[^\x00-\x7f]/.test(o));
  // 이미 있는 곡: 같은 영상, 같은 정제 제목, 같은 가수의 제목 포함(MV·가사 영상·음원), 남의 커버·반주판(제목 앞뒤가 같은 곡)
  const owned = (it) => {
    if (ownIds.has(it.id)) return true;
    const k = normTitle(it.title);
    if (ownTitles.has(k)) return true;
    const mine = ownByArtist.get(normArtist(it.author)) || [];
    if (mine.some((o) => k.includes(o) || o.includes(k))) return true;
    return ownTitleList.some((o) => k.startsWith(o + ' ') || k.endsWith(' ' + o));
  };
  const instrumentalList = tracks.filter((t) => /inst|piano|cello|orchestra|bgm|연주|피아노/i.test(t.title)).length > tracks.length / 3;
  // 곡이 아닌 것: 1분 미만·12분 초과, 모음·메들리, (노래 재생목록이면) 반주판
  const notSong = (it) => (it.seconds && (it.seconds > 12 * 60 || it.seconds < 60))
    || (!instrumentalList && /\b(inst|instrumental|off vocal|karaoke)\b|カラオケ|노래방/i.test(it.title))
    || /playlist|플레이리스트|플리|full album|1\s*hours?|\d+\s*시간|모음|メドレー|medley|nonstop|논스톱/i.test(it.title);

  const lists = new Map();
  const addFound = (found, query, n) => {
    const usable = (found || []).filter((p) => p.listId && !/^(RD|OLAK)/.test(p.listId) && !skipLists.has(p.listId)
      && (!p.count || (p.count >= 8 && p.count <= 500)));
    for (const p of usable.slice(0, n)) if (!lists.has(p.listId)) lists.set(p.listId, { ...p, query });
  };
  await pool(pickPairs(tracks, 12), 4, async ([a, b]) => addFound(await deps.searchPlaylists(`${a} ${b}`), `${a} ${b}`, 4));
  // 가수가 적은 재생목록(연주곡 모음 등)은 두 가수 조합이 몇 개 안 나온다 — 가수 단독 검색으로 넓힌다
  if (lists.size < 8) {
    const artists = [...new Set(tracks.map((t) => displayArtist(t.author)).filter(Boolean))].slice(0, 6);
    await pool(artists, 4, async (a) => addFound(await deps.searchPlaylists(a), a, 4));
  }
  await pool([...lists.values()], 4, async (p) => {
    p.items = [];
    p.items = await deps.fetchPlaylist(p.listId);
  });

  const cand = new Map();
  for (const p of lists.values()) {
    const items = p.items || [];
    if (items.length < 5) continue;
    const hits = items.filter(owned).length;
    const pArtists = new Set(items.map((it) => normArtist(it.author)).filter(Boolean));
    let artistHits = 0;
    for (const a of pArtists) if (ownArtists.has(a)) artistHits++;
    const artistShare = artistHits / Math.max(1, pArtists.size);
    // 한 가수 모음은 '취향'이라기보다 그 가수 곡 목록 — 버리지 않고(연주곡처럼 가수가 적은 재생목록엔 이것뿐이다) 가중치만 낮춘다
    const w = (hits + 2 * artistHits) / Math.sqrt(items.length) * (0.5 + artistShare) * (pArtists.size < 3 ? 0.3 : 1);
    if (w <= 0) continue;
    const seen = new Set();
    for (const it of items) {
      const key = normTitle(it.title) || it.id;
      if (shown.has(it.id) || owned(it) || notSong(it) || seen.has(key)) continue;
      seen.add(key);
      const c = cand.get(key) || { ...it, score: 0, lists: 0, best: null, bestW: 0, knownArtist: artistTokens(it).some((w) => ownArtistWords.has(w)) };
      c.score += w;
      c.lists += 1;
      if (w > c.bestW) { c.bestW = w; c.best = p.listId; }
      cand.set(key, c);
    }
  }
  // 여러 재생목록에 함께 실릴수록 가산(합의) — '목록 수'를 정렬 기준 자체로 두면 가중치 낮은 엉뚱한 목록 둘이 이겼다(실측)
  for (const c of cand.values()) c.rank = c.score * (1 + 0.6 * (c.lists - 1));
  const sorted = [...cand.values()].sort((a, b) => b.rank - a.rank);
  const perArtist = new Map(); // 가수 단어 → 뽑은 곡 수
  const perList = new Map();
  const take = (c) => {
    const words = artistTokens(c);
    if (words.some((w) => (perArtist.get(w) || 0) >= 2) || (perList.get(c.best) || 0) >= 5) return false;
    for (const w of words) perArtist.set(w, (perArtist.get(w) || 0) + 1);
    perList.set(c.best, (perList.get(c.best) || 0) + 1);
    return true;
  };
  // 새 가수 1/3 이상 — 아는 가수의 다른 곡만 늘어놓지 않게(발견), 나머지는 점수순
  const out = [];
  const wantNew = Math.ceil(limit / 3);
  for (const c of sorted) {
    if (out.length >= wantNew) break;
    if (!c.knownArtist && take(c)) out.push(c);
  }
  for (const c of sorted) {
    if (out.length >= limit) break;
    if (!out.includes(c) && take(c)) out.push(c);
  }
  out.sort((a, b) => b.rank - a.rank);
  return out.map((c) => ({ id: c.id, title: c.title, author: c.author, seconds: c.seconds || 0, knownArtist: c.knownArtist }));
}

module.exports = { recommendForPlaylist, normArtist, normTitle };
