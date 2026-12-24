// 가사 검색 — 영상 제목·채널명에서 곡명/아티스트 후보를 뽑아 여러 가사 DB를 조회하고, 같은 곡인지 판정해 고른다.
// Electron에 의존하지 않는 순수 Node 모듈이라 test/에서 실제 곡으로 반복 측정할 수 있다 (main.js가 require).
const http = require('http');

const ALSong_ENC_DATA = '8456ec35caba5c981e705b0c5d76e4593e020ae5e3d469c75d1c6714b6b1244c0732f1f19cc32ee5123ef7de574fc8bc6d3b6bd38dd3c097f5a4a1aa1b438fea0e413baf8136d2d7d02bfcdcb2da4990df2f28675a3bd621f8234afa84fb4ee9caa8f853a5b06f884ea086fd3ed3b4c6e14f1efac5a4edbf6f6cb475445390b0';
// main.js의 UA와 같은 값 (모듈이 main을 거꾸로 require할 수 없어 따로 둔다)
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const { extractDescriptionLyrics, extractDescriptionTimeline, scriptOf, fetchBugsCandidates, fetchUtatenCandidates, fetchGeniusCandidates, identifySong, fetchWebLyricsCandidates, sourceFailureCount, bugsLyrics, utatenLyricsByRef, geniusLyricsById, uta5Lyrics } = require('./lyrics-sources');

function xmlEscape(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function xmlDecode(value) {
  return String(value)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

function xmlBlocks(xml, tag) {
  const result = [];
  const re = new RegExp(`<(?:(?:[\\w-]+):)?${tag}\\b[^>]*>([\\s\\S]*?)</(?:(?:[\\w-]+):)?${tag}>`, 'gi');
  for (const match of String(xml).matchAll(re)) result.push(match[1]);
  return result;
}

function xmlText(xml, tag) {
  const block = xmlBlocks(xml, tag)[0];
  return block == null ? '' : xmlDecode(block.replace(/<[^>]+>/g, '').trim());
}

// 같은 시각에 붙은 여러 줄(ALSong의 원문·발음·번역)은 한 블록으로 묶어 text를 줄바꿈으로 잇는다 —
// 창에서는 첫 줄을 원문(크게), 나머지를 발음/번역(작게)으로 그린다.
function parseLrc(text) {
  const entries = [];
  // [mm:ss.xx]와 함께 [mm:ss:xx](NetEase 일부 등록본 — 소수점 대신 콜론)도 받는다(예전엔 본문 가사로 잘못 분류)
  const timeRe = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const matches = [...raw.matchAll(timeRe)];
    const lyricText = raw.replace(/\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/g, '').trim();
    if (!lyricText) continue;
    for (const match of matches) {
      const frac = match[3] ? Number(`0.${match[3]}`) : 0;
      entries.push({
        time: Math.round((Number(match[1]) * 60 + Number(match[2]) + frac) * 1000),
        text: lyricText,
      });
    }
  }
  entries.sort((a, b) => a.time - b.time);
  const lines = [];
  for (const entry of entries) {
    const last = lines[lines.length - 1];
    if (last && last.time === entry.time) last.text += `\n${entry.text}`;
    else lines.push({ ...entry });
  }
  return lines;
}

function hasHangul(text) {
  return /[가-힣]/.test(String(text || ''));
}

function hangulCount(lines) {
  return (lines || []).reduce((count, line) => count + (String(line.text || '').match(/[가-힣]/g) || []).length, 0);
}

// NFKC: 탁점이 따로 떨어진 글자(NetEase의 "フランケン・テ+゛ィサ+゛イン")·전각 영숫자를 보통 글자로 — 안 하면 같은 제목이 0점이다
function normalizeMatch(text) {
  return String(text || '').normalize('NFKC').toLowerCase().replace(/[\(\[\{].*?[\)\]\}]/g, '').replace(/[^\p{L}\p{N}]/gu, '');
}

function textMatchScore(value, query) {
  const actual = normalizeMatch(value);
  const wanted = normalizeMatch(query);
  // 이름이 기호뿐인 가수("¿?")는 글자 그대로 비교한다
  if (!wanted && String(query || '').trim()) return String(value || '').includes(String(query).trim()) ? 0.75 : 0;
  if (!actual || !wanted) return 0;
  if (actual === wanted) return 1;
  // 포함 관계는 짧은 쪽이 두 글자 이상이고 긴 쪽의 1/4 이상일 때만 — 가수 칸이 "k"·"d"·"ss" 같은 쓰레기 등록본이
  // "みきとp mikitop"에 들어 있다고 가수 일치로 받던 문제(실측: 소녀 레이 → 가수 "k"의 다른 가사)
  const short = Math.min(actual.length, wanted.length);
  if (short >= 2 && short * 4 >= Math.max(actual.length, wanted.length) && (actual.includes(wanted) || wanted.includes(actual))) return 0.75;
  return 0;
}

// 가수 이름의 발음 키 — 같은 가수가 문자 체계만 달리 적힌 경우("Wada Takeaki" · "와다 타케아키" · "和田たけあき")를 잇는다.
// 한글·가나를 로마자로 옮기고, 표기마다 갈리는 소리(청음/탁음 — 일본어 た가 한글로 타·다, sh/s, ch/t, j/z, eo/o 등)를 하나로
// 접는다. 한자는 읽을 수 없어 뺀다. 제목이 이미 맞는 후보에서 가수 신호로만 쓴다(실측: 테라테라 → 알송 "Show Off / Chris Brown"이
// 맞는 "SHOW OFF / 和田たけあき"를 이겼다 — 음악 카드의 가수가 로마자 "Wada Takeaki"라 아무 후보와도 가수가 안 맞았다).
const HANGUL_INITIAL = ['g', 'kk', 'n', 'd', 'tt', 'r', 'm', 'b', 'pp', 's', 'ss', '', 'j', 'jj', 'ch', 'k', 't', 'p', 'h'];
const HANGUL_MEDIAL = ['a', 'ae', 'ya', 'yae', 'eo', 'e', 'yeo', 'ye', 'o', 'wa', 'wae', 'oe', 'yo', 'u', 'wo', 'we', 'wi', 'yu', 'eu', 'ui', 'i'];
const HANGUL_FINAL = ['', 'k', 'k', 'k', 'n', 'n', 'n', 't', 'l', 'k', 'm', 'l', 'l', 'l', 'p', 'l', 'm', 'p', 'p', 't', 't', 'ng', 't', 't', 'k', 't', 'p', 't'];
const KANA = 'a i u e o ka ki ku ke ko sa shi su se so ta chi tsu te to na ni nu ne no ha hi fu he ho ma mi mu me mo ya yu yo ra ri ru re ro wa wo n '
  + 'ga gi gu ge go za ji zu ze zo da ji zu de do ba bi bu be bo pa pi pu pe po vu';
const KANA_CHARS = 'あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよらりるれろわをんがぎぐげござじずぜぞだぢづでどばびぶべぼぱぴぷぺぽゔ';
const KANA_MAP = new Map([...KANA_CHARS].map((ch, i) => [ch, KANA.split(' ')[i]]));
const SMALL_KANA = { ぁ: 'a', ぃ: 'i', ぅ: 'u', ぇ: 'e', ぉ: 'o', ゃ: 'ya', ゅ: 'yu', ょ: 'yo' };
function phoneticKey(text) {
  let out = '';
  for (const raw of String(text || '').toLowerCase()) {
    const code = raw.charCodeAt(0);
    const ch = code >= 0x30a1 && code <= 0x30f6 ? String.fromCharCode(code - 0x60) : raw; // 가타카나 → 히라가나
    if (code >= 0xac00 && code <= 0xd7a3) {
      const n = code - 0xac00;
      out += HANGUL_INITIAL[Math.floor(n / 588)] + HANGUL_MEDIAL[Math.floor((n % 588) / 28)] + HANGUL_FINAL[n % 28];
    } else if (KANA_MAP.has(ch)) out += KANA_MAP.get(ch);
    else if (SMALL_KANA[ch]) out = (SMALL_KANA[ch][0] === 'y' ? out.replace(/i$/, '') : out.replace(/[aiueo]$/, '')) + SMALL_KANA[ch];
    else if (/[a-z]/.test(ch)) out += ch;
    // っ·ー·한자·기호는 뺀다
  }
  return out
    .replace(/sh/g, 's').replace(/ch/g, 't').replace(/ts/g, 't').replace(/j/g, 'z').replace(/f/g, 'h').replace(/l/g, 'r')
    .replace(/eo/g, 'o').replace(/eu/g, 'u').replace(/ae/g, 'e').replace(/(?<=[^aiueo])y(?=[aiueo])/g, '')
    .replace(/g/g, 'k').replace(/d/g, 't').replace(/b/g, 'p').replace(/z/g, 's')
    .replace(/ou|oo/g, 'o').replace(/uu/g, 'u').replace(/ei/g, 'e').replace(/(.)\1+/g, '$1');
}

// 발음이 같은 가수: 키가 같거나, 짧은 쪽이 5자 이상이고 긴 쪽의 절반 이상으로 포함("たけあき" ⊂ "Wada Takeaki")
function phoneticArtistMatch(value, query) {
  const a = phoneticKey(value);
  const b = phoneticKey(query);
  const short = Math.min(a.length, b.length);
  if (short < 4) return false;
  if (a === b) return true;
  return short >= 5 && short * 2 >= Math.max(a.length, b.length) && (a.includes(b) || b.includes(a));
}

function durationMatchScore(value, target) {
  if (!value || !target) return 0;
  return Math.max(0, 1 - Math.abs(value - target) / Math.max(target, 1000));
}

// ── 가사 검색어 정제 ──
// 렌더러가 넘기는 title/artist는 유튜브 영상 제목("[MV] IU(아이유) _ Good Day(좋은 날)",
// "BTS (방탄소년단) 'Dynamite' Official MV", "ぐぬぬ / 重音テト", "설명🔥: 요루시카 - 봄도둑(春泥棒) [가사/해석]")과
// 채널명("1theK (원더케이)", "IU - Topic")이다. ALSong 검색은 제목·아티스트 모두 부분 문자열 매칭이라
// 이 원문을 그대로 넣으면 0건이 된다(실측). 태그를 걷어낸 뒤 제목/아티스트 후보를 여러 개 뽑아
// 구체적인 조합부터 순서대로 검색한다.
const NOISE_BRACKET_RE = /\b(?:official|mv|m\/v|pv|video|audio|lyrics?|live|ver|version|visualizer|performance|teaser|remaster(?:ed)?|hd|hq|4k|color coded|ost|clip|stage|practice|sub|cover|from|youtube|feat\.?|ft\.?|prod\.?|full\s*(?:album|track)|eng|kor|jpn)\b|가사|뮤비|뮤직비디오|공식|자막|라이브|안무|버전|음원|풀버전|해석|발음|번역|불러\s*보았다|전체\s*듣기|전곡|정규\s*\d+\s*집|미니\s*\d*\s*집|アニメ|映画|ドラマ|主題歌|挿入歌|オープニング|エンディング|オリジナル|歌ってみた|カバー|公式|ミュージックビデオ|フル|ボカロ|自作曲/i;
const BRACKET_RE = /[\(\[\{（［【]([^()\[\]{}（）［］【】]*)[\)\]\}）］】]/g;
// 구분자: " - ", " _ ", " | " 는 "아티스트 - 제목", " / " 는 일본 관례대로 "제목 / 아티스트", ": " 는 앞이 설명문인 경우가 많다
// 문장 부호 바로 뒤의 하이픈("P丸様。- 天天天国地獄国")은 앞 공백이 없어도 구분자
const SEPARATOR_RE = /(?<=[。、！？!?)）」』】\]])[-–—]\s+|\s+[-–—_|]\s+|\s*[:：]\s+|\s+[\/／]\s+/g;
// 이모지(+ 변형 선택자 U+FE0F)와 괄호 마스킹용 제어문자
const EMOJI_RE = new RegExp('[\\p{Extended_Pictographic}' + String.fromCharCode(0xfe0f) + ']', 'gu');
const MASK_CHAR = String.fromCharCode(1);

