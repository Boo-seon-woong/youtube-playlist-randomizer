// ── 디자인 테마: 프리셋 + 색상 사용자 지정 (Slack의 테마 설정 참고) ──
// 기본 3색(포인트/배경/패널)만 저장하고, 나머지 표면 색(hover·active·input·tile)은
// styles.css의 color-mix가 패널 색에서 파생한다. 저장은 settings.json (localStorage는
// 서버 포트가 매번 바뀌어 오리진이 달라지므로 유지되지 않는다).
import { emit } from './events.js';

export const THEME_PRESETS = [
  { name: '미드나이트', accent: '#ff5252', base: '#000000', panel: '#121212' },
  { name: '그린', accent: '#1db954', base: '#000000', panel: '#121212' },
  { name: '오션', accent: '#4da3ff', base: '#020c14', panel: '#0e1a24' },
  { name: '바이올렛', accent: '#b18cff', base: '#0a0512', panel: '#180f26' },
  { name: '로즈', accent: '#ff6b9d', base: '#12040a', panel: '#1f0d16' },
  { name: '앰버', accent: '#ffb02e', base: '#0c0800', panel: '#1a1408' },
];
export const DEFAULT_THEME = THEME_PRESETS[0];
export let theme = { ...DEFAULT_THEME };

// 포인트 색 위에 올라가는 글자색: 상대 명도가 낮으면(어두운 포인트 색) 흰색, 아니면 검정
function accentTextColor(hex) {
  const n = parseInt(hex.slice(1), 16);
  const lin = (v) => {
    v /= 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const lum = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  return lum < 0.2 ? '#fff' : '#000';
}

export function applyTheme(t) {
  theme = { accent: t.accent, base: t.base, panel: t.panel };
  const root = document.documentElement.style;
  root.setProperty('--accent', theme.accent);
  root.setProperty('--on-accent', accentTextColor(theme.accent));
  root.setProperty('--bg-base', theme.base);
  root.setProperty('--panel', theme.panel);
  emit('theme');
  try { window.lyrics.setTheme(theme); } catch {} // 가사 창·설정 팝업도 같은 색을 쓴다
}
