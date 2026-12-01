const test = require('node:test');
const assert = require('node:assert');
const { parseDelta } = require('../delta-extension/delta-parse.js');

// web/js/core/playlists.js playlistDeltaText가 실제로 내는 모양
const SAMPLE = [
  '# YouTube Music Player 재생목록 델타 v1',
  '# 재생목록: 내 j-pop',
  '# 원본: https://www.youtube.com/playlist?list=PL-gF1AzHbnB1gt88pgVUdLiiuyyXuiXCe',
  '# + = 끝에 추가(이미 있으면 건너뜀, 적힌 순서대로) / - = 이 영상을 모두 제거(같은 영상이 여러 번 있으면 전부)',
  'list PL-gF1AzHbnB1gt88pgVUdLiiuyyXuiXCe',
  '+ dQw4w9WgXcQ  # Never Gonna Give You Up — Rick Astley',
  '+ a_b-c123456',
  '- kJQP7kiw5Fk  # Despacito #1 — Luis Fonsi',
  '',
].join('\n');

test('앱이 내는 델타를 그대로 읽는다', () => {
  const d = parseDelta(SAMPLE);
  assert.strictEqual(d.listId, 'PL-gF1AzHbnB1gt88pgVUdLiiuyyXuiXCe');
  assert.strictEqual(d.name, '내 j-pop');
  assert.deepStrictEqual(d.errors, []);
  assert.deepStrictEqual(d.ops, [
    { op: 'add', id: 'dQw4w9WgXcQ', label: 'Never Gonna Give You Up — Rick Astley', line: 6 },
    { op: 'add', id: 'a_b-c123456', label: '', line: 7 },
    { op: 'remove', id: 'kJQP7kiw5Fk', label: 'Despacito #1 — Luis Fonsi', line: 8 },
  ]);
});

test('CRLF·라벨 속 #·잘못된 줄은 오류로 모은다', () => {
  const d = parseDelta('list PLaaa\r\n+ dQw4w9WgXcQ\r\n+ short\r\nlist PLbbb\r\n* dQw4w9WgXcQ\r\n- kJQP7kiw5Fk # a # b\r\n');
  assert.strictEqual(d.listId, 'PLaaa');
  assert.deepStrictEqual(d.ops.map((o) => [o.op, o.id, o.label]), [
    ['add', 'dQw4w9WgXcQ', ''],
    ['remove', 'kJQP7kiw5Fk', 'a # b'],
  ]);
  assert.deepStrictEqual(d.errors.map((e) => e.line), [3, 4, 5]);
});

test('빈 입력', () => {
  assert.deepStrictEqual(parseDelta(''), { listId: null, name: null, ops: [], errors: [] });
});