function stripTitleNoise(text) {
  return String(text || '')
    .replace(/　/g, ' ')
    .replace(EMOJI_RE, ' ')
    // 공연 채널 꼬리표와 연도 괄호는 제목이 아니다: "/ THE FIRST TAKE", "(2024)", "Live Clip"
    .replace(/\s*[\/／|-]?\s*THE\s+FIRST\s+TAKE\b/gi, ' ')
    .replace(/[\(\[（［]\s*(?:19|20)\d{2}\s*[\)\]）］]/g, ' ')
    .replace(/\blive\s+clip\b/gi, ' ')
    // 'ㅣ'(한글 자모)를 세로선 대신 쓰는 채널이 있다: "제목ㅣLyrics/가사" — 구분자로 취급
    .replace(/(?<![ㄱ-ㅎㅏ-ㅣ])\s*ㅣ\s*(?![ㄱ-ㅎㅏ-ㅣ])/g, ' | ') // "ㅈㅣㅂ"처럼 자모로 쓴 제목은 건드리지 않는다
    .replace(/\s*\|\s*lyrics?\s*\/?\s*(?:가사)?\s*$/i, ' ')
    .replace(/\s*[|｜]\s*(?=(?:feat|ft)\.)/i, ' ') // "Hyper Psycho | feat.初音ミク"
    // 말미의 발매일 "- 2015.03.20" 은 제목이 아니다
    .replace(/\s*[-–—]?\s*\d{4}\.\d{1,2}\.\d{1,2}\.?\s*$/, ' ')
    // 앨범 전체 재생 영상의 꼬리표
    .replace(/(?:앨범\s*)?전체\s*듣기|전곡\s*듣기|전곡|\bfull\s*(?:album|track)\b/gi, ' ')
    .replace(BRACKET_RE, (match, inner) => (NOISE_BRACKET_RE.test(inner) ? ' ' : match))
    .replace(/\b(?:official\s+)?(?:music\s*video|lyric\s*video|m\/v|mv|pv|visualizer)\b/gi, ' ')
    .replace(/\bofficial\s+(?:video|audio)\b/gi, ' ')
    .replace(/\blyrics?\b/gi, ' ')
    .replace(/\s+ver\.?\s*$/i, ' ')
    .replace(/\s*[\/／]\s*(?:acoustic|piano|band)(?:\s+(?:ver(?:sion)?|arrange)\.?)?\s*$/i, ' ') // "造形街/acoustic"
    .replace(/가사|뮤비|뮤직비디오|공식\s*영상|불러\s*보았다\.?|歌ってみた|歌いました/g, ' ')
    .replace(/\s*\bcover(?:ed)?\s+by\b.*$/i, ' ') // "ヒバナ Covered by あらき" — 부른 사람은 채널명으로 충분하다
    .replace(/\s+/g, ' ')
    .replace(/^[\s\-–—_|:]+|[\s\-–—_|:]+$/g, '')
    .trim();
}

function cleanChannelName(author) {
  return String(author || '')
    .replace(BRACKET_RE, (match, inner) => (NOISE_BRACKET_RE.test(inner) ? ' ' : match))
    .replace(/\s*-\s*topic$/i, '')
    .replace(/vevo$/i, '')
    .replace(/\s+official\b.*$/i, '')
    .replace(/\s*공식\s*채널.*$/, '')
    .replace(/\s*외\s*\d+명$/, '')
    .trim();
}

// "FOMO feat. Teto" → "FOMO", 아티스트 "ZERA & via" → "ZERA" (부분 문자열 검색이라 짧은 쪽이 안전하다)
function stripFeat(text) {
  return String(text || '').replace(/\s*\b(?:feat|ft)\b\.?.*$/i, '').trim();
}

function primaryArtist(text) {
  return stripFeat(text)
    .replace(/^[^.。!?]{0,40}[.。!?]\s+(?=\S)/, '') // 앞에 붙은 설명 문장("함께서 즐거웠어요. 요네즈 켄시")
    .replace(/\s*[×&,、，\/／]\s*.*$|\s+(?:x|및|and|with)\s+.*$/i, '').trim();
}

// "Good Day(좋은 날)" → ["좋은 날", "Good Day"] (한글 표기 우선), 괄호가 없으면 원문 그대로
function nameVariants(text) {
  const out = [];
  const push = (value) => {
    const v = String(value || '')
      .replace(/[\(\[（［【][^)\]）］】]*$/, '')
      .replace(/[\)\]）］】]+/g, ' ')
      .replace(/\s+/g, ' ')
      .replace(/^[\s\-–—_|:]+|[\s\-–—_|:]+$/g, '')
      .trim();
    if (v && !out.includes(v)) out.push(v);
  };
  const source = String(text || '');
  const inner = [...source.matchAll(BRACKET_RE)].flatMap((m) => m[1].split(/\s*[\/／|]\s*/));
  const all = [source.replace(BRACKET_RE, ' '), ...inner];
  all.filter(hasHangul).forEach(push);
  all.forEach(push);
  // "춤 踊"처럼 구분자 없이 한글 표기와 원어 표기를 나란히 쓴 제목은 문자 체계별로도 나눈다
  for (const value of [...out]) {
    const segments = value.split(/\s+/);
    if (segments.length < 2) continue;
    const scripts = segments.map((seg) => (/[가-힣]/.test(seg) ? 'ko' : /[ぁ-んァ-ン一-龯]/.test(seg) ? 'ja' : 'other'));
    if (new Set(scripts.filter((x) => x !== 'other')).size < 2) continue;
    for (const script of ['ko', 'ja']) {
      const part = segments.filter((seg, i) => scripts[i] === script).join(' ');
      if (part) push(part);
    }
  }
  return out;
}

// 괄호 속에서 나온 제목 후보(곁말) — "死神 (米津玄師)"의 米津玄師처럼 원곡 가수일 때가 있다. 후보 쪽 괄호 속 글자와
// 이것끼리만 맞은 것은 제목 일치로 치지 않는다(lyricMatchScore)
function asideVariants(text) {
  const source = String(text || '');
  const main = normalizeMatch(source.replace(BRACKET_RE, ' '));
  return [...source.matchAll(BRACKET_RE)].flatMap((m) => m[1].split(/\s*[\/／|]\s*/))
    .map((v) => v.trim()).filter((v) => v && normalizeMatch(v) && normalizeMatch(v) !== main);
}

// 보컬로이드·음성 합성 가수 이름 — "곡명 - 歌愛ユキ", "ぬゆり - 곡명/重音テトSV：영문"처럼 곡명이 아니라 가수 자리다.
// 구분자 관례("가수 - 제목")와 반대로 적히는 일이 많아 이름으로 가려낸다.
const VOCALIST = '(?:v\\s*flower|flower|플라워|gumi|구미|megpoid|메구포이드|ia|kaito|카이토|meiko|메이코|v4x|(?:初音|하[츠쯔]네\\s*)(?:ミク|미쿠)|hatsune\\s*miku|(?:鏡音|카가미네\\s*)?(?:リン|レン|린|렌)|kagamine\\s*(?:rin|len)|(?:巡音|메구리네\\s*)(?:ルカ|루카)|megurine\\s*luka|(?:重音|카사네\\s*)(?:テト|테토)|kasane\\s*teto|(?:結月|유[즈츠]키\\s*)(?:ゆかり|유카리)|(?:歌愛|카아이\\s*)(?:ユキ|유키)|(?:足立|아다치\\s*)(?:レイ|레이)|(?:花隈|하나쿠마\\s*)(?:千冬|치후유)|(?:小春|코하루\\s*)(?:六花|릿카)|(?:夏色|나츠이로\\s*)(?:花梨|카린)|(?:亞北|아키타\\s*)(?:ネル|네루)|(?:音街|오토마치\\s*)(?:ウナ|우나)|(?:琴葉|코토노하\\s*)(?:茜|葵|아카네|아오이)|(?:弦巻|츠루마키\\s*)(?:マキ|마키)|(?:可不|카후|kafu)|星界|裏命|狐子|羽累|seeu|시유|ずんだもん|즌다몬)(?:\\s*(?:sv|ai|v\\d\\w*|nt|append))?(?:\\s*[(（][^)）]*[)）])?';
const VOCALIST_ONLY_RE = new RegExp(`^(?:vo\\.?\\s*)?${VOCALIST}(?:\\s*[・·&＆,、x×+\\s]\\s*${VOCALIST})*$`, 'i');
const isVocalist = (text) => VOCALIST_ONLY_RE.test(String(text || '').trim());
const VOCALIST_SLASH_RE = new RegExp(`^(.+?)[/／]\\s*(${VOCALIST}).*$`, 'i');
const VOCALIST_TAIL_RE = new RegExp(`^(.{2,}?)[\\s\u3000]+(${VOCALIST})$`, 'i');
// 곡명 조각에 붙은 가수 떼기: "悪意が垂る/重音テトSV：Wicked Light" → "悪意が垂る", "ただ浮かぶ脳裏のモーション　重音テト" → 앞부분
function dropVocalist(title) {
  const m = String(title || '').match(VOCALIST_SLASH_RE) || String(title || '').match(VOCALIST_TAIL_RE);
  return m && m[1].trim() && !isVocalist(m[1]) ? m[1].trim() : title;
}

// 「」『』로 감싼 말이 곡명이 아니라 작품명인지: TVアニメ『작품』 / 『작품』主題歌·オープニング…
const WORK_BEFORE_RE = /(?:アニメ|映画|劇場版|ドラマ|ゲーム|小説|番組|애니(?:메이션)?|영화|드라마|극장판)\s*$/;
const WORK_AFTER_RE = /^\s*(?:より|OST|(?:[^「『」』|｜／\/]{0,14}?(?<![A-Za-z]))?(?:(?:OP|ED)(?![A-Za-z])|オープニング|エンディング|主題歌|挿入歌|テーマ|イメージソング|오프닝|엔딩|주제가))/i;
function quotedParts(text) {
  return [...text.matchAll(/[「『]([^」』]+)[」』]/g)].map((m) => {
    const before = text.slice(0, m.index);
    const after = text.slice(m.index + m[0].length);
    return { inner: m[1].trim(), before, after, work: WORK_BEFORE_RE.test(before) || WORK_AFTER_RE.test(after) };
  });
}

// 괄호 안의 구분자는 무시하고 나눈다: "ぐぬぬ / 重音テト (GUNUNU / Kasane Teto)" → ["ぐぬぬ", "重音テト (GUNUNU / Kasane Teto)"]
function splitOutsideBrackets(text) {
  const masked = text.replace(BRACKET_RE, (m) => MASK_CHAR.repeat(m.length));
  const parts = [];
  const seps = [];
  let last = 0;
  // 공백 있는 구분자가 하나도 없으면 "flos/R Sound Design" 같은 공백 없는 슬래시로 나눈다
  const matches = [...masked.matchAll(SEPARATOR_RE)];
  // "DDU-DU DDU-DU"·"Re:Zero" 같은 라틴 제목은 건드리지 않는다
  const cjkHyphen = /(?<=[\u3040-\u30ff\u4e00-\u9fff가-힣])[-–—](?=[\u3040-\u30ff\u4e00-\u9fff가-힣])/g;
  const fallback = [...masked.matchAll(/\s*[\/／]\s*/g)];
  for (const m of matches.length > 0 ? matches : fallback.length > 0 ? fallback : masked.matchAll(cjkHyphen)) {
    parts.push(text.slice(last, m.index).trim());
    seps.push(m[0].trim());
    last = m.index + m[0].length;
  }
  parts.push(text.slice(last).trim());
  return { parts, seps };
}

