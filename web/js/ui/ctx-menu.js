// ── 우클릭 컨텍스트 메뉴: 행 위치를 기준으로 동작해 원하는 위치에 새 폴더를 만들 수 있다 ──
// entries: [{ svg, label, action, depth?, cls?, keepOpen? } | '-'(구분선)]

export const ctxMenu = document.getElementById('ctx-menu');

function closeCtxMenu() {
  ctxMenu.hidden = true;
}

export function openCtxMenu(x, y, entries) {
  ctxMenu.innerHTML = '';
  for (const entry of entries) {
    if (entry === '-') {
      const sep = document.createElement('div');
      sep.className = 'ctx-sep';
      ctxMenu.appendChild(sep);
      continue;
    }
    const btn = document.createElement('button');
    btn.innerHTML = entry.svg;
    if (entry.depth) btn.style.paddingLeft = 12 + entry.depth * 16 + 'px';
    if (entry.cls) btn.className = entry.cls;
    const label = document.createElement('span');
    label.textContent = entry.label;
    btn.appendChild(label);
    btn.onclick = (ev) => {
      // 문서의 click → closeCtxMenu로 번지지 않게 — 항목이 새 메뉴를 여는 경우(대기열 '재생목록에 추가…') 그 메뉴가
      // 같은 클릭에 바로 닫혀, 고를 수 없으니 곡이 재생목록에 더해지지 않았다(사용자 신고: 내 편집이 하나도 적용 안 됨)
      ev.stopPropagation();
      if (!entry.keepOpen) closeCtxMenu(); // 폴더 펼치기처럼 메뉴를 다시 그리는 항목은 닫지 않는다
      entry.action();
    };
    ctxMenu.appendChild(btn);
  }
  // 화면 밖으로 나가지 않도록 일단 그린 뒤 크기를 재서 배치
  ctxMenu.style.left = '-9999px';
  ctxMenu.style.top = '0px';
  ctxMenu.hidden = false;
  const rect = ctxMenu.getBoundingClientRect();
  ctxMenu.style.left = Math.min(x, window.innerWidth - rect.width - 8) + 'px';
  ctxMenu.style.top = Math.min(y, window.innerHeight - rect.height - 8) + 'px';
}

export function initCtxMenu() {
  document.addEventListener('click', closeCtxMenu);
  window.addEventListener('blur', closeCtxMenu);
  document.addEventListener('contextmenu', closeCtxMenu); // 행 핸들러는 stopPropagation으로 자신을 제외
}
