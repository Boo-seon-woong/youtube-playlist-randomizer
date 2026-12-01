// ── 상단 바의 계정 표시: 게스트 배지 / 로그인 버튼 / 계정 버튼(메뉴) ──
import { on } from '../core/events.js';
import { accountState, initAccount, refreshAccountPlaylists, doLogout } from '../core/account.js';
import { REFRESH_SVG, LOGOUT_SVG } from '../ui/icons.js';
import { openCtxMenu } from '../ui/ctx-menu.js';
import { showToast } from '../ui/toast.js';

const loginBtn = document.getElementById('login-btn');
const accountBtn = document.getElementById('account-btn');
const accountAvatar = document.getElementById('account-avatar');
const accountNameEl = document.getElementById('account-name');
const guestBadge = document.getElementById('guest-badge');

function updateTopbarAccount() {
  loginBtn.hidden = accountState.loggedIn;
  guestBadge.hidden = accountState.loggedIn;
  accountBtn.hidden = !accountState.loggedIn;
  if (accountState.loggedIn) {
    accountNameEl.textContent = accountState.name || '내 계정';
    if (accountState.photo) {
      accountAvatar.src = accountState.photo;
      accountAvatar.hidden = false;
    } else {
      accountAvatar.hidden = true;
    }
  }
}

export function initTopbar() {
  on('account', updateTopbarAccount);

  loginBtn.addEventListener('click', async () => {
    loginBtn.disabled = true;
    try {
      const result = await window.account.login();
      if (result && result.loggedIn) {
        showToast('로그인되었습니다');
        await initAccount();
      }
    } finally {
      loginBtn.disabled = false;
    }
  });

  accountBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const rect = accountBtn.getBoundingClientRect();
    openCtxMenu(rect.right - 210, rect.bottom + 6, [
      { svg: REFRESH_SVG, label: '계정 재생목록 새로고침', action: refreshAccountPlaylists },
      { svg: LOGOUT_SVG, label: '로그아웃', action: doLogout },
    ]);
  });
}