// 영상 제목에서 아티스트/제목 후보 조합을 가능성 순으로 돌려준다.
// 따옴표 제목('Dynamite', 「アイドル」) → 앞부분이 아티스트. 구분자가 있으면 첫 구분자 기준 조합,
// 3조각 이상이면 마지막 구분자 기준 조합("설명: 아티스트 - 제목")도, 마지막으로 뒤집은 조합("Title - Artist" 대비).
// titleOnly=false 인 조합의 제목은 제목 단독 검색에 쓰지 않는다(아티스트명으로 검색하면 엉뚱한 곡만 걸린다).
// 선두의 【Ado】·[레오루] 같은 라벨과 말미의 【Eve】는 제목이 아니라 아티스트 후보다
// (말미의 ()/[]는 "봄도둑(春泥棒)"처럼 병기 제목이므로 남긴다).
function splitArtistTitle(input, channel = '') {
  const labels = [];
  let text = input
    .replace(/^\s*[\[［【]([^\]］】]*)[\]］】]\s*(?=\S)/, (m, inner) => { labels.push(inner.trim()); return ''; })
    .replace(/(?<=\S)\s*【([^】]*)】\s*$/, (m, inner) => { labels.push(inner.trim()); return ''; })
    .trim();
  const withLabel = (split) => ({ ...split, artist: split.artist || labels[0] || '', labels });
  // "가사 한 줄" 제목 [아티스트 앨범] 처럼 맨 앞의 따옴표 구절은 인용문이므로 버린다
  text = text.replace(/^['‘“"][^'’”"]{6,}['’”"]\s+(?=\S)/, '').trim();
  // "米津玄師 - メトロノーム , Kenshi Yonezu - Metronome" — 쉼표 뒤는 앞의 영문 표기
  const comma = text.match(/^(.*[\u3040-\u30ff\u4e00-\u9fff].*?)\s+,\s+([^\u3040-\u30ff\u4e00-\u9fff가-힣]+)$/);
  if (comma) text = comma[1].trim();
  // 작품명이 함께 적힌 타이업 영상: 작품명이 아닌 「」이 곡명이다. "YOASOBI「勇者」／TVアニメ『葬送のフリーレン』オープニングテーマ",
  // "テレビアニメ『작품』OPムービー｜「곡명」가수" (마지막 「」를 곡명으로 보던 예전 규칙은 앞의 꼴에서 작품명으로 다른 곡을 찾았다)
  const quotes = quotedParts(text);
  const works = quotes.filter((q) => q.work);
  let songs = quotes.filter((q) => !q.work && q.inner);
  if (!songs.length && works.length >= 2) songs = [works.pop()]; // 둘 다 작품명 꼴이면 뒤쪽이 곡명
  if (works.length && songs.length) {
    const song = songs[0];
    const before = song.before.split(/[|｜／」』:：]|\s[\/\-–—]\s/).pop().trim();
    const after = (song.after.match(/^\s*([^「『|｜／\/]{1,40})/) || [])[1] || '';
    return [withLabel({ title: song.inner, artist: before || after.trim(), titleOnly: true })];
  }
  // 따옴표가 작품명 하나뿐이면 그 앞까지만 본다: "米津玄師 - さよーならまたいつか！「虎に翼」OPタイトルバック…"
  if (works.length && works[0].before.trim()) {
    const head = works[0].before.replace(WORK_BEFORE_RE, '').replace(/(?:TV|テレビ)\s*$/i, '').replace(/[\s\/／|｜\-–—(（]+$/, '').trim();
    if (head) text = head;
  }
  let quoted = text.match(/^(.*?)(?:^|\s)['‘“"]([^'’”"]+)['’”"](?=\s|$)/);
  // 따옴표 앞에 구분자가 있고 그 뒤로 다른 말이 이어지면 따옴표는 곡명이 아니라 문장 속 인용이다
  // ("ピノキオピー - Aじゃないか feat. … / Isn’t it “A”" → 곡명이 "A"로 잡혀 못 찾았다). "TAK - ‘냐냐냐츄냐’"처럼 구분자 바로 뒤면 곡명.
  if (quoted) {
    const seps = [...quoted[1].replace(BRACKET_RE, (m) => MASK_CHAR.repeat(m.length)).matchAll(SEPARATOR_RE)];
    const last = seps[seps.length - 1];
    if (last && quoted[1].slice(last.index + last[0].length).trim()) quoted = null;
  }
  quoted = quoted || text.match(/^(.*?)[「『《]([^」』》]+)[」』》]/);
  if (quoted && quoted[2].trim() && quoted[1].trim()) {
    return [withLabel({ title: quoted[2].trim(), artist: quoted[1].trim(), titleOnly: true })];
  }
  // 맨 앞의 「제목」 — 뒤에 "from/by 가수"나 "/ 가수"가 오면 그쪽을 가수로, 없으면 채널명·라벨이 가수 후보
  const leading = text.match(/^[「『《]([^」』》]+)[」』》]\s*(?:(?:from|by)\s+|[\/／\-–—]\s*)?([^\s(（\[【"“].{0,40}?)?(?=\s|$|[(（\[【"“])/i);
  if (leading && leading[1].trim()) {
    return [withLabel({ title: leading[1].trim(), artist: (leading[2] || '').trim(), titleOnly: true })];
  }
  // "米津玄師-砂の惑星 / 요네즈켄시-모래의 행성" — 같은 곡을 두 언어로 나란히 적은 형식: 각 쪽을 "가수-제목"으로 쪼갠다
  const bilingual = text.match(/^(.+?)\s*[\/／]\s*(.+)$/);
  const cjkDash = /^(.+?[\u3040-\u30ff\u4e00-\u9fff가-힣])[-–—]([\u3040-\u30ff\u4e00-\u9fff가-힣].*)$/;
  if (bilingual && cjkDash.test(bilingual[1].trim()) && cjkDash.test(bilingual[2].trim())) {
    return [bilingual[1], bilingual[2]].map((side) => {
      const [, a, t] = side.trim().match(cjkDash);
      return withLabel({ title: t.trim(), artist: a.trim(), titleOnly: true });
    });
  }
  // "백은-Eve"처럼 공백 없는 하이픈 뒤(앞)가 채널명이면 그쪽이 가수
  const tight = text.match(/^([^-–—]+)[-–—]([^-–—]+)$/);
  const channelName = normalizeMatch(channel);
  if (tight && channelName.length >= 2 && !/\s[-–—]|[-–—]\s/.test(text)) {
    if (normalizeMatch(tight[2]) === channelName) return [withLabel({ title: tight[1].trim(), artist: tight[2].trim(), titleOnly: true })];
    if (normalizeMatch(tight[1]) === channelName) return [withLabel({ title: tight[2].trim(), artist: tight[1].trim(), titleOnly: true })];
  }
  let { parts, seps } = splitOutsideBrackets(text);
  // "설명문: 아티스트 - 제목" (번역 채널 관례) — 콜론 앞은 설명이므로 버린다
  if (parts.length >= 3 && /^[:：]$/.test(seps[0])) {
    parts = parts.slice(1);
    seps = seps.slice(1);
  }
  // "아도 라이브는 사랑이에요 - Ado - うっせぇわ" — 맨 앞이 한국어 설명 문장이면 버린다
  // (한글 + 띄어쓰기 + 8자 이상일 때만 — "Kenshi Yonezu - Lemon - Live" 같은 정상 제목은 그대로)
  if (parts.length >= 3 && hasHangul(parts[0]) && /\s/.test(parts[0]) && parts[0].length >= 8
    && normalizeMatch(parts[0]) !== normalizeMatch(channel)) {
    parts = parts.slice(1);
    seps = seps.slice(1);
  }
  // 조각이 채널명(정제본)과 같거나 서로 포함하면 그쪽이 아티스트 — "그 아이 시크릿 - Eve MV"(채널 Eve)는
  // 구분자 관례("아티스트 - 제목")와 반대로 뒤가 아티스트다
  const channelKey = normalizeMatch(channel);
  const looksLikeChannel = (part) => {
    const key = normalizeMatch(part);
    // 한 글자짜리 한자 예명("遊")도 채널명(宮下遊)에 들어 있으면 인정한다
    const meaningful = key.length >= 2 || /[\u3040-\u9fff]/.test(part);
    // 채널명 쪽이 한 글자로 줄어든 경우("U/M/A/A Inc." → "U")에는 포함 관계를 보지 않는다
    return !!channelKey && !!key && meaningful && (key === channelKey || channelKey.includes(key)
      || ((channelKey.length >= 2 || /[\u3040-\u9fff]/.test(channelKey)) && key.includes(channelKey)));
  };
  const pair = (index) => {
    const [a, b] = [parts[index], parts[index + 1]];
    if (isVocalist(b) !== isVocalist(a)) return isVocalist(b) ? { title: a, artist: b } : { title: b, artist: a };
    // "픽서/flower - 누유리": 보컬 이름이 붙은 쪽이 곡명
    const tagged = (part) => VOCALIST_SLASH_RE.test(part.replace(BRACKET_RE, ' '));
    if (tagged(a) !== tagged(b)) return tagged(a) ? { title: a, artist: b } : { title: b, artist: a };
    if (looksLikeChannel(b) && !looksLikeChannel(a)) return { title: a, artist: b };
    if (looksLikeChannel(a) && !looksLikeChannel(b)) return { title: b, artist: a };
    const titleFirst = /^[\/／]$/.test(seps[index]);
    return titleFirst ? { title: a, artist: b } : { title: b, artist: a };
  };
  if (parts.length < 2 || !parts[0] || !parts[1]) {
    const whole = withLabel({ title: text, artist: '', titleOnly: true });
    // "DECO*27 고스트 룰" — 구분자 없이 채널명으로 시작하면 뒤가 곡명
    if (channel.length >= 3 && text.toLowerCase().startsWith(`${channel.toLowerCase()} `)) {
      return [withLabel({ title: text.slice(channel.length).trim(), artist: channel, titleOnly: true }), whole];
    }
    return [whole];
  }
  const first = pair(0);
  const splits = [withLabel({ ...first, titleOnly: true })];
  if (parts.length >= 3 && parts[parts.length - 1]) {
    splits.push(withLabel({ ...pair(parts.length - 2), titleOnly: true }));
  }
  splits.push(withLabel({ title: first.artist, artist: first.title, titleOnly: false }));
  return splits;
}

// 검색 순서: 1순위 조합 제목×아티스트(≤4) → 나머지 조합(각 ≤1) → 제목 단독(≤3). 첫 결과가 나오는 조합에서 멈추고,
// 제목 단독 검색은 여러 아티스트가 섞여 오므로 이후 rankLyricCandidates가 아티스트 일치로 골라낸다.
function buildLyricQueries(rawTitle, rawAuthor) {
  const cleanedChannel = cleanChannelName(rawAuthor);
  // 끝의 커버 표기("　Cover. LOLUET", "（cover）", "covered by X")는 곡명이 아니다 — 떼고 해석한다
  const coverless = String(rawTitle || '').replace(/[\s\u3000]*[(（\[【]?\s*(?<![A-Za-z])(?:covered\s+by|cover(?:ed)?(?:\s+by)?|歌ってみた|唄ってみた|うたってみた|うたった|歌った|唄った|カバー|커버)(?![A-Za-z])\s*[.:：]?[^)）\]】]{0,40}[)）\]】]?\s*$/i, '').trim() || String(rawTitle || '');
  const splits = splitArtistTitle(stripTitleNoise(coverless), primaryArtist(cleanedChannel))
    .map((split) => ({ ...split, title: dropVocalist(stripFeat(split.title) || split.title) }));
  // "Crazy (feat. Yina) by chomin" — 피처링 표기 뒤의 "by 가수"는 가수 표기(잡음 제거 전 원래 제목으로 판단 —
  // "Stand by Me"처럼 제목 속 by는 그대로 둔다)
  const byForm = String(rawTitle || '').match(/^(.+?)\s*[(（\[]?\s*(?:feat\.?|ft\.?)[^)）\]]*[)）\]]?\s+by\s+([^()（）\[\]【】「」]{2,40})$/i);
  if (byForm && byForm[1].trim()) splits.unshift({ title: byForm[1].trim(), artist: byForm[2].trim(), labels: [], titleOnly: true });
  // "glory MAX - 나의 최대치로 너와 함께할게 - by TAK"
  const byTail = !byForm && stripTitleNoise(coverless).match(/^(.+?)\s+[-–—]\s+by\s+(\S.{0,39})$/i);
  if (byTail) splits.unshift({ title: byTail[1].trim(), artist: byTail[2].trim(), labels: [], titleOnly: true });
  // "Lanndo / ぬゆり Official"·"john / TOOBOE"처럼 이름을 나란히 적은 채널은 이름마다
  const channel = [...new Set(cleanedChannel.split(/\s+[\/／]\s+/).flatMap((name) => nameVariants(primaryArtist(name))))];
  const pairs = [];
  const seen = new Set();
  const add = (title, artist) => {
    const key = (title + ' ' + artist).toLowerCase();
    if (!title || seen.has(key)) return;
    seen.add(key);
    pairs.push({ title, artist });
  };
  const allTitles = [];
  const allArtists = [];
  const titleOnly = [];
  const primaryTitles = [];
  const matchTitles = [];
  const asideTitles = [];
  splits.forEach((split, index) => {
    const titles = nameVariants(stripFeat(split.title)).slice(0, 3);
    asideTitles.push(...asideVariants(stripFeat(split.title)));
    if (split.titleOnly) {
      // 첫 조합의 괄호 병기 변형(해바라기 / ひまわり / Himawari)은 정식 제목이다 — 단 주 제목과 문자 체계가
      // 다른 것만("Trapstar Lifestyle (Deluxe)"의 Deluxe처럼 같은 알파벳 꼬리표는 제목이 아니다)
      if (titles[0]) primaryTitles.push(titles[0]);
      if (index === 0) {
        const script = (t) => (/[가-힣]/.test(t) ? 'ko' : /[ぁ-んァ-ン一-龯]/.test(t) ? 'ja' : 'latin');
        for (const t of titles.slice(1)) if (script(t) !== script(titles[0])) primaryTitles.push(t);
      }
      matchTitles.push(...titles);
    }
    const artists = [
      ...nameVariants(primaryArtist(split.artist)),
      ...(index === 0 ? [...channel, ...split.labels.flatMap((label) => nameVariants(primaryArtist(label)))] : []),
    ].slice(0, 2);
    allTitles.push(...titles);
    allArtists.push(...artists);
    if (index === 0) for (const title of titles) for (const artist of artists) add(title, artist);
    else if (titles[0] && artists[0]) add(titles[0], artists[0]);
    if (split.titleOnly) titleOnly.push(...titles);
  });
  for (const title of titleOnly.slice(0, 3)) add(title, '');
  if (pairs.length === 0 && String(rawTitle || '').trim()) add(String(rawTitle).trim(), '');
  // 원어 표기가 섞여 있으면(가나) 일본 곡이다 — 동명의 한국 곡을 걸러내는 데 쓴다
  const expectJapanese = /[ぁ-んァ-ン]/.test(String(rawTitle || ''));
  // 커버 영상("Cover. LOLUET", "歌ってみた", "커버") — 가수 칸은 커버한 사람이라 원곡 가사와 가수가 안 맞는다
  const cover = /\bcover(?:ed)?\b|歌ってみた|唄ってみた|うたってみた|うたった|歌った|唄った|カバー|커버|불러\s*보?았다|불러\s*봤다/i.test(String(rawTitle || ''));
  const outTitles = matchTitles.length > 0 ? matchTitles : allTitles;
  // "곡명 - 커버 가수 Cover": 커버 표기 바로 앞 이름은 커버한 사람이고 앞쪽이 곡명. 괄호 속 원제("메구미노히토(め組のひと)")도
  // 곡명 후보 — 둘째 검색어와 비교용 제목에 넣는다
  if (cover && coverless !== String(rawTitle || '').trim()) {
    const cm = stripTitleNoise(coverless).match(/^(.+?)\s+[-–—]\s+([^-–—]{1,30})$/);
    if (cm) {
      const head = cm[1].replace(/^\s*[\[［【][^\]］】]*[\]］】]\s*/, '').replace(/[「」『』]/g, '').trim();
      const inner = (head.match(/[(（]([^()（）]+)[)）]/) || [])[1];
      const extra = [inner, head.replace(/[(（][^()（）]*[)）]/g, '').trim()].filter(Boolean).map((t) => t.trim());
      extra.slice().reverse().forEach((t) => { if (!pairs.some((p) => p.title === t && !p.artist)) pairs.splice(1, 0, { title: t, artist: '' }); });
      for (const t of extra) { if (!outTitles.includes(t)) outTitles.push(t); if (!primaryTitles.includes(t)) primaryTitles.push(t); }
    }
  }
  return { pairs, titles: outTitles, primaryTitles, asideTitles, artists: [...allArtists, ...channel], expectJapanese, cover };
}

