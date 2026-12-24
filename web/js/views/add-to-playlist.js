// 재생목록에 추가 — 저장한 재생목록(내 편집으로, 로그인 불필요) + 로그인했으면 계정 재생목록(유튜브에 실제로)
// 저장한 재생목록은 사이드바와 같은 폴더 구조로 보인다(폴더를 눌러 메뉴 안에서 펼치기 — 사이드바의 열림 상태는 건드리지 않음).
// 맨 위에는 지금 듣고 있는 곡의 재생목록(폴더 재생이면 그 곡을 가져온 재생목록)에 바로 더하는 항목.
import { emit } from '../core/events.js';
import { queue, queueIndex, playNextVideo } from '../core/queue.js';
import { playlists, allPlaylistRefs, trackSource, addToLocalPlaylist, isLocalOnly, isLiked, toggleLike, newLocalListId, persistAndRender } from '../core/playlists.js';
import { activeListId } from '../core/sources.js';
import { accountState, accountPlaylists } from '../core/account.js';
import { PLAY_SVG, FOLDER_SVG, FOLDER_OPEN_SVG, LIST_PLUS_SVG, PLUS_SVG, HEART_SVG, PLAY_NEXT_SVG } from '../ui/icons.js';
import { editPlaylistInSidebar } from './sidebar.js';
import { ctxMenu, openCtxMenu } from '../ui/ctx-menu.js';
import { showToast } from '../ui/toast.js';

// 곡 메뉴 공통 항목: 다음에 재생(대기열에 남는다) · 좋아요
export function songMenuExtras(item) {
  const liked = isLiked(item.id);
  return [
    { svg: PLAY_NEXT_SVG, label: '다음에 재생', action: () => playNextVideo(item) },
    { svg: HEART_SVG, cls: liked ? 'ctx-liked' : '', label: liked ? '좋아요 취소' : '좋아요', action: () => showToast(toggleLike(item) ? '좋아요한 곡에 담았습니다' : '좋아요를 취소했습니다') },
  ];
}

// 새 재생목록(유튜브 링크 없이)을 만들어 이 곡을 담고, 사이드바에서 바로 이름을 고치게 한다
function createWithItem(item) {
  const pl = { type: 'playlist', name: '새 재생목록', listId: newLocalListId(), count: 0 };
  playlists.push(pl);
  addToLocalPlaylist(pl, item);
  persistAndRender();
  editPlaylistInSidebar(pl);
  showToast('새 재생목록에 담았습니다 — 사이드바에서 이름을 정하세요');
}

export function openAddToPlaylistMenu(item, anchor, at) {
  const locals = allPlaylistRefs().filter((p) => p.listId);
  // 좋아요 표시 목록(LL)은 추가 API가 없어 제외
  const accounts = accountState.loggedIn ? accountPlaylists.filter((p) => p.listId !== 'LL') : [];
  const rect = anchor ? anchor.getBoundingClientRect() : null;
  const x = at ? at.x : rect.left;
  const y = at ? at.y : rect.bottom + 4;

  const addLocal = (p) => {
    if (trackSource.get(item.id) === p.listId) return showToast(`이미 "${p.name}"에 있는 곡입니다`);
    if (!addToLocalPlaylist(p, item)) return showToast(`이미 "${p.name}"에 있는 곡입니다`);
    showToast(isLocalOnly(p) ? `재생목록 "${p.name}"에 담았습니다` : `재생목록 "${p.name}"에 더했습니다 — 다음에 틀어도 들어 있습니다 (원본 유튜브 재생목록은 그대로)`);
  };
  const addAccount = async (p) => {
    let result = null;
    try {
      result = await window.account.addToPlaylist(p.listId, item.id);
    } catch {}
    if (result && result.ok) {
      showToast(`"${p.name}"에 추가했습니다`);
      if (p.count != null) {
        p.count += 1;
        emit('library');
      }
    } else {
      showToast('추가하지 못했습니다');
    }
  };

  const nowId = (queue.length && trackSource.get(queue[queueIndex])) || activeListId;
  const nowLocal = nowId ? locals.find((p) => p.listId === nowId) : null;
  const nowAccount = !nowLocal && nowId ? accounts.find((p) => p.listId === nowId) : null;

  // 처음에는 지금 듣는 재생목록이 든 폴더까지만 펼쳐 둔다
  const open = new Set();
  const openPathTo = (arr, listId) => arr.some((it) => {
    if (it.type !== 'folder') return it.listId === listId;
    if (!openPathTo(it.items, listId)) return false;
    open.add(it);
    return true;
  });
  if (nowLocal) openPathTo(playlists, nowLocal.listId);
  let accountsOpen = false;

  const render = () => {
    const scroll = ctxMenu.hidden ? 0 : ctxMenu.scrollTop;
    const entries = [];
    if (nowLocal || nowAccount) {
      const p = nowLocal || nowAccount;
      entries.push({ svg: PLAY_SVG, cls: 'ctx-now', label: `지금 듣고 있는 재생목록에 추가 — ${p.name}`, action: () => (nowLocal ? addLocal(p) : addAccount(p)) });
      entries.push('-');
    }
    const walk = (arr, depth) => {
      for (const it of arr) {
        if (it.type === 'folder') {
          if (!allPlaylistRefs(it.items).some((p) => p.listId)) continue; // 재생목록이 하나도 없는 폴더는 숨김
          const isOpen = open.has(it);
          entries.push({
            svg: isOpen ? FOLDER_OPEN_SVG : FOLDER_SVG,
            label: it.name,
            depth,
            keepOpen: true,
            action: () => {
              if (isOpen) open.delete(it);
              else open.add(it);
              render();
            },
          });
          if (isOpen) walk(it.items, depth + 1);
        } else if (it.listId) {
          entries.push({ svg: LIST_PLUS_SVG, label: it.name, depth, action: () => addLocal(it) });
        }
      }
    };
    walk(playlists, 0);
    if (entries.length) entries.push('-');
    entries.push({ svg: PLUS_SVG, label: '새 재생목록 만들어 담기', action: () => createWithItem(item) });
    if (accounts.length) {
      if (entries.length) entries.push('-');
      entries.push({
        svg: accountsOpen ? FOLDER_OPEN_SVG : FOLDER_SVG,
        label: `유튜브 계정 재생목록 (${accounts.length})`,
        keepOpen: true,
        action: () => {
          accountsOpen = !accountsOpen;
          render();
        },
      });
      if (accountsOpen) {
        for (const p of accounts) entries.push({ svg: LIST_PLUS_SVG, label: p.name, depth: 1, action: () => addAccount(p) });
      }
    }
    openCtxMenu(x, y, entries);
    ctxMenu.scrollTop = scroll;
  };
  render();
}
