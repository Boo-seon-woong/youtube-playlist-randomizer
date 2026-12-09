const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { LyricsStore, compactEntry, lineSig, localListIds, addedLists } = require('../src/lib/lyrics-store');

const lines = [{ time: 1000, text: '첫 줄\nfirst' }, { time: 5200, text: '둘째 줄' }];
const v1 = { videoId: 'abcdefghijk', savedAt: '2026-10-01T00:00:00Z', doneWindows: [1], complete: true, data: { source: 'alsong', id: '123', title: 't', lines, sync: { kind: 'db-shifted' } }, augment: { x: 1 } };

function store() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lyrics-store-'));
  const s = new LyricsStore(dir);
  s.load(['L1', 'L2']);
  return s;
}

test('v1 → v2: 본문 없이 연결 정보·지문·시각만', () => {
  const e = compactEntry(v1);
  assert.equal(e.v, 2);
  assert.equal(e.data, undefined);
  assert.equal(e.augment, undefined);
  assert.deepEqual(e.ref, { source: 'alsong', id: '123', title: 't', sync: { kind: 'db-shifted' } });
  assert.equal(e.n, 2);
  assert.equal(e.sig, lineSig(['첫 줄\nfirst', '둘째 줄']));
  assert.deepEqual(e.times, [1000, 5200]);
  assert.equal(e.inline, undefined);
  assert.deepEqual(e.doneWindows, [1]);
});

test('다시 받을 수 없는 출처(직접 붙여넣기)는 본문을 둔다', () => {
  const e = compactEntry({ data: { source: 'user', id: 'u', lines } });
  assert.deepEqual(e.inline, ['첫 줄\nfirst', '둘째 줄']);
});

test('못 찾음은 그대로', () => {
  const e = compactEntry({ data: { unavailable: true, notFound: true, lines: [] } });
  assert.equal(e.data.notFound, true);
});

test('재생목록별 용량·지우기, 1GB 한도는 오래된 곡부터', () => {
  const s = store();
  s.beginScan('L1', ['aaaaaaaaaaa', 'bbbbbbbbbbb']);
  s.beginScan('L2', ['bbbbbbbbbbb', 'ccccccccccc']);
  for (const id of ['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc']) assert.ok(s.put(id, { data: v1.data, doneWindows: [] }));
  assert.equal(s.put('zzzzzzzzzzz', { data: v1.data }), false); // 로컬 재생목록 곡이 아니면 저장하지 않는다
  const u = s.listUsage('L1');
  assert.equal(u.songs, 2);
  assert.equal(u.shared, 1);
  assert.ok(u.bytes > 0 && u.totalBytes >= u.bytes);
  assert.deepEqual(s.clearList('L1').sort(), ['aaaaaaaaaaa', 'bbbbbbbbbbb']);
  assert.equal(s.listUsage('L2').songs, 1);

  const one = s.sizes.get('ccccccccccc').bytes;
  Object.defineProperty(s, 'limitBytes', { get: () => one * 2 + 10 }); // 두 곡까지만 들어가는 한도
  s.sizes.get('ccccccccccc').at = 1; // 가장 오래된 곡
  s.put('aaaaaaaaaaa', { data: v1.data });
  s.put('bbbbbbbbbbb', { data: v1.data });
  assert.equal(s.has('ccccccccccc'), false);
  assert.ok(s.has('aaaaaaaaaaa') && s.has('bbbbbbbbbbb'));
  assert.ok(s.total <= s.limitBytes);
});

test('내 편집 곡: 링크 합치기 전에 담은 곡(head)도 <listId>#added로 저장 대상', () => {
  const pls = [
    { type: 'playlist', listId: 'local-abc', edits: { added: [{ id: 'aaaaaaaaaaa' }], removed: [] } },
    { type: 'folder', items: [{ type: 'playlist', listId: 'PL1', edits: { head: [{ id: 'bbbbbbbbbbb' }], added: [{ id: 'ccccccccccc' }], removed: [] } }] },
  ];
  assert.ok(localListIds(pls).includes('local-abc#added'));
  assert.ok(localListIds(pls).includes('PL1#added'));
  assert.deepEqual(addedLists(pls)['PL1#added'], ['bbbbbbbbbbb', 'ccccccccccc']);
});