function hasKana(text) {
  return /[ぁ-んァ-ン]/.test(String(text || ''));
}

function candidateIsJapanese(candidate) {
  return hasKana(candidate.title) || hasKana(candidate.artist) || (candidate.lines || []).some((line) => hasKana(line.text));
}

// 제목 유사도: 정규화 후 같으면 1, 한쪽이 다른 쪽을 포함하면 길이 비율(짧은/긴) — "Deluxe" vs "Night Deluxe"는
// 0.55라 걸러지고 "Black Star (검은 별)" vs "Black Star"는 괄호가 벗겨져 1이 된다.
function titleSimilarity(value, query) {
  const actual = normalizeMatch(value);
  const wanted = normalizeMatch(query);
  if (!actual || !wanted) return 0;
  if (actual === wanted) return 1;
  if (actual.includes(wanted) || wanted.includes(actual)) {
    // 남는 글자가 숫자뿐이면 다른 편이다("Invasion" ↔ "Invasion #11")
    const [long, short] = actual.length > wanted.length ? [actual, wanted] : [wanted, actual];
    if (/^\d+$/.test(long.replace(short, ''))) return 0.5;
    return Math.min(actual.length, wanted.length) / Math.max(actual.length, wanted.length);
  }
  return 0;
}

function bestTitleScore(value, titles) {
  return (titles || []).reduce((best, query) => Math.max(best, titleSimilarity(value, query)), 0);
}

// 후보 채택 기준: 제목이 거의 같고(≥0.8) 아티스트도 맞거나, 주 제목과 정확히 같다.
// 괄호 병기 같은 보조 제목 변형("keep me going (BIRDBRAIN)"의 BIRDBRAIN)은 아티스트까지 맞아야 한다 —
// 그렇지 않으면 이름만 같은 다른 곡이 걸린다.
// 제목만 정확히 같고 아티스트는 다른 후보(동명이곡)는 재생시간이 맞을 때만 받는다 — 재생시간을 아는 경우에 한해.
// DB 항목 제목도 유튜브 제목처럼 "아티스트 - 제목 feat.X" 꼴로 올라온 것이 많다("Chenomio - フィクションです。feat.重音テト").
// 그대로 비교하면 우리 제목(フィクションです。)과 길이 비율이 낮아 걸러지므로, 항목 쪽도 같은 정제를 거쳐
// 아티스트 조각·feat·잡음을 뗀 '핵심 제목'을 함께 비교한다.
// 괄호 속 병기 제목("ポッペンキュート (Pop & Cute)" — Genius·NetEase의 원제+영문 표기). 비교용 정규화가 괄호 속을
// 지우므로 따로 꺼낸다. 아티스트까지 맞아야 하는 비교에서만 쓴다(이름만 같은 다른 곡 방지).
function candidateBracketTitles(candidate) {
  const out = [];
  for (const m of String(candidate.title || '').matchAll(/[\(\[（［【]([^()\[\]（）［］【】]+)[\)\]）］】]/g)) {
    const inner = m[1].trim();
    if (inner && !NOISE_BRACKET_RE.test(inner)) out.push(inner);
  }
  return out;
}

function candidateTitleVariants(candidate, withBrackets = false) {
  const raw = String(candidate.title || '');
  const out = [raw, ...(candidate.altTitles || [])]; // NetEase 별칭·번역 제목
  if (withBrackets) out.push(...candidateBracketTitles(candidate));
  const cleaned = stripFeat(stripTitleNoise(raw));
  if (cleaned && cleaned !== raw) out.push(cleaned);
  const artistKey = normalizeMatch(candidate.artist);
  // "Chenomio -フィクションです。"처럼 구분자 한쪽에만 공백이 있는 경우: 앞 조각이 아티스트면 뒤만 남긴다
  const loose = (cleaned || raw).match(/^(.+?)\s*[-–—_|:：]\s*(.+)$/);
  if (loose) {
    const [, head, tail] = loose;
    const headKey = normalizeMatch(head);
    if (artistKey && headKey && (headKey === artistKey || artistKey.includes(headKey) || headKey.includes(artistKey))) out.push(tail.trim());
  }
  const { parts } = splitOutsideBrackets(cleaned || raw);
  if (parts.length >= 2) {
    const rest = parts.filter((part) => {
      const key = normalizeMatch(part);
      return !(artistKey && key && (key === artistKey || artistKey.includes(key) || key.includes(artistKey)));
    });
    if (rest.length > 0 && rest.length < parts.length) out.push(rest.join(' '));
    else out.push(...parts);
  }
  return out.filter(Boolean);
}

function bestCandidateTitleScore(candidate, titles, withBrackets = false) {
  return candidateTitleVariants(candidate, withBrackets).reduce((best, variant) => Math.max(best, bestTitleScore(variant, titles)), 0);
}

const GENERIC_TITLE_WORD = /^(?:acoustic|arrange[d]?|ver|version|cover|covered|remix|mix|edit|live|audio|track|official|music|video|feat|inst|instrumental|short|full|size|the|and|with|from|piano|band|orchestra|remaster(?:ed)?|self)$/;
const INSTRUMENTAL_RE = /instrumental|\binst\.?(?:[)\]）】]|$)|off\s*vocal|karaoke|カラオケ|伴奏|纯音乐|純音樂|반주/i;
function lyricMatchScore(candidate, queries, targetDuration = 0) {
  // 채택에 아티스트 일치가 필요한 비교 — 괄호 병기 제목 포함. 단 후보의 괄호 속 글자와 우리 쪽 괄호 속 글자(곁말)끼리 맞은 것은
  // 빼고 본다: 커버 "사신 (死神 ; 米津玄師) … ／다즈비 COVER"에서 원곡 가수 米津玄師가 제목 후보가 되어 같은 커버 가수의
  // 다른 곡 "♡ Flamingo (米津玄師) / DAZBEE"가 제목·가수 모두 맞은 것으로 채택됐다(실측).
  // 후보의 괄호 밖 제목이 우리 제목과 낱말 하나라도 겹치면(「ずっと真夜中でいいのに。『TAIDADA』 (ZUTOMAYO - TAIDADA)」 ↔
  // 우리 "TAIDADA Audio Track (ZUTOMAYO – TAIDADA)") 곁말끼리 맞은 것도 인정한다 — 그땐 곁말이 정식 영문 제목이다.
  const asideKeys = new Set((queries.asideTitles || []).map(normalizeMatch));
  const ours = (queries.titles || []).map(normalizeMatch).filter((t) => !asideKeys.has(t)).join(' ');
  // 낱말은 후보 제목의 첫 조각(구분자 앞, 괄호 밖)에서만 — "海の幽霊 (米津玄師) ／ダズビー COVER"의 뒤 조각은 커버 가수 표기다.
  // acoustic·arrange 같은 판 표기도 제목 낱말이 아니다.
  const core = splitOutsideBrackets(String(candidate.title || '')).parts[0] || '';
  const words = core.replace(BRACKET_RE, ' ').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3);
  const related = words.some((w) => !GENERIC_TITLE_WORD.test(w) && ours.includes(w));
  const asides = related ? new Set() : asideKeys;
  const mainTitles = (queries.titles || []).filter((t) => !asides.has(normalizeMatch(t)));
  const title = Math.max(
    bestCandidateTitleScore(candidate, queries.titles),
    candidateBracketTitles(candidate).reduce((best, v) => Math.max(best, bestTitleScore(v, mainTitles)), 0),
  );
  // 제목만 맞는 채택(동명이곡·커버)은 곁말 제목으로는 하지 않는다(실측: 커버 원곡 가수 "米津玄師" → 제목이 米津玄師인 다른 곡)
  const primary = bestCandidateTitleScore(candidate, (queries.primaryTitles || queries.titles).filter((t) => !asides.has(normalizeMatch(t))));
  const artist = artistMatchScore(candidate.artist, queries.artists);
  const hasArtistQuery = (queries.artists || []).length > 0;
  // 가수 칸에 영상 제목을 통째로 넣은 쓰레기 항목(제목과 같거나 비정상적으로 김)도 '가수 미상'으로 본다
  // 길이 판정은 괄호 병기·피처링을 뗀 핵심 이름으로(Genius·NetEase의 "東京真中 (Tokyo Manaka) (Ft. 重音テト (Kasane Teto))" 같은
  // 정상 표기가 40자를 넘어 걸리던 문제) — 쓰레기 항목은 괄호를 떼도 길거나 제목과 같다
  const artistCore = stripFeat(String(candidate.artist || '').replace(/[\(\[（【［][^()\[\]（）【】［］]*[\)\]）】］]/g, ' ')).trim();
  const unknownArtist = !candidate.artist || /알\s*수\s*없음|unknown/i.test(candidate.artist)
    || artistCore.length > 40 || normalizeMatch(candidate.artist) === normalizeMatch(candidate.title);
  const raw = bestTitleScore(candidate.title, queries.titles); // 정제 없이 제목 그대로의 일치도 (동점 정리용)
  // 반주·노래방 등록본("양치기 소녀 (Instrumental)")은 제목이 같아도 가사가 아니다 — 우리 제목에 그런 표기가 없으면 받지 않는다
  if (INSTRUMENTAL_RE.test(String(candidate.title || '')) && !(queries.titles || []).some((t) => INSTRUMENTAL_RE.test(t))) {
    return { title, artist, raw: bestTitleScore(candidate.title, queries.titles), accepted: false };
  }
  let accepted = !unknownArtist && title >= 0.8 && (artist > 0 || !hasArtistQuery);
  // 가수 칸이 한두 글자 영문·숫자("ss"·"k")인 등록본은 가수가 맞을 때만 — 제목만 같다고 받으면 엉뚱한 곡이다(실측: 인스턴트 뮤직
  // → 가수 "ss"의 다른 보카로 곡 가사). IU처럼 진짜 짧은 이름은 가수가 맞아 위에서 채택된다.
  const junkArtist = /^[a-z0-9]{1,2}$/i.test(normalizeMatch(candidate.artist));
  // 커버 영상: 제목이 정확히 같으면 원곡 가수의 가사도 받는다(곡이 맞는지는 자동 싱크의 소리 판정이 확인한다)
  if (!accepted && queries.cover && primary === 1 && !unknownArtist && !junkArtist && (!queries.expectJapanese || candidateIsJapanese(candidate))) accepted = true;
  if (!accepted && primary === 1 && !unknownArtist && !junkArtist) {
    // 제목만 같고 가수가 다른 후보(동명이곡): 재생시간이 맞고, 일본 곡이면 후보도 일본 곡이어야 한다
    const canCheckDuration = targetDuration > 0 && candidate.duration > 0;
    // 음원 길이를 정확히 주는 출처는 엄격하게(영어 한 단어 제목의 다른 가수 곡이 ±15% 안에 흔히 든다 — 실측: パーフェクション →
    // Run-D.M.C. "Perfection"). 알송은 마지막 줄 시각이라 느슨하게 둔다
    const exactLength = candidate.source !== 'alsong';
    const durationOk = !canCheckDuration || (exactLength
      ? Math.abs(candidate.duration - targetDuration) <= 2500
      : durationMatchScore(candidate.duration, targetDuration) >= 0.85);
    const scriptOk = !queries.expectJapanese || candidateIsJapanese(candidate);
    // 영문 제목("wandering"·"Overture")은 같은 이름의 다른 곡이 흔하다 — 알송처럼 음원 길이를 모르는 출처에서, 양쪽 가수가
    // 모두 영문인데도 서로 다르면 다른 곡이다
    const latin = (t) => /[a-z]/i.test(t) && !/[^\u0000-\u024f]/.test(t);
    const otherLatinArtist = !exactLength && latin(String(candidate.title)) && latin(String(candidate.artist)) && (queries.artists || []).some(latin);
    accepted = durationOk && scriptOk && !otherLatinArtist;
  }
  // 가수 칸이 빈 등록본은 제목이 길고 정확히 같을 때만 — 우연히 같기 어려운 제목("glory MAX -나의 최대치로 너와 함께할게-")
  if (!accepted && unknownArtist && primary === 1) {
    const longest = Math.max(0, ...(queries.primaryTitles || queries.titles).map(normalizeMatch)
      .filter((t) => candidateTitleVariants(candidate).some((v) => normalizeMatch(v) === t)).map((t) => t.length));
    accepted = longest >= 10 && (!queries.expectJapanese || !(candidate.lines || []).length || candidateIsJapanese(candidate));
  }
  return { title, artist, raw, accepted };
}

