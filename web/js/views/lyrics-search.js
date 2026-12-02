// ── 가사 검색 (메인 창): 플로팅 창의 검색과 같은 IPC(lyricsOverlay.search/select)를 쓴다 ──
import { lyricsPublishedState } from '../core/now-playing.js';
import { LYRIC_SOURCE_LABELS } from '../core/lyrics-view.js';
import { showToast } from '../ui/toast.js';

export const lyricsSearchBackdrop = document.getElementById('lyrics-search-backdrop');
const lyricsSearchTitle = document.getElementById('lyrics-search-title');
const lyricsSearchArtist = document.getElementById('lyrics-search-artist');
const lyricsSearchStatus = document.getElementById('lyrics-search-status');
const lyricsSearchResults = document.getElementById('lyrics-search-results');

async function openLyricsSearch() {
  // 유튜브 제목 그대로가 아니라 앱이 정제한 제목/아티스트를 기본값으로
  let parsed = { title: lyricsPublishedState.title || '', artist: lyricsPublishedState.artist || '' };
  try { parsed = await window.lyricsOverlay.parse(parsed); } catch {}
  lyricsSearchTitle.value = parsed.title || '';
  lyricsSearchArtist.value = parsed.artist || '';
  lyricsSearchStatus.textContent = lyricsPublishedState.id ? '' : '재생 중인 곡이 없습니다 — 제목을 직접 입력해 검색할 수 있습니다';
  lyricsSearchResults.replaceChildren();
  lyricsSearchBackdrop.hidden = false;
  lyricsSearchTitle.focus();
}

export function closeLyricsSearch() {
  lyricsSearchBackdrop.hidden = true;
}

export function initLyricsSearch() {
  document.getElementById('lyrics-search-btn').addEventListener('click', openLyricsSearch);
  document.getElementById('lyrics-retry-btn').addEventListener('click', () => { window.lyricsOverlay.retry(); showToast('가사를 다시 찾는 중…'); });
  document.getElementById('lyrics-resync-btn').addEventListener('click', async () => {
    let r = null;
    try { r = await window.lyricsOverlay.resync(); } catch {}
    showToast(r && r.ok ? '가사는 그대로 두고 싱크를 처음부터 다시 맞춥니다'
      : r && r.reason === 'off' ? '자동 싱크가 꺼져 있거나 음성 인식을 쓸 수 없습니다 — 설정에서 자동 싱크를 켜 주세요'
        : '다시 맞출 가사가 없습니다');
  });
  document.getElementById('lyrics-search-close').addEventListener('click', closeLyricsSearch);
  document.getElementById('lyrics-textonly-btn').addEventListener('click', async () => {
    lyricsSearchStatus.textContent = '텍스트 가사를 찾는 중…';
    let r = null;
    try { r = await window.lyricsOverlay.textOnlySearch(); } catch {}
    if (r) {
      closeLyricsSearch();
      showToast(`텍스트 가사를 적용했습니다 (${LYRIC_SOURCE_LABELS[r.source] || r.source}) — 소리에 맞춰 싱크를 잡습니다`);
    } else {
      lyricsSearchStatus.textContent = '텍스트 가사를 찾지 못했습니다 — 가사를 직접 붙여넣을 수 있습니다.';
    }
  });
  document.getElementById('lyrics-paste-btn').addEventListener('click', async () => {
    const text = document.getElementById('lyrics-paste').value;
    let r = null;
    try { r = await window.lyricsOverlay.pasteLyrics(text); } catch {}
    if (r) {
      document.getElementById('lyrics-paste').value = '';
      closeLyricsSearch();
      showToast(r.plain ? `가사 ${r.lines}줄을 적용했습니다 — 소리에 맞춰 싱크를 잡습니다` : `싱크 가사 ${r.lines}줄을 적용했습니다`);
    } else {
      lyricsSearchStatus.textContent = '붙여넣은 가사가 비었거나 너무 짧습니다(두 줄 이상).';
    }
  });
  document.getElementById('lyrics-delete-btn').addEventListener('click', async () => {
    let ok = false;
    try { ok = await window.lyricsOverlay.deleteLyrics(); } catch {}
    closeLyricsSearch();
    showToast(ok ? '이 곡의 가사를 지웠습니다 — 다시 찾기로 다시 찾을 수 있습니다' : '지울 가사가 없습니다');
  });
  lyricsSearchBackdrop.addEventListener('click', (e) => { if (e.target === lyricsSearchBackdrop) closeLyricsSearch(); });
  document.getElementById('lyrics-search-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    lyricsSearchStatus.textContent = '검색 중…';
    lyricsSearchResults.replaceChildren();
    let candidates = [];
    try {
      candidates = await window.lyricsOverlay.search({ title: lyricsSearchTitle.value, artist: lyricsSearchArtist.value });
    } catch {
      lyricsSearchStatus.textContent = '가사 검색에 실패했습니다.';
      return;
    }
    if (!candidates || candidates.length === 0) {
      lyricsSearchStatus.textContent = '가사를 찾지 못했습니다.';
      return;
    }
    lyricsSearchStatus.textContent = `${candidates.length}개 결과 — 클릭하면 현재 곡의 가사로 적용됩니다`;
    for (const candidate of candidates) {
      const li = document.createElement('li');
      const main = document.createElement('div');
      main.className = 'lr-main';
      const title = document.createElement('div');
      title.className = 'lr-title';
      title.textContent = candidate.title || '(제목 없음)';
      const artist = document.createElement('div');
      artist.className = 'lr-artist';
      artist.textContent = candidate.artist || candidate.album || '';
      main.append(title, artist);
      const source = document.createElement('span');
      source.className = 'lr-source';
      source.textContent = `${LYRIC_SOURCE_LABELS[candidate.source] || candidate.source}${candidate.plain ? ' · 텍스트(자동 싱크)' : ' · 싱크'}${candidate.hasKorean ? ' · 한국어' : ' · 원어'}`;
      li.append(main, source);
      li.addEventListener('click', async () => {
        lyricsSearchStatus.textContent = '가사 적용 중…';
        const selected = await window.lyricsOverlay.select(candidate);
        if (selected) {
          closeLyricsSearch();
          showToast('가사를 적용했습니다');
        } else {
          lyricsSearchStatus.textContent = '가사를 불러오지 못했습니다.';
        }
      });
      lyricsSearchResults.append(li);
    }
  });
}
