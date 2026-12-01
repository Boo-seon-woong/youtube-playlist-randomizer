// 화면 공용 작은 도우미 (상태 없음)

export function iconButton(svg, title, onClick) {
  const btn = document.createElement('button');
  btn.className = 'pl-icon';
  btn.title = title;
  btn.innerHTML = svg;
  btn.onclick = (e) => {
    e.stopPropagation();
    onClick();
  };
  return btn;
}

// 같은 글자는 다시 쓰지 않는다 — 같은 값이라도 다시 쓰면 레이아웃·다시 그리기가 일어난다(주기적으로 도는 표시용)
export function setText(el, text) { if (el.textContent !== text) el.textContent = text; }

export function formatClock(ms) {
  const total = Math.max(0, Math.floor(Number(ms) / 1000) || 0);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}