function bestMatchScore(value, queries) {
  return (queries || []).reduce((best, query) => Math.max(best, textMatchScore(value, query)), 0);
}

// 가수 일치도: 글자가 맞으면 그 점수, 아니면 발음이 같을 때 0.5(문자 체계만 다른 같은 가수)
function artistMatchScore(value, queries) {
  const text = bestMatchScore(value, queries);
  if (text > 0 || !value) return text;
  // 여러 명이면 이름마다 따로도 본다("권기백, ANDY PLAGER" ↔ "Kwon Ki Baek")
  const names = [value, ...String(value).split(/\s*[,、&＆;／\/×]\s*/).filter(Boolean)];
  const each = names.length > 2 ? names.slice(1).reduce((best, name) => Math.max(best, bestMatchScore(name, queries)), 0) : 0;
  if (each >= 1) return 0.75;
  return names.some((name) => (queries || []).some((q) => phoneticArtistMatch(name, q))) ? 0.5 : 0;
}

function markLyricLanguage(candidate, fallbackNotice = false) {
  const lines = candidate.lines || [];
  const korean = candidate.hasKorean === true || lines.some((line) => hasHangul(line.text));
  return {
    ...candidate,
    hasKorean: korean,
    language: korean ? 'ko' : 'original',
    fallbackNotice: !korean && fallbackNotice ? '한글 번역 없음 · 원어 가사' : (candidate.fallbackNotice || ''),
  };
}

// 정렬: 채택 기준을 통과한 후보 → 제목 유사도 → 아티스트 일치 → 한글 가사 → 재생시간 근사 → 한글 양.
// 예전에는 한글 여부를 최우선으로 두어, 이름만 비슷한 다른 곡의 한글 가사가 진짜 곡을 이기곤 했다.
function rankLyricCandidates(candidates, queries, targetDuration) {
  return [...candidates]
    .map((candidate) => ({ ...markLyricLanguage(candidate), match: lyricMatchScore(candidate, queries, targetDuration) }))
    .sort((a, b) => {
      if (a.match.accepted !== b.match.accepted) return b.match.accepted ? 1 : -1;
      const titleScore = b.match.title - a.match.title;
      if (Math.abs(titleScore) > 0.05) return titleScore;
      const artistScore = b.match.artist - a.match.artist;
      if (artistScore) return artistScore;
      // 같은 곡이 여럿이면 제목이 깔끔한 항목("뭘 알어")을 "창모 - 뭘 알어 (REMIX)"보다 앞에
      const rawScore = b.match.raw - a.match.raw;
      if (Math.abs(rawScore) > 0.05) return rawScore;
      if (queries.expectJapanese) {
        const ja = candidateIsJapanese(b) - candidateIsJapanese(a);
        if (ja) return ja;
      }
      if (a.hasKorean !== b.hasKorean) return b.hasKorean ? 1 : -1;
      const durationScore = durationMatchScore(b.duration, targetDuration) - durationMatchScore(a.duration, targetDuration);
      if (Math.abs(durationScore) > 0.02) return durationScore;
      const hangul = hangulCount(b.lines) - hangulCount(a.lines);
      if (hangul) return hangul;
      // 끝까지 같으면 항상 같은 쪽을 고른다 — 같은 곡인데 실행마다 다른 등록본이 뽑히지 않게
      return String(a.source + a.id).localeCompare(String(b.source + b.id));
    });
}

// ── 알송 요청: 동시 4개 제한 + 재시도 ──
// 실측: 같은 요청을 동시에 16개 보내면 절반(16/32)이 응답 없이 멈춰 타임아웃되고, 4개 이하면 0건이었다.
// 예전엔 가사 본문 16건을 한꺼번에 요청했고, 실패가 "가사 없음"으로 처리·캐시되어 같은 곡이
// 찾아졌다 말았다 했다(아이리 칸나 - 최종화: 3번 중 2번 '못 찾음'). 동시 수를 묶고 실패하면 다시 시도한다.
const ALSONG_MAX_INFLIGHT = 4;
const ALSONG_TIMEOUT_MS = 3000; // 성공한 요청은 중간값 20~50ms, 최대 2.1초(실측) — 막힌 요청을 오래 기다리지 않는다
const ALSONG_ATTEMPTS = 3;
let alsongInflight = 0;
const alsongQueue = [];
// 검색 중 요청이 끝내 실패한 횟수 — "정말 없음"과 "네트워크 실패로 못 찾음"을 구분해 후자는 캐시하지 않게 한다
let lyricRequestFailures = 0;

function withAlsongSlot(task) {
  return new Promise((resolve, reject) => {
    const run = () => {
      alsongInflight += 1;
      task().then(resolve, reject).finally(() => {
        alsongInflight -= 1;
        const next = alsongQueue.shift();
        if (next) next();
      });
    };
    if (alsongInflight < ALSONG_MAX_INFLIGHT) run();
    else alsongQueue.push(run);
  });
}

async function alsongRequest(action, fields) {
  let lastError = null;
  for (let attempt = 0; attempt < ALSONG_ATTEMPTS; attempt++) {
    try {
      return await withAlsongSlot(() => alsongRequestOnce(action, fields));
    } catch (err) {
      lastError = err;
      await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
    }
  }
  lyricRequestFailures += 1;
  throw lastError;
}

function alsongRequestOnce(action, fields) {
  const fieldXml = Object.entries(fields)
    .map(([key, value]) => `<ns1:${key}>${xmlEscape(value)}</ns1:${key}>`)
    .join('');
  const body = `<?xml version="1.0" encoding="UTF-8"?>
  <SOAP-ENV:Envelope xmlns:SOAP-ENV="http://www.w3.org/2003/05/soap-envelope" xmlns:ns1="ALSongWebServer">
    <SOAP-ENV:Body><ns1:${action}>${fieldXml}</ns1:${action}></SOAP-ENV:Body>
  </SOAP-ENV:Envelope>`;

  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: 'lyrics.alsong.co.kr',
      port: 80,
      path: '/alsongwebservice/service1.asmx',
      method: 'POST',
      headers: {
        'Content-Type': 'text/xml;charset=utf-8',
        'Content-Length': Buffer.byteLength(body),
        'User-Agent': 'gSOAP/2.7',
        SOAPAction: `ALSongWebServer/${action}`,
      },
    }, (res) => {
      const chunks = [];
      res.setEncoding('utf8');
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(new Error(`ALSong HTTP ${res.statusCode}`));
        resolve(chunks.join(''));
      });
    });
    req.setTimeout(ALSONG_TIMEOUT_MS, () => req.destroy(new Error('ALSong request timeout')));
    req.on('error', reject);
    req.end(body);
  });
}

function lyricCandidate(source, data) {
  const lines = data.lines || [];
  return {
    source,
    id: String(data.id || ''),
    title: data.title || '',
    artist: data.artist || '',
    album: data.album || '',
    duration: Number(data.duration) || 0,
    lines,
    hasKorean: data.hasKorean === true || lines.some((line) => hasHangul(line.text)),
  };
}

// 싱크 없는 가사(본문만): 줄마다 time 0, 후보에 plain 표시 — 화면은 스크롤로 보여 준다
function parsePlainLyrics(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map((line) => line.replace(/\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/g, '').trim())
    .filter((line) => line && !/^(?:作词|作曲|编曲|作詞|作曲|編曲|lyrics?|composer|arranger)\s*[:：]/i.test(line))
    .map((text) => ({ time: 0, text }));
}

// 동시 실행 개수를 제한해 배열을 처리한다 (외부 서비스에 요청을 한꺼번에 쏟아붓지 않도록)
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  }));
  return out;
}

async function fetchJson(url, headers = {}, timeout = 6000) {
  try {
    const response = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json', ...headers }, signal: AbortSignal.timeout(timeout) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } catch (err) {
    lyricRequestFailures += 1; // 타임아웃·네트워크 오류 — '없음'이 아니라 '모름'
    return null;
  }
}

// ── LRCLIB: 검색 한 번에 1~2초라 예전처럼 조합을 하나씩 순서대로 기다리면 10초 넘게 걸렸다.
// 앞의 2조합을 동시에 보내고, 채택 기준을 통과하는 후보가 없을 때만 나머지(최대 4조합)를 동시에 더 보낸다.
// 싱크 가사가 없는 항목의 본문(plainLyrics)은 plain 후보로 남긴다 — 다른 데서 싱크를 못 찾았을 때의 대안.
async function fetchLrclibCandidates(queries, targetDuration = 0) {
  const result = [];
  const seen = new Set();
  const take = (json) => {
    for (const item of Array.isArray(json) ? json : []) {
      const key = String(item.id || `${item.trackName}:${item.artistName}:${item.albumName}`);
      if (seen.has(key)) continue;
      seen.add(key);
      const synced = item.syncedLyrics ? parseLrc(item.syncedLyrics) : [];
      const plain = !synced.length && item.plainLyrics ? parsePlainLyrics(item.plainLyrics) : [];
      if (!synced.length && !plain.length) continue;
      result.push({
        ...lyricCandidate('lrclib', {
          id: item.id, title: item.trackName, artist: item.artistName, album: item.albumName,
          duration: Number(item.duration) * 1000, lines: synced.length ? synced : plain,
        }),
        plain: !synced.length,
      });
    }
  };
  const search = (pair) => {
    const query = new URLSearchParams({ track_name: pair.title });
    if (pair.artist) query.set('artist_name', pair.artist);
    return fetchJson(`https://lrclib.net/api/search?${query}`);
  };
  const waves = [queries.pairs.slice(0, 2), queries.pairs.slice(2, 6)];
  for (const wave of waves) {
    if (!wave.length) break;
    (await mapLimit(wave, 4, search)).forEach(take);
    if (result.some((c) => !c.plain && lyricMatchScore(c, queries, targetDuration).accepted)) break;
  }
  return result;
}

// ── NetEase Cloud Music: 일본·중국 곡, 보컬로이드·버튜버 곡의 싱크 가사가 많고 곡 길이를 정확히 준다.
// 검색어(곡명+가수)로 곡을 찾고, 메타데이터로 채택 기준을 통과한 상위 3곡만 가사를 받는다.
const NETEASE_HEADERS = { Referer: 'https://music.163.com/' };

async function fetchNeteaseCandidates(queries, targetDuration = 0) {
  const keywords = [];
  for (const pair of queries.pairs) {
    const k = `${pair.title} ${pair.artist || ''}`.trim();
    if (k && !keywords.includes(k)) keywords.push(k);
    if (keywords.length >= 3) break;
  }
  const songs = new Map();
  const search = (k) => fetchJson(`https://music.163.com/api/search/get?s=${encodeURIComponent(k)}&type=1&limit=10`, NETEASE_HEADERS);
  const take = (json) => {
    for (const song of (json && json.result && json.result.songs) || []) {
      if (songs.has(song.id)) continue;
      songs.set(song.id, {
        ...lyricCandidate('netease', {
          id: song.id,
          title: song.name,
          artist: (song.artists || []).map((a) => a.name).join(', '),
          album: song.album && song.album.name,
          duration: Number(song.duration) || 0,
        }),
        // 번역·별칭 제목("夜に駆ける"의 별칭 등) — 제목 비교에 함께 쓴다
        altTitles: [...(song.alias || []), ...(song.transNames || [])].filter(Boolean),
      });
    }
  };
  (await mapLimit(keywords, 3, search)).forEach(take);
  const accepted = () => rankLyricCandidates([...songs.values()], queries, targetDuration).filter((c) => c.match.accepted);
  // 가수 이름을 붙이면 결과가 없는 곡이 있다 — 채택할 곡이 없을 때만 제목 단독으로 한 번 더
  if (!accepted().length) for (const json of await mapLimit(titleKeywords(queries, keywords), 2, search)) take(json);
  const picked = accepted().slice(0, 3);
  const resolved = await mapLimit(picked, 3, async (song) => {
    const body = await neteaseLyricLines(song.id);
    if (!body) return null;
    const { match, ...rest } = song;
    return { ...rest, lines: body.lines, plain: body.plain, hasKorean: false };
  });
  return resolved.filter(Boolean);
}

