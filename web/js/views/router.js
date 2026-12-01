// ── 화면 전환(라우터): 가운데 영역의 페이지(홈·보관함·재생목록·검색·채널·설정·지금 재생)를 바꾸고 뒤로/앞으로 기록을 관리한다 ──
// 페이지는 index.html에 미리 있는 <section class="page" data-page="…">이고, 각 화면 모듈이 registerPage로
// 'show(params)'를 등록한다. 영상 레이어(#player-wrap)는 페이지가 아니라 '지금 재생'일 때만 보이는 고정 레이어다
// (DOM에서 옮기면 iframe이 다시 로드되므로) — 보이는지는 body.route-nowplaying으로 CSS와 core/layout.js가 판단한다.
import { applyLayout } from '../core/layout.js';

const pages = new Map(); // name → { el, show(params) }
const history = []; // [{ name, params }]
let index = -1;
const backBtn = document.getElementById('nav-back');
const forwardBtn = document.getElementById('nav-forward');

export function registerPage(name, show) {
  const el = document.querySelector(`.page[data-page="${name}"]`);
  pages.set(name, { el, show: show || (() => {}) });
}

export function currentRoute() {
  return history[index] || { name: 'home', params: {} };
}

function sameRoute(a, b) {
  return a && b && a.name === b.name && JSON.stringify(a.params || {}) === JSON.stringify(b.params || {});
}

function render(route) {
  for (const [name, page] of pages) if (page.el) page.el.hidden = name !== route.name;
  for (const cls of [...document.body.classList]) if (cls.startsWith('route-')) document.body.classList.remove(cls);
  document.body.classList.add(`route-${route.name}`);
  for (const btn of document.querySelectorAll('.nav-item[data-route]')) {
    btn.classList.toggle('active', btn.dataset.route === route.name || (btn.dataset.route === 'library' && route.name === 'playlist' && route.params.local));
  }
  document.getElementById('settings-btn').classList.toggle('active', route.name === 'settings');
  backBtn.disabled = index <= 0;
  forwardBtn.disabled = index >= history.length - 1;
  applyLayout(); // 영상 레이어 표시 여부·임베드 화질 상한
  const page = pages.get(route.name);
  if (page) {
    if (page.el) page.el.scrollTop = route.scrollTop || 0;
    page.show(route.params || {});
  }
}

// replace: 기록을 쌓지 않고 지금 자리를 바꾼다(검색어 입력 중 결과 갱신 등)
export function navigate(name, params = {}, opts = {}) {
  const route = { name, params };
  const cur = history[index];
  if (cur && pages.get(cur.name) && pages.get(cur.name).el) cur.scrollTop = pages.get(cur.name).el.scrollTop;
  if (sameRoute(cur, route)) { // 같은 화면을 다시 열면 기록을 늘리지 않고 다시 그린다
    render(cur);
    return;
  }
  if (opts.replace && index >= 0) {
    history[index] = route;
  } else {
    history.splice(index + 1);
    history.push(route);
    if (history.length > 50) history.shift();
    index = history.length - 1;
  }
  render(route);
}

export function back() {
  if (index <= 0) return;
  const cur = history[index];
  if (pages.get(cur.name) && pages.get(cur.name).el) cur.scrollTop = pages.get(cur.name).el.scrollTop;
  index--;
  render(history[index]);
}

export function forward() {
  if (index >= history.length - 1) return;
  index++;
  render(history[index]);
}

// 지금 재생(영상)을 켜고 끈다 — 끄면 그 전 화면으로
export function toggleNowPlaying() {
  if (currentRoute().name === 'nowplaying') {
    if (index > 0) back();
    else navigate('home');
  } else {
    navigate('nowplaying');
  }
}

export function initRouter() {
  backBtn.addEventListener('click', back);
  forwardBtn.addEventListener('click', forward);
  for (const btn of document.querySelectorAll('.nav-item[data-route]')) {
    btn.addEventListener('click', () => {
      const name = btn.dataset.route;
      if (name === 'search') {
        const input = document.getElementById('search-input');
        input.focus();
        input.select();
        if (currentRoute().name !== 'search') navigate('search', { q: input.value.trim() });
        return;
      }
      navigate(name);
    });
  }
  // 마우스 뒤로/앞으로 버튼, Alt+←/→
  window.addEventListener('mouseup', (e) => {
    if (e.button === 3) { e.preventDefault(); back(); }
    if (e.button === 4) { e.preventDefault(); forward(); }
  });
  document.addEventListener('keydown', (e) => {
    if (e.altKey && e.key === 'ArrowLeft') { e.preventDefault(); back(); }
    if (e.altKey && e.key === 'ArrowRight') { e.preventDefault(); forward(); }
  });
}
