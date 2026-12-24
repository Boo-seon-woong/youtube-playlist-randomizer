// 영상 제목 → 가사 검색어 해석 (네트워크 없음). 실제로 못 찾거나 다른 곡을 찾던 제목들
const test = require('node:test');
const assert = require('node:assert');
const { buildLyricQueries, lyricMatchScore } = require('../src/lib/lyrics-search');
const { extractDescriptionLyrics } = require('../src/lib/lyrics-sources');

const CASES = [
  ['ぬゆり - 悪意が垂る/重音テトSV：Wicked Light', 'Lanndo / ぬゆり Official', '悪意が垂る', 'ぬゆり'],
  ['キリフィッシュガール - 歌愛ユキ', 'LonePi', 'キリフィッシュガール', 'LonePi'],
  ['픽서/flower - 누유리', 'Lanndo / ぬゆり Official', '픽서', '누유리'],
  ['チープなプロパティ／重音テト（Cheap Properties / Kasane Teto）', 'フロクロ', 'チープなプロパティ', 'フロクロ'],
  ['ただ浮かぶ脳裏のモーション　重音テト', 'バーバパパ', 'ただ浮かぶ脳裏のモーション', 'バーバパパ'],
  ['DECO*27 - モザイクロール feat. GUMI', 'U/M/A/A Inc.', 'モザイクロール', 'DECO*27'],
  ['YOASOBI「勇者」 Official Music Video／TVアニメ『葬送のフリーレン』オープニングテーマ', 'YOASOBI', '勇者', 'YOASOBI'],
  ['TVアニメ『ウィッチウォッチ』オープニング映像｜YOASOBI「Watch me!」', 'ウィッチウォッチ【TVアニメ公式】', 'Watch me!', 'YOASOBI'],
  ['EGOIST『Gold』Music Video（TVアニメ「ビルディバイド -#FFFFFF-」オープニングテーマ）', 'EGOIST Official YouTube Channel', 'Gold', 'EGOIST'],
  ['『つみみじかん』新作steamゲーム主題歌『推推推推』作詞作曲：きくお', 'つみみじかん', '推推推推', ''],
  ['米津玄師 - メトロノーム , Kenshi Yonezu - Metronome', 'Kenshi Yonezu  米津玄師', 'メトロノーム', '米津玄師'],
  ['Crazy (feat. Yina) by chomin', 'DJMAX ARCHIVE', 'Crazy', 'chomin'],
  ['BTS (방탄소년단) \'Dynamite\' Official MV', 'HYBE LABELS', 'Dynamite', 'BTS'],
  ['IU(아이유) - Blueming(블루밍)', '1theK (원더케이)', '블루밍', '아이유'],
];
for (const [title, channel, song, artist] of CASES) {
  test(`검색어: ${title}`, () => {
    const q = buildLyricQueries(title, channel);
    assert.strictEqual(q.primaryTitles[0], song);
    if (artist) assert.ok(q.pairs.slice(0, 2).some((p) => p.title === song && p.artist === artist), JSON.stringify(q.pairs));
  });
}

test('탁점이 떨어진 글자(NFD)·다른 표기의 여러 가수도 같은 곡', () => {
  const q = buildLyricQueries('フランケン・ディザイン / すりぃ feat.鏡音レン', 'すりぃ');
  assert.ok(lyricMatchScore({ source: 'netease', title: 'フランケン・ディザイン'.normalize('NFD'), artist: 'すりぃ, DREAMERS', duration: 161000 }, q, 162000).accepted);
  const k = buildLyricQueries('me and my b (feat. Andy Plager)', 'Kwon Ki Baek - Topic');
  assert.ok(lyricMatchScore({ source: 'netease', title: 'me and my b', artist: '권기백, ANDY PLAGER', duration: 300000 }, k, 208000).artist > 0);
});

test('제목만 같은 다른 가수 곡은 음원 길이가 맞아야 받는다', () => {
  const q = buildLyricQueries('Perfection', '柊マグネタイト');
  assert.ok(!lyricMatchScore({ source: 'netease', title: 'Perfection', artist: 'Run-D.M.C.', duration: 172000 }, q, 157000).accepted);
});

test('설명란의 수록곡 목록·공연 일정은 가사가 아니다', () => {
  const tracks = Array.from({ length: 15 }, (_, i) => `${i + 1}. 곡 이름 ${i}`).join('\n');
  const tour = Array.from({ length: 15 }, (_, i) => `1/${i + 1}(金) 宮城 スーパーアリーナ`).join('\n');
  assert.strictEqual(extractDescriptionLyrics(tracks), null);
  assert.strictEqual(extractDescriptionLyrics(tour), null);
  const song = Array.from({ length: 16 }, (_, i) => `うらめしや あんたから${'あいうえおかきくけこさしすせそた'[i]}`);
  const got = extractDescriptionLyrics([...song, 'アルバム「金字塔」2020年1月22日発売', '・初回限定盤A'].join('\n'));
  assert.strictEqual(got.lines.length, 16);
});