async function neteaseLyricLines(id) {
  const json = await fetchJson(`https://music.163.com/api/song/lyric?id=${id}&lv=1&tv=-1`, NETEASE_HEADERS);
  const text = json && json.lrc && json.lrc.lyric;
  if (!text) return null;
  const synced = parseLrc(text).filter((line) => !/^(?:作词|作曲|编曲|作詞|編曲|制作人|混音|母带)\s*[:：]/.test(line.text));
  const plain = synced.length ? [] : parsePlainLyrics(text);
  if (!synced.length && !plain.length) return null;
  return { lines: synced.length ? synced : plain, plain: !synced.length };
}

// ── Kugou(酷狗): 중국 음원 서비스지만 일본·한국 곡(보컬로이드·애니·K-pop)의 사람이 맞춘 싱크 가사가 많고 곡 길이를
// 준다(키·로그인 없는 공개 엔드포인트 — 데스크톱 클라이언트가 쓰는 것). QQ Music(같은 TME 계열 — 가사 목록이 대부분 겹친다)은
// 검색 10번 남짓이면 빈 결과(code 2001)로 막혀 뺐다(2026-12-01 실측). NetEase와 같은 방식: 검색어(가수+곡명)로 곡을 찾고,
// 메타데이터로 채택 기준을 통과한 상위 2곡만 가사를 받는다. 측정: test/lyrics-eval/eval-store.js (들은 글자로 채점).
// 가사 맨 앞에 "곡명 - 가수"·"词：…"·"曲：…" 같은 머리줄을 전주 구간에 고르게 박아 둔다 — 떼어 낸다.
const LRC_CREDIT_RE = /^(?:作?[词詞曲]|[编編]曲|作[词詞]|制作人?|製作|监制|混音|母带|和声|录音|吉他|贝斯|鼓|弦乐|键盘|出品|发行|企划|统筹|op|sp|lyricist|lyrics|composer|arranger|producer|vocal|歌|唄|演唱)\s*[:：]/i;
const LRC_NOTICE_RE = /著作权|版权|未经.*许可|翻译由|纯音乐|請欣賞|请欣赏|暂无歌词/;
function stripLrcHeader(lines, title) {
  const titleKey = normalizeMatch(title);
  return (lines || []).filter((line, i) => {
    const first = String(line.text).split('\n')[0];
    if (LRC_NOTICE_RE.test(first)) return false;
    if (i >= 8) return true;
    if (LRC_CREDIT_RE.test(first)) return false;
    // "アイドル - YOASOBI (ヨアソビ)" 머리줄 (곡명이 들어 있는 "A - B" 꼴)
    return !(/\s[-–—]\s/.test(first) && titleKey && normalizeMatch(first).includes(titleKey));
  });
}

// 제목 단독 검색어(이미 쓴 것 제외) 앞의 2개
function titleKeywords(queries, used, max = 2) {
  return [...new Set((queries.primaryTitles || queries.titles).filter((t) => normalizeMatch(t).length >= 2))].filter((t) => !used.includes(t)).slice(0, max);
}

// 검색 키워드: 가수가 있는 조합 앞의 3개 ("가수 곡명")
function artistKeywords(queries, max = 3) {
  const out = [];
  for (const pair of queries.pairs) {
    const k = `${pair.artist || ''} ${pair.title}`.trim();
    if (pair.artist && k && !out.includes(k)) out.push(k);
    if (out.length >= max) break;
  }
  if (!out.length && queries.pairs[0]) out.push(queries.pairs[0].title);
  return out;
}

async function pickAndResolve(source, list, queries, targetDuration, fetchLines) {
  const picked = rankLyricCandidates(list, queries, targetDuration).filter((c) => c.match.accepted).slice(0, 2);
  const resolved = await mapLimit(picked, 2, async (song) => {
    const body = await fetchLines(song);
    if (!body) return null;
    const { match, ...rest } = song;
    return { ...rest, lines: body.lines, plain: body.plain, hasKorean: body.lines.some((l) => hasHangul(l.text)) };
  });
  return resolved.filter(Boolean);
}

function lrcBody(text, title) {
  if (!text) return null;
  const synced = stripLrcHeader(parseLrc(text), title);
  if (synced.length >= 4) return { lines: synced, plain: false };
  return null;
}

async function fetchKugouCandidates(queries, targetDuration = 0) {
  const songs = new Map();
  const search = (k) => fetchJson(`http://mobilecdn.kugou.com/api/v3/search/song?format=json&keyword=${encodeURIComponent(k)}&page=1&pagesize=10&showtype=1`);
  const take = (json) => {
    for (const s of (json && json.data && json.data.info) || []) {
      if (!s.hash || songs.has(s.hash)) continue;
      songs.set(s.hash, lyricCandidate('kugou', { id: `${s.hash}`, title: s.songname, artist: s.singername, album: s.album_name, duration: (Number(s.duration) || 0) * 1000 }));
    }
  };
  const keywords = artistKeywords(queries);
  (await mapLimit(keywords, 3, search)).forEach(take);
  if (!rankLyricCandidates([...songs.values()], queries, targetDuration).some((c) => c.match.accepted)) {
    (await mapLimit(titleKeywords(queries, keywords), 2, search)).forEach(take);
  }
  return pickAndResolve('kugou', [...songs.values()], queries, targetDuration, (song) => kugouLyricLines(song.id, song.duration, song.title));
}

// id = 곡 hash. 가사 후보 검색(hash+길이) → 1순위 가사 내려받기(base64 LRC)
async function kugouLyricLines(hash, duration, title = '') {
  const found = await fetchJson(`http://lyrics.kugou.com/search?ver=1&man=yes&client=pc&hash=${encodeURIComponent(hash)}${duration ? `&duration=${Math.round(duration)}` : ''}`);
  const cand = found && (found.candidates || [])[0];
  if (!cand) return null;
  const dl = await fetchJson(`http://lyrics.kugou.com/download?ver=1&client=pc&id=${cand.id}&accesskey=${cand.accesskey}&fmt=lrc&charset=utf8`);
  if (!dl || !dl.content) return null;
  return lrcBody(Buffer.from(dl.content, 'base64').toString('utf8'), title || cand.song);
}

// 조합을 순서대로 검색하되 첫 결과에서 멈추지 않는다 — 앞 조합이 이름만 비슷한 엉뚱한 곡을 돌려주고
// 진짜 곡은 뒤 조합에서 나오는 경우가 있어, 채택 기준을 통과하는 후보가 나올 때까지(최대 6조합) 모아 병합한다.
async function fetchAlsongCandidates(queries) {
  const merged = new Map();
  let tried = 0;
  for (const search of queries.pairs) {
    if (tried >= 6) break;
    tried += 1;
    try {
      const fields = { encData: ALSong_ENC_DATA, pageNo: 1, title: search.title };
      if (search.artist) fields.artist = search.artist;
      const xml = await alsongRequest('GetResembleLyricList2', fields);
      for (const block of xmlBlocks(xml, 'ST_SEARCHLYRIC_LIST')) {
        const item = lyricCandidate('alsong', {
          id: xmlText(block, 'lyricID'),
          title: xmlText(block, 'title'),
          artist: xmlText(block, 'artist'),
          album: xmlText(block, 'album'),
        });
        if (item.id && !merged.has(item.id)) merged.set(item.id, item);
      }
      const hit = [...merged.values()].some((item) => lyricMatchScore(item, queries).accepted);
      if (hit) break; // 진짜 곡 후보가 나왔으면 더 넓은(느슨한) 조합은 검색하지 않는다
    } catch {}
  }
  return [...merged.values()];
}

async function resolveLyricCandidate(candidate) {
  if (!candidate) return null;
  if (candidate.lines && candidate.lines.length > 0) return markLyricLanguage(candidate);
  if (candidate.source !== 'alsong' || !candidate.id) return null;
  try {
    const xml = await alsongRequest('GetLyricByID2', { encData: ALSong_ENC_DATA, lyricID: Number(candidate.id) });
    const lyric = xmlText(xml, 'lyric');
    const lines = parseLrc(lyric);
    if (lines.length === 0) return null;
    const duration = Math.max(candidate.duration || 0, lines[lines.length - 1].time);
    return markLyricLanguage({ ...candidate, duration, lines });
  } catch {
    return null;
  }
}

async function resolveAlsongCandidates(queries, targetDuration) {
  // 최대 100건이 오므로 가사 본문을 받기 전에 메타(제목/아티스트 일치)로 먼저 추려 16건만 조회한다
  const metadata = rankLyricCandidates(await fetchAlsongCandidates(queries), queries, 0).slice(0, 16);
  const resolved = (await Promise.all(metadata.map((candidate) => resolveLyricCandidate(candidate)))).filter(Boolean);
  // 몇 줄짜리 등록본("." 두 줄, 제목 한 줄)은 가사가 아니다
  return rankLyricCandidates(resolved.filter((c) => c.lines.filter((l) => normalizeMatch(l.text)).length >= 4), queries, targetDuration);
}

// 채택된 후보들은 같은 곡의 중복 등록본이다 — 고른 가사의 제목이 원어라도, 그중 한글 제목 등록본이 있으면
// 표기(곡명·아티스트)만 그쪽을 쓴다. 번역 모델 없이 "한국어 제목"을 얻는 가장 값싼 길.
// 표기용 제목 정리: DB 등록본 제목엔 "[가사/해석/발음]" 같은 꼬리표가 붙어 있는 경우가 많다 — 표기에서만 뗀다
function cleanLyricLabel(title) {
  const cleaned = stripFeat(stripTitleNoise(title));
  return cleaned || String(title || '');
}

