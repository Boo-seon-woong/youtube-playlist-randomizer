// ── 재생목록 세부 정보 (사이드바 우클릭): 내 편집(더한 곡·뺀 곡) 조회·되돌리기 + 이 재생목록 곡의 가사 저장 용량·지우기 ──
import { titleCache } from '../core/tracks.js';
import { removeFromLocalPlaylist, restoreRemoved, persistAndRender, playlistDeltaText, isLocalOnly } from '../core/playlists.js';
import { showToast } from '../ui/toast.js';

export const plDetailBackdrop = document.getElementById('pl-detail-backdrop');
const plDetailBody = document.getElementById('pl-detail-body');
let plDetailFor = null;

function formatBytes(n) {
  if (!(n > 0)) return '0 KB';
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${+(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function closePlaylistDetail() {
  plDetailBackdrop.hidden = true;
  plDetailFor = null;
}

function detailSongRow(id, info, buttonLabel, buttonTitle, onClick) {
  const li = document.createElement('li');
  li.className = 'pd-song';
  const thumb = document.createElement('img');
  thumb.src = `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;
  thumb.loading = 'lazy';
  const meta = document.createElement('div');
  meta.className = 'pd-meta';
  const t = document.createElement('div');
  t.className = 'pd-title';
  t.textContent = (info && info.title) || id;
  const a = document.createElement('div');
  a.className = 'pd-author';
  a.textContent = (info && info.author) || '';
  meta.append(t, a);
  const btn = document.createElement('button');
  btn.className = 'pd-btn';
  btn.textContent = buttonLabel;
  btn.title = buttonTitle;
  btn.onclick = onClick;
  li.append(thumb, meta, btn);
  return { li, t, a };
}

export async function openPlaylistDetail(pl) {
  plDetailFor = pl;
  plDetailBackdrop.hidden = false;
  const body = plDetailBody;
  body.replaceChildren();
  document.getElementById('pl-detail-title').textContent = pl.name;
  const sub = document.createElement('p');
  sub.className = 'pd-sub';
  sub.textContent = `${pl.count != null ? `${pl.count}곡 · ` : ''}${pl.url || (isLocalOnly(pl) ? '유튜브 링크 없음 — 앱 안에서만 쓰는 재생목록' : '')}`;
  body.append(sub);

  // 내 편집 — 링크 없는 재생목록은 곡 전부가 내가 담은 곡이라 편집 구역이 없다(곡 목록은 재생목록 화면에)
  const e = pl.edits || { added: [], removed: [] };
  const added = [...(e.head || []), ...e.added]; // head = 유튜브 링크를 합치기 전에 담아 둔 곡(원본 앞)
  const editHead = document.createElement('h3');
  editHead.textContent = `내 편집 — 더한 곡 ${added.length} · 뺀 곡 ${e.removed.length}`;
  const editNote = document.createElement('p');
  editNote.className = 'pd-note';
  editNote.textContent = '이 앱에만 저장되어 재생·재시작 때마다 원본 위에 적용됩니다(원본 유튜브 재생목록은 그대로). 대기열에서만 뺀 곡은 여기 남지 않습니다.';
  if (!isLocalOnly(pl)) body.append(editHead, editNote);
  if (added.length && !isLocalOnly(pl)) {
    const h = document.createElement('h4');
    h.textContent = '더한 곡';
    const ul = document.createElement('ul');
    ul.className = 'pd-list';
    for (const it of added) {
      ul.append(detailSongRow(it.id, it, '빼기', '내가 더한 곡을 이 재생목록에서 다시 뺍니다', () => {
        removeFromLocalPlaylist(pl, it.id);
        if (!pl.edits.added.length && !pl.edits.removed.length && !(pl.edits.head || []).length) { delete pl.edits; persistAndRender(); }
        openPlaylistDetail(pl);
      }).li);
    }
    body.append(h, ul);
  }
  if (e.removed.length && !isLocalOnly(pl)) {
    const h = document.createElement('h4');
    h.textContent = '뺀 곡 (원본에 있지만 이 앱에서는 빠짐)';
    const ul = document.createElement('ul');
    ul.className = 'pd-list';
    const missing = [];
    for (const id of e.removed) {
      const info = titleCache.get(id);
      const row = detailSongRow(id, info, '되살리기', '이 곡을 다시 재생목록에 넣습니다(원본대로)', () => {
        restoreRemoved(pl, id);
        openPlaylistDetail(pl);
      });
      if (!info) missing.push({ id, row });
      ul.append(row.li);
    }
    body.append(h, ul);
    // 제목을 모르는 곡은 영상 정보로 채운다
    if (missing.length) {
      window.titles.fetch(missing.map((m) => m.id)).then((map) => {
        for (const m of missing) {
          const info = map && map[m.id];
          if (!info) continue;
          titleCache.set(m.id, info);
          m.row.t.textContent = info.title || m.id;
          m.row.a.textContent = info.author || '';
        }
      }).catch(() => {});
    }
  }
  if ((added.length || e.removed.length) && !isLocalOnly(pl)) {
    const copy = document.createElement('button');
    copy.className = 'pd-btn';
    copy.textContent = '델타를 텍스트로 복사';
    copy.title = '더한 곡(+)·뺀 곡(−)을 영상 ID 목록으로 클립보드에 복사합니다 — 다른 프로그램으로 내 유튜브 재생목록에 적용할 때';
    copy.onclick = async () => {
      copy.disabled = true;
      try {
        await navigator.clipboard.writeText(await playlistDeltaText(pl));
        showToast(`델타를 복사했습니다 (+${added.length} −${e.removed.length})`);
      } catch {
        showToast('클립보드에 복사하지 못했습니다');
      }
      copy.disabled = false;
    };
    body.append(copy);
    const reset = document.createElement('button');
    reset.className = 'pd-btn danger';
    reset.textContent = '내 편집 모두 지우기 (원본 그대로로)';
    reset.onclick = () => {
      delete pl.edits;
      persistAndRender();
      showToast('내 편집을 지우고 원본 그대로로 되돌렸습니다');
      openPlaylistDetail(pl);
    };
    body.append(reset);
  }

  // 가사 저장 용량
  const lyHead = document.createElement('h3');
  lyHead.textContent = '가사 저장';
  const lyInfo = document.createElement('p');
  lyInfo.className = 'pd-note';
  lyInfo.textContent = '계산 중…';
  const lyBtn = document.createElement('button');
  lyBtn.className = 'pd-btn danger';
  lyBtn.textContent = '이 재생목록의 가사 지우기';
  lyBtn.disabled = true;
  body.append(lyHead, lyInfo, lyBtn);
  let usage = null;
  try { usage = await window.lyricsStorage.usage(pl.listId); } catch {}
  if (plDetailFor !== pl) return;
  if (!usage) { lyInfo.textContent = '가사 저장 정보를 읽지 못했습니다'; return; }
  lyInfo.textContent = `이 재생목록 곡 ${usage.songs}곡의 가사 연결 정보·싱크가 ${formatBytes(usage.bytes)}를 차지합니다`
    + (usage.shared ? ` (그중 ${usage.shared}곡은 다른 재생목록에도 있음)` : '')
    + ` · 전체 ${formatBytes(usage.totalBytes)} / 한도 ${formatBytes(usage.limitBytes)}`;
  lyBtn.disabled = !usage.songs;
  lyBtn.onclick = async () => {
    lyBtn.disabled = true;
    let r = null;
    try { r = await window.lyricsStorage.clear(pl.listId); } catch {}
    showToast(r ? `가사 ${r.removed}곡을 지웠습니다 — 다음에 들을 때 다시 찾습니다` : '가사를 지우지 못했습니다');
    if (plDetailFor === pl) openPlaylistDetail(pl);
  };
}

export function initPlaylistDetail() {
  document.getElementById('pl-detail-close').addEventListener('click', closePlaylistDetail);
  plDetailBackdrop.addEventListener('click', (e) => { if (e.target === plDetailBackdrop) closePlaylistDetail(); });
}
