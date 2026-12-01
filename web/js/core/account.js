// ── 구글 계정 연동: 게스트 모드(기본) ↔ 로그인 시 계정 재생목록 섹션 표시 ──
// 계정 재생목록은 유튜브 계정이 원본이므로 playlists.json에 저장하지 않고
// 실행/로그인 때마다 새로 불러온다. 로컬(게스트) 목록은 로그인과 무관하게 유지.
import { emit } from './events.js';
import { showToast } from '../ui/toast.js';

// 주의: 'account'는 preload의 contextBridge 전역(window.account)과 이름이 같다 — 상태 변수는 accountState로 둔다.
// (예전 일반 스크립트에서는 같은 이름의 최상위 let이 SyntaxError로 스크립트 전체를 죽였다. 모듈에서는 가리기만 하지만 헷갈리지 않게 유지)
export let accountState = { loggedIn: false, name: '', photo: '' };
export let accountPlaylists = [];
export let accountLoading = false;

function normalizeAccountPlaylists(list) {
  return (list || []).map((p) => ({
    type: 'playlist',
    account: true,
    name: p.name || p.listId,
    listId: p.listId,
    url: `https://www.youtube.com/playlist?list=${p.listId}`,
    thumb: p.thumb || undefined,
    count: p.count != null ? p.count : undefined,
  }));
}

// 목록에 없는 썸네일/곡 수만 개별 조회로 보충 (WL 등 비공개 목록도 로그인 상태라 조회된다)
async function fetchAccountMeta() {
  const missing = accountPlaylists.filter((p) => !p.thumb);
  if (missing.length === 0) return;
  let changed = false;
  await Promise.all(missing.map(async (p) => {
    try {
      const meta = await window.playlist.meta(p.listId);
      if (meta && meta.firstVideoId) {
        p.thumb = meta.firstVideoId;
        if (meta.count != null) p.count = meta.count;
        changed = true;
      }
    } catch {}
  }));
  if (changed) emit('library');
}

export async function refreshAccountPlaylists() {
  accountLoading = true;
  emit('library');
  try {
    accountPlaylists = normalizeAccountPlaylists(await window.account.playlists());
  } catch {
    accountPlaylists = [];
  }
  accountLoading = false;
  emit('library');
  fetchAccountMeta();
}

export async function initAccount() {
  try {
    accountState = await window.account.status();
  } catch {
    accountState = { loggedIn: false };
  }
  emit('account');
  emit('library');
  if (accountState.loggedIn) refreshAccountPlaylists();
}

export async function doLogout() {
  try {
    await window.account.logout();
  } catch {}
  accountState = { loggedIn: false, name: '', photo: '' };
  accountPlaylists = [];
  emit('account');
  emit('library');
  showToast('로그아웃했습니다 — 게스트 모드');
}