function preferKoreanLabel(chosen, accepted, queries) {
  if (!chosen) return chosen;
  if (hasHangul(chosen.title)) return { ...chosen, title: cleanLyricLabel(chosen.title) };
  const ko = accepted.find((c) => hasHangul(c.title) && !/[\(\[]/.test(c.title.trim()[0] || ''));
  if (ko) {
    return { ...chosen, title: cleanLyricLabel(ko.title), artist: hasHangul(ko.artist) || !chosen.artist ? ko.artist || chosen.artist : chosen.artist };
  }
  // DB에 한글 등록본이 없으면 영상 제목의 한글 표기(괄호 병기·병렬 표기)라도 쓴다 — 같은 영상에서 나온 제목이라 안전
  const fromVideo = (queries && queries.primaryTitles || []).find((t) => hasHangul(t));
  if (fromVideo) return { ...chosen, title: fromVideo };
  return { ...chosen, title: cleanLyricLabel(chosen.title) };
}

// ── 유튜브 '음악' 정보 카드(Content ID 기반 곡명·아티스트)로 만든 검색어 ──
// 영상 제목 해석은 채널마다 표기가 제각각이라 틀리기 쉽다(설명 문구·방송명·"제목 - 가수" 역순 등).
// 카드가 있으면 그 곡명·아티스트를 검색어 맨 앞에 두고, "제목만 같은 동명이곡" 판정의 기준 제목도
// 카드 제목으로만 삼는다 — 잘못 뽑힌 영상 제목 조각("Ado", "아 진짜 이걸 어캐 참아")이 같은 이름의
// 쓰레기 등록본을 끌어들이던 문제(실측)를 막는다.
function buildCardQueries(card) {
  const titles = nameVariants(stripFeat(stripTitleNoise(card.title))).slice(0, 3);
  const artistParts = String(card.artist || '')
    .split(/\s*[,&、×]\s*|\s+[\/／]\s+|\s+(?:feat\.?|ft\.?|x|with)\s+/i)
    .map((a) => a.trim())
    .filter(Boolean);
  const artists = [...new Set(artistParts.flatMap((a) => nameVariants(primaryArtist(a))))].slice(0, 4);
  const pairs = [];
  for (const t of titles) for (const a of artists.slice(0, 2)) pairs.push({ title: t, artist: a });
  for (const t of titles.slice(0, 2)) pairs.push({ title: t, artist: '' });
  return {
    pairs, titles, primaryTitles: titles, asideTitles: asideVariants(stripFeat(stripTitleNoise(card.title))), artists,
    expectJapanese: /[ぁ-んァ-ン]/.test(`${card.title} ${card.artist}`),
  };
}

// 두 검색어 묶음 합치기. cardFirst면 동명이곡 판정 기준 제목을 앞쪽(카드)으로만 둔다.
// 검색어는 번갈아 놓는다 — 출처마다 앞의 2~4개만 검색하므로 뒤에 붙이면 둘째 묶음(원어 제목 등)이 한 번도 검색되지 않는다
// (실측: "킬리피쉬 걸 - 카아이 유키"의 원제 キリフィッシュガール는 NetEase·Kugou·LRCLIB 모두에 있는데 못 찾았다)
function mergeQueries(first, second, cardFirst = true) {
  const seen = new Set();
  const mixed = [];
  for (let i = 0; i < Math.max(first.pairs.length, second.pairs.length); i += 1) mixed.push(first.pairs[i], second.pairs[i]);
  const pairs = mixed.filter(Boolean).filter((p) => {
    const key = `${p.title}\u0000${p.artist}`.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return {
    pairs,
    titles: [...first.titles, ...second.titles],
    primaryTitles: cardFirst ? first.primaryTitles : [...first.primaryTitles, ...second.primaryTitles],
    artists: [...first.artists, ...second.artists],
    asideTitles: [...(first.asideTitles || []), ...(second.asideTitles || [])],
    expectJapanese: first.expectJapanese || second.expectJapanese,
    cover: !!(first.cover || second.cover),
  };
}

// 가사 본문이 같은 곡인지: 블록의 첫 줄(원문)을 정규화해 겹치는 비율 — 표기가 다른 같은 곡(米津玄師 vs
// 요네즈 켄시)은 높고, 제목만 같은 다른 곡은 거의 0이다
function lyricFingerprint(lines) {
  return new Set((lines || []).map((l) => normalizeMatch(String(l.text).split('\n')[0])).filter((t) => t.length >= 4));
}

function lyricOverlap(a, b) {
  const A = lyricFingerprint(a);
  const B = lyricFingerprint(b);
  if (!A.size || !B.size) return 0;
  let shared = 0;
  for (const x of A) if (B.has(x)) shared += 1;
  return shared / Math.min(A.size, B.size);
}

// 출처별 '앞당겨 둔' 시각 보정 — 사람이 맞춘 싱크 가사는 노래가 시작되는 순간보다 일찍 찍혀 있다(가라오케 관례).
// 사용자 PC에 기록된 들은 글자로 잰 줄 시작 시각(앱 자동 싱크와 같은 계산: 정렬 + SYNC_CAL 250ms) 대비 등록본 시각의 차이 중앙값
// (test/lyrics-eval/eval-store.js, 2026-12-01): 알송 +690ms(97곡, p25 450 / p75 1090), NetEase +520ms(14곡), LRCLIB +460ms(13곡),
// Kugou +390ms(13곡). Bugs는 표본이 없어 그대로 둔다.
// 공식 음원(…- Topic) 영상에서도 +370~590ms라 영상 전주 길이 탓이 아니다. 자동 싱크(소리)가 돌면 그 결과가 이 값을 덮어쓴다
// (main timedFromResult는 남은 차이만 보고 옮긴다). 중앙값보다 조금 작게 — 늦게 뜨는 것이 일찍 뜨는 것보다 거슬린다.
const SOURCE_LEAD_MS = { alsong: 600, netease: 450, lrclib: 400, kugou: 350 };
function leadFix(c) {
  const ms = c && !c.plain && !c.timeline && SOURCE_LEAD_MS[c.source];
  if (!ms || !(c.lines || []).length) return c;
  return { ...c, leadFixMs: ms, lines: c.lines.map((l) => ({ ...l, time: l.time + ms })) };
}

const withTimeout = (promise, ms) => Promise.race([
  Promise.resolve(promise).catch(() => null),
  new Promise((resolve) => setTimeout(() => resolve(null), ms)),
]);

// 가사 고르기 — 출처를 순서대로 기다리지 않고 동시에 조회한다(예전엔 알송 → LRCLIB 조합별 순차라 최대 60초).
// 우선순위: ① 알송 한글 가사(곡명·가수 모두 일치) — 나오면 다른 출처를 기다리지 않고 바로 돌려준다
//          ② 알송 한글 가사(제목만 일치) — 다른 출처의 확실한 가사와 본문이 겹칠 때만(동명이곡 차단)
//          ③ LRCLIB·NetEase·Bugs 싱크 원어 가사(곡명·가수 일치) → ④ 알송 원어 → ⑤ 나머지 싱크 후보
//          ⑥ 텍스트 가사(싱크 없음 — 자동 싱크가 맞춘다): 설명란 > 두 출처가 본문이 일치하는 것 > Bugs·utaten·Genius·LRCLIB
// "진짜 그 곡의 가사"가 최우선: 일본 곡이면 가나가 없는 후보(한글 발음·로마자 표기)는 버리고, 같은 영상 설명란의
// 가사와 본문이 거의 안 겹치는 싱크 가사는 다른 곡으로 보고 설명란 가사를 쓴다. 최종 판정은 자동 싱크가 소리로 한다
// (lyrics-align.js — 다른 곡 가사는 연속 일치율 0~6%) — 그래서 후보 목록(alternatives·extras)을 함께 돌려준다.
// opts.musicInfo: 유튜브 음악 카드 {title, artist} 또는 그 Promise / opts.description: 영상 설명(또는 Promise)
async function findLyricsCandidates(title, artist, targetDuration, opts = {}) {
  // 표시 제목(한국어 현지화일 수 있음)과 임베드가 아는 원어 제목을 함께 검색어로 — 어느 표기로 등록돼 있든 찾게
  let videoQueries = buildLyricQueries(title, artist);
  for (const alt of opts.alt || []) {
    if (alt && alt.title) videoQueries = mergeQueries(videoQueries, buildLyricQueries(alt.title, alt.artist), false);
  }
  let card = await withTimeout(opts.musicInfo, 1500); // 카드는 보통 0.2~0.4초 — 늦으면 영상 제목만으로 간다
  // 가수 칸이 빈 카드는 곡 카드가 아니다(인물·게임 카드 — 실측: Pop & Cute 영상의 카드 = "도쿄 마나카"/"" → 그 이름이 곡명으로
  // 쓰여 "Doomer - 도쿄 마나카"라는 다른 곡 가사가 '제목 일치'로 채택됐다)
  if (card && !String(card.artist || '').trim()) card = null;
  if (!card || !card.title) card = cardFromDescription(await withTimeout(opts.description, 300)) || card;
  let queries = videoQueries;
  if (card && card.title) {
    let cardQueries = buildCardQueries(card);
    // 카드 제목이 영상 제목 꼴("【MV】クソデッカ★オーディエンサー / 夏色花梨＆小春六花")이면 똑같이 풀어서 쓴다
    if (/\s[\/／|]\s|[【「『]/.test(card.title)) cardQueries = mergeQueries(buildLyricQueries(card.title, card.artist), cardQueries, false);
    queries = mergeQueries(cardQueries, videoQueries);
  }
  // 설명란 타임라인(모음 영상의 트랙리스트) — 적힌 시각이 곧 싱크다. 다른 출처·자동 싱크 없이 바로 쓴다
  if (!opts.textOnly) {
    const timeline = extractDescriptionTimeline(await withTimeout(opts.description, 1500));
    if (timeline) {
      const best = { ...lyricCandidate('desc', { id: opts.videoId || '', title: (card && card.title) || title, artist: (card && card.artist) || artist, lines: timeline.lines }), timeline: true, origin: 'timeline', sync: { kind: 'timeline' } };
      return { best, alternatives: [], extras: null };
    }
  }
  // 1단계 — 곡 정보 확인(iTunes): 원어 곡명·가수("ポッペンキュート / 東京真中")를 찾아 모든 출처의 검색어 앞쪽에 넣는다
  const identities = (await withTimeout(identifySong(queries, targetDuration), 1500)) || [];
  for (const id of identities) {
    const idq = buildCardQueries(id);
    // 일본 스토어는 영미 가수 이름도 가타카나로 준다("Clipse" → クリプス) — 곡명에 가나가 있을 때만 일본 곡으로 본다
    // (예전엔 가수 이름만으로 일본 곡이 되어, 가나가 없는 영어 가사를 모두 버렸다)
    idq.expectJapanese = hasKana(id.title);
    const merged = mergeQueries(queries, idq, false);
    // 원어 곡명 조합을 둘째 자리로 — 출처마다 앞쪽 몇 조합만 검색하므로 뒤에 붙이면 잘린다
    merged.pairs = [queries.pairs[0], ...idq.pairs.slice(0, 2), ...merged.pairs.slice(1)].filter((p, i, arr) => p && arr.findIndex((x) => x && x.title === p.title && x.artist === p.artist) === i);
    queries = merged;
  }

  const kanaRe = /[\u3040-\u30ff]/;
  // 일본 곡에 가나 없는 가사(한글 발음 표기·로마자)는 그 곡의 "가사 원문"이 아니다
  const langOk = (c) => !queries.expectJapanese || c.source === 'alsong' || kanaRe.test((c.lines || []).map((l) => l.text).join(''));
  const strictAccept = (hit) => { const m = lyricMatchScore({ title: hit.title, artist: hit.artist }, queries, 0); return m.accepted && m.artist > 0; };
  const asCandidate = (c) => ({ ...lyricCandidate(c.source, c), plain: !!c.plain });

  // 설명란 가사 — 같은 영상이라 가장 믿을 만한 텍스트 가사
  const descPromise = Promise.resolve(opts.description)
    .then((d) => (d ? extractDescriptionLyrics(d, { lang: queries.expectJapanese ? 'ja' : '' }) : null))
    .then((d) => (d && d.lines.length >= 8 ? { ...lyricCandidate('desc', { id: opts.videoId || '', title: (card && card.title) || queries.titles[0] || title, artist: (card && card.artist) || queries.artists[0] || artist, lines: d.lines }), plain: true, marked: !!d.marked } : null))
    .catch(() => null);
  // 텍스트 가사 출처(utaten·Genius)는 느려서(2~5초) 백그라운드 — 싱크 가사를 못 찾았을 때만 기다린다
  // 느린 텍스트 가사 출처(utaten·Genius·웹 검색)는 필요할 때만 — 싱크 가사가 없거나, 소리 검증이 지금 가사를 거부했을 때.
  // 곡마다 미리 돌리면 곡을 빨리 넘길 때 검색 사이트가 요청을 막는다(실측: 야후 429, NetEase 빈 응답).
  const webPairs = [...identities, ...(queries.pairs || []).slice(0, 1)];
  let extrasPromise = null;
  const extras = () => extrasPromise || (extrasPromise = Promise.all([
    queries.expectJapanese || !/[\uac00-\ud7a3]/.test(`${title} ${artist}`) ? fetchUtatenCandidates(queries, strictAccept).catch(() => []) : [],
    fetchGeniusCandidates(queries, strictAccept).catch(() => []),
    // 2단계 — 웹 검색(야후 재팬)으로 가사 사이트 페이지를 찾아 본문을 받는다
    fetchWebLyricsCandidates(webPairs, strictAccept).catch(() => []),
  ]).then((lists) => {
    const all = lists.flat().map(asCandidate).filter(langOk);
    return all.filter((c, i) => all.findIndex((o) => lyricOverlap(o.lines, c.lines) >= 0.8) === i); // 같은 본문은 한 번만
  }).catch(() => []));

  // 보조 출처는 처음부터 병렬로 — 단 알송에서 ①이 먼저 나오면 결과를 쓰지 않는다
  const refsPromise = Promise.all([
    // 한 출처의 오류가 나머지 결과까지 버리게 하지 않는다
    fetchLrclibCandidates(queries, targetDuration).catch(() => []),
    fetchNeteaseCandidates(queries, targetDuration).catch(() => []),
    fetchBugsCandidates(queries, strictAccept).then((list) => list.map(asCandidate)).catch(() => []),
    fetchKugouCandidates(queries, targetDuration).catch(() => []),
  ]).then(([lrclib, netease, bugs, kugou]) => rankLyricCandidates([...lrclib, ...netease, ...bugs, ...kugou].filter(langOk), queries, targetDuration)
    .filter((c) => c.match.accepted));

  const alsong = (await resolveAlsongCandidates(queries, targetDuration)).filter((c) => c.match.accepted);
  const strongKorean = alsong.find((c) => c.hasKorean && c.match.artist > 0);
  const desc = await withTimeout(descPromise, 1500);
  // 설명란에 "歌詞/가사/Lyrics"로 표시된 가사와 본문이 거의 안 겹치는 싱크 가사 = 다른 곡일 가능성이 높다.
  // 표시 없는 덩어리는 곡 소개 글일 수도 있어 이 판단에 쓰지 않는다(맞는 싱크 가사를 밀어낼 수 있다)
  // 언어가 다르면(설명란에 한국어 번역만 있는 경우 — 실측: FOMO) 비교하지 않는다 — 번역과 원어 가사는 당연히 안 겹친다
  const descLang = desc ? scriptOf(desc.lines.map((l) => l.text).join(' ')) : '';
  const conflictsWithDesc = (c) => !!desc && desc.marked && desc.lines.length >= 12 && (c.lines || []).length >= 8
    && scriptOf((c.lines || []).map((l) => String(l.text).split('\n')[0]).join(' ')) === descLang && lyricOverlap(c.lines, desc.lines) < 0.1;
  const finish = (best, others) => {
    const pool = [...others, ...(desc && best !== desc ? [desc] : [])].filter((c) => c && c !== best);
    // 같은 본문(겹침 70% 이상)의 다른 등록본은 한 번만 — 소리 검증에는 본문이 다른 후보가 쓸모 있다
    const alternatives = [];
    for (const c of pool) {
      if (alternatives.length >= 4) break;
      if (best && lyricOverlap(c.lines, best.lines) >= 0.7 && !!c.plain === !!best.plain) continue;
      if (alternatives.some((a) => lyricOverlap(c.lines, a.lines) >= 0.7)) continue;
      alternatives.push(c);
    }
    return { best: leadFix(best), alternatives: alternatives.map(leadFix), extras };
  };

  // 사용자가 "싱크 가사 무시하고 텍스트 가사 찾기"를 누름 — 싱크 가사가 엉터리이거나 다른 곡일 때. 텍스트 출처(설명란·utaten·
  // Genius·웹 검색·LRCLIB 본문)만 보고, 하나도 없으면 싱크 가사의 본문만 쓴다(시각은 버림 — 자동 싱크가 소리로 다시 맞춘다)
  if (opts.textOnly) {
    const refsAll = await refsPromise.catch(() => []);
    const plainOut = (c) => ({ ...markLyricLanguage(c), plain: true, fallbackNotice: '싱크 없는 가사' });
    const asText = (c) => ({ ...c, plain: true, hasKorean: undefined, lines: (c.lines || []).map((l) => ({ time: 0, text: String(l.text).split('\n')[0] })) });
    let pool = [...(await withTimeout(extras(), 12000) || []), ...refsAll.filter((c) => c.plain)];
    if (desc && (desc.marked || !pool.length || pool.some((o) => lyricOverlap(desc.lines, o.lines) >= 0.3))) pool.unshift(desc);
    if (!pool.length) pool = [...refsAll.filter((c) => !c.plain), ...alsong].map(asText);
    const agreed = pool.find((c) => pool.some((o) => o !== c && o.source !== c.source && lyricOverlap(c.lines, o.lines) >= 0.5));
    const pick = agreed || pool[0];
    return pick ? finish(plainOut(pick), pool.filter((c) => c !== pick)) : finish(null, []);
  }

  if (strongKorean && !conflictsWithDesc(strongKorean)) {
    refsPromise.catch(() => {});
    return finish(preferKoreanLabel(strongKorean, alsong, queries), alsong.filter((c) => c !== strongKorean));
  }

  const refs = await refsPromise.catch(() => []);
  const syncedRefs = refs.filter((c) => !c.plain && !conflictsWithDesc(c));
  const strongRef = syncedRefs.find((c) => c.match.artist > 0) || null;
  const others = [...syncedRefs, ...alsong.filter((c) => !conflictsWithDesc(c)), ...refs.filter((c) => c.plain)];

  const weakKorean = alsong.filter((c) => c.hasKorean && !conflictsWithDesc(c));
  if (weakKorean.length) {
    // 확실한 참조가 없으면 예전처럼 받는다(재생시간·문자 체계 검사는 이미 통과). 참조가 있으면 본문이 겹쳐야 한다.
    if (!strongRef) return finish(preferKoreanLabel(weakKorean[0], alsong, queries), others);
    const verified = weakKorean.find((c) => lyricOverlap(c.lines, strongRef.lines) >= 0.3);
    // 본문은 같은 곡인데 가수 칸이 다른 등록본(예: "Lemon / 하츠네 미쿠" = 커버 등록본) — 가사는 쓰고 표기는 참조 곡으로
    if (verified) return finish({ ...preferKoreanLabel(verified, alsong, queries), artist: strongRef.artist || verified.artist }, others);
  }
  if (strongRef) return finish(markLyricLanguage(strongRef, true), others);
  const alsongOriginal = alsong.find((c) => c.match.artist > 0 && !conflictsWithDesc(c));
  if (alsongOriginal) return finish(markLyricLanguage(alsongOriginal, true), others);
  if (syncedRefs.length) return finish(markLyricLanguage(syncedRefs[0], true), others);
  // 이름만 비슷한 다른 곡을 보여주느니 "찾지 못함"이 낫다 — 남은 알송 후보는 동명이곡 검사까지 통과한 것
  const alsongRest = alsong.filter((c) => !conflictsWithDesc(c));
  if (alsongRest.length) return finish(markLyricLanguage(alsongRest[0], true), others);

  // ⑥ 텍스트 가사: 설명란 → 두 출처가 일치하는 본문 → 나머지(곡명·가수 모두 일치한 것만)
  const texts = [...(await withTimeout(extras(), 9000) || []), ...refs.filter((c) => c.plain)];
  const plainOut = (c) => ({ ...markLyricLanguage(c), plain: true, fallbackNotice: '싱크 없는 가사' });
  // 설명란 덩어리는 표시가 있거나, 다른 출처 본문과 겹치거나, 다른 후보가 아예 없을 때만 믿는다
  const songLang = texts.length ? scriptOf(texts[0].lines.map((l) => l.text).join(' ')) : '';
  const descOk = desc && (!songLang || songLang === descLang) && (desc.marked || !texts.length || texts.some((o) => lyricOverlap(desc.lines, o.lines) >= 0.3));
  if (descOk) return finish(plainOut(desc), texts);
  const agreed = texts.find((c) => texts.some((o) => o !== c && o.source !== c.source && lyricOverlap(c.lines, o.lines) >= 0.5));
  const firstText = agreed || texts[0];
  if (firstText) return finish(plainOut(firstText), texts.filter((c) => c !== firstText));
  return finish(null, []);
}

// 음원 자동 생성 영상(…- Topic)의 저작권 설명: "Provided to YouTube by 유통사\n\n곡명 · 가수 · 가수2\n\n앨범…" —
// 음악 카드가 없을 때 이 줄을 카드처럼 쓴다(곡명·가수가 정확히 적혀 있다)
function cardFromDescription(desc) {
  const lines = String(desc || '').split(/\r?\n/).map((l) => l.trim());
  const at = lines.findIndex((l) => /^Provided to YouTube by /i.test(l));
  if (at < 0) return null;
  const line = lines.slice(at + 1).find((l) => l);
  if (!line || !line.includes(' · ')) return null;
  const [title, ...artists] = line.split(' · ').map((x) => x.trim()).filter(Boolean);
  return title && artists.length ? { title, artist: artists.join(', ') } : null;
}

// 예전 호출 방식(가사 하나) — 측정 하네스 등
async function findLyricsForTrack(title, artist, targetDuration, opts = {}) {
  const { best } = await findLyricsCandidates(title, artist, targetDuration, opts);
  return best;
}

// 사용자 직접 검색(가사 검색 창) — 고르는 건 사용자라 기준을 느슨하게(제목이 비슷하면) 넓게 보여 준다.
// 텍스트 가사(Bugs 본문·utaten·Genius)도 함께 — 고르면 자동 싱크가 소리에 맞춘다.
async function searchAllLyrics(title, artist) {
  const queries = buildLyricQueries(title, artist);
  const loose = (hit) => bestCandidateTitleScore({ title: hit.title }, queries.titles) >= 0.5;
  const asCandidate = (c) => ({ ...lyricCandidate(c.source, c), plain: !!c.plain });
  const [alsong, lrclib, netease, kugou, bugs, utaten, genius] = await Promise.all([
    resolveAlsongCandidates(queries, 0),
    fetchLrclibCandidates(queries, 0),
    fetchNeteaseCandidates(queries, 0),
    fetchKugouCandidates(queries, 0).catch(() => []),
    fetchBugsCandidates(queries, loose).catch(() => []),
    fetchUtatenCandidates(queries, loose).catch(() => []),
    fetchGeniusCandidates(queries, loose).catch(() => []),
  ]);
  const others = rankLyricCandidates([...lrclib, ...netease, ...kugou, ...bugs.map(asCandidate), ...utaten.map(asCandidate), ...genius.map(asCandidate)], queries, 0);
  const hasKoreanAlsong = alsong.some((candidate) => candidate.hasKorean);
  return [
    ...alsong.map((candidate) => markLyricLanguage(candidate, !hasKoreanAlsong)),
    ...others.map((candidate) => ({ ...markLyricLanguage(candidate, !hasKoreanAlsong), ...(candidate.plain ? { plain: true, fallbackNotice: '싱크 없는 가사' } : {}) })),
  ].slice(0, 24).map(leadFix);
}

// 검색 전후로 읽어 그 사이 요청이 끝내 실패했는지 판단한다 (실패 + 못 찾음 = 캐시하지 말고 나중에 다시)
// ── 저장해 둔 연결 정보로 바로 받기 ──
// 가사 저장소(lyrics-store.js)는 가사 본문을 두지 않고 '어디의 몇 번 가사인지'(ref: 출처·id)와 줄 시각만 둔다.
// 다음 재생 때는 검색 없이 그 출처에서 그 가사만 받아(알송 수십 ms) 저장한 시각을 입힌다. 받은 본문이 저장 때와 같은지는
// 줄 글자의 지문(sig)으로 확인한다 — 그래서 저장 당시 가공(텍스트 가사로 바꾸며 첫 줄만 남김 등)이 있었을 수 있는 변형을 함께 돌려준다.
// 반환: 줄 글자 배열의 후보들 [[text, …], …] (못 받으면 빈 배열). opts.description: 영상 설명(설명란 가사·타임라인용) Promise
async function fetchLyricsByRef(ref, opts = {}) {
  if (!ref || !ref.source) return [];
  const id = String(ref.id || '');
  let lines = [];
  try {
    switch (ref.source) {
      case 'alsong': {
        const xml = await alsongRequest('GetLyricByID2', { encData: ALSong_ENC_DATA, lyricID: Number(id) });
        lines = parseLrc(xmlText(xml, 'lyric'));
        break;
      }
      case 'lrclib': {
        const item = await fetchJson(`https://lrclib.net/api/get/${encodeURIComponent(id)}`);
        if (item) lines = item.syncedLyrics ? parseLrc(item.syncedLyrics) : [];
        if (item && !lines.length && item.plainLyrics) lines = parsePlainLyrics(item.plainLyrics);
        break;
      }
      case 'netease': lines = ((await neteaseLyricLines(id)) || {}).lines || []; break;
      case 'kugou': lines = ((await kugouLyricLines(id, Number(ref.duration) || 0, ref.title)) || {}).lines || []; break;
      case 'bugs': lines = ((await bugsLyrics(id)) || {}).lines || []; break;
      case 'utaten': lines = ((await utatenLyricsByRef(id)) || {}).lines || []; break;
      case 'genius': lines = ((await geniusLyricsById(id)) || {}).lines || []; break;
      case 'uta5': lines = ((await uta5Lyrics(id)) || {}).lines || []; break;
      case 'desc': {
        const desc = String((await opts.description) || '');
        const variants = [];
        const timeline = extractDescriptionTimeline(desc);
        if (timeline) variants.push(timeline.lines.map((l) => String(l.text)));
        for (const lang of ['', 'ja', 'ko', 'en']) {
          const d = extractDescriptionLyrics(desc, { lang });
          if (d) variants.push(d.lines.map((l) => String(l.text)));
        }
        return variants;
      }
      default: return [];
    }
  } catch {
    return [];
  }
  if (!lines.length) return [];
  const texts = lines.map((l) => String(l.text));
  return [texts, texts.map((t) => t.split('\n')[0])]; // 그대로 / 첫 줄만(싱크 가사를 텍스트 가사로 쓴 경우)
}

function lyricFailureCount() {
  return lyricRequestFailures + sourceFailureCount();
}

// 검색 방식의 판 — 찾는 능력이 달라지면 올린다. 저장된 '못 찾음'은 이 판의 것만 믿는다(persist.js)
const LYRIC_SEARCH_VERSION = 2;

module.exports = {
  LYRIC_SEARCH_VERSION,
  fetchKugouCandidates,
  fetchLyricsByRef,
  parsePlainLyrics,
  lyricFailureCount,
  hasHangul,
  parseLrc,
  buildLyricQueries,
  lyricMatchScore,
  rankLyricCandidates,
  resolveLyricCandidate,
  findLyricsForTrack,
  findLyricsCandidates,
  searchAllLyrics,
};
