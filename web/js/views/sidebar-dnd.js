// ── 사이드바 드래그 앤 드롭 (Windows 탐색기 스타일) ──
// 드롭 존 규칙: 행의 위/아래 가장자리(25%)에 걸치면 단순 위치 이동(before/after),
// 행 가운데(50%)에 완전히 겹치면 병합 — 폴더면 그 안으로, 재생목록이면 새 폴더로 묶기.
import { playlists, findLocation, removeItem, persistAndRender, folderContains } from '../core/playlists.js';
import { listEl, setEditingItem } from './sidebar.js';

let dragItem = null; // 드래그 중인 사이드바 항목 (재생목록 또는 폴더)

function canMergeInto(source, target) {
  if (!source || source === target) return false;
  if (source.type === 'folder' && folderContains(source, target)) return false; // 자기 하위로 이동 불가
  if (target.type === 'folder') return true; // 재생목록 추가 또는 폴더 중첩
  return source.type !== 'folder'; // 폴더를 재생목록 위에 겹치는 것은 불가
}

function canReorderAround(source, target) {
  if (!source || source === target) return false;
  return !(source.type === 'folder' && folderContains(source, target)); // 자기 하위 옆으로는 불가
}

function dropZoneFor(e, li, target) {
  const merge = canMergeInto(dragItem, target);
  const reorder = canReorderAround(dragItem, target);
  if (!merge && !reorder) return null;
  const rect = li.getBoundingClientRect();
  const ratio = (e.clientY - rect.top) / rect.height;
  if (!reorder) return 'into';
  if (!merge) return ratio < 0.5 ? 'before' : 'after';
  if (ratio < 0.25) return 'before';
  if (ratio > 0.75) return 'after';
  return 'into';
}

function performDrop(source, target, zone) {
  if (!source) return;
  if (target === null) {
    // 목록 빈 공간 → 루트(폴더 밖) 맨 아래로 이동
    removeItem(source);
    playlists.push(source);
    persistAndRender();
    return;
  }
  if (zone === 'before' || zone === 'after') {
    if (!canReorderAround(source, target)) return;
    removeItem(source);
    const loc = findLocation(target); // source 제거 후 다시 찾아야 같은 배열에서도 인덱스가 맞는다
    loc.arr.splice(loc.index + (zone === 'after' ? 1 : 0), 0, source);
  } else if (zone === 'into' && canMergeInto(source, target)) {
    removeItem(source);
    if (target.type === 'folder') {
      target.items.push(source); // 재생목록 추가 또는 폴더 중첩(폴더 안 폴더)
      target.open = true;
    } else {
      // 재생목록 위에 완전히 겹침 → 그 자리에 새 폴더로 묶고 바로 이름 입력
      const loc = findLocation(target);
      const folder = { type: 'folder', name: '새 폴더', open: true, items: [target, source] };
      loc.arr.splice(loc.index, 1, folder);
      setEditingItem(folder);
    }
  } else {
    return;
  }
  persistAndRender();
}

export function makeDraggable(li, item) {
  li.draggable = true;
  li.addEventListener('dragstart', (e) => {
    dragItem = item;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', item.name);
    li.classList.add('dragging');
  });
  li.addEventListener('dragend', () => {
    dragItem = null;
    li.classList.remove('dragging');
    listEl.classList.remove('drag-over-root');
  });
}

// intoOnly: 빈 폴더 힌트 행처럼 "안으로 넣기"만 의미 있는 대상 (가장자리 존 없음)
export function makeDropTarget(li, target, intoOnly) {
  let zone = null;
  const mark = (z) => {
    li.classList.toggle('drag-over', z === 'into');
    li.classList.toggle('drag-over-before', z === 'before');
    li.classList.toggle('drag-over-after', z === 'after');
  };
  li.addEventListener('dragover', (e) => {
    zone = intoOnly ? (canMergeInto(dragItem, target) ? 'into' : null) : dropZoneFor(e, li, target);
    if (!zone) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    mark(zone);
  });
  li.addEventListener('dragleave', () => mark(null));
  li.addEventListener('drop', (e) => {
    e.preventDefault();
    e.stopPropagation();
    mark(null);
    performDrop(dragItem, target, zone);
  });
}

// 보관함 화면의 '보관함' 경로 버튼: 최상위(폴더 밖) 맨 아래로 옮긴다
export function makeRootDropTarget(el) {
  el.addEventListener('dragover', (e) => {
    if (!dragItem) return;
    e.preventDefault();
    el.classList.add('drag-over');
  });
  el.addEventListener('dragleave', () => el.classList.remove('drag-over'));
  el.addEventListener('drop', (e) => {
    if (!dragItem) return;
    e.preventDefault();
    el.classList.remove('drag-over');
    performDrop(dragItem, null);
  });
}

export function initSidebarDnd() {
  // 목록의 빈 공간에 놓으면 루트(폴더 밖) 맨 아래로 이동
  listEl.addEventListener('dragover', (e) => {
    if (e.target !== listEl || !dragItem) return;
    e.preventDefault();
    listEl.classList.add('drag-over-root');
  });
  listEl.addEventListener('dragleave', (e) => {
    if (e.target === listEl) listEl.classList.remove('drag-over-root');
  });
  listEl.addEventListener('drop', (e) => {
    if (e.target !== listEl || !dragItem) return;
    e.preventDefault();
    listEl.classList.remove('drag-over-root');
    performDrop(dragItem, null);
  });
}
