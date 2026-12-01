const { ipcMain } = require('electron');
const ctx = require('./context');
const { installAudioGuard } = require('./audio/guard');

// ── 임베드 플레이어(유튜브 iframe) 자체 UI 제거 ──
// controls:0으로도 seekTo 순간 제목줄·'동영상 더보기' 오버레이·공유/나중에 볼 동영상 버튼·베젤이
// 수백 ms 떠오른다. 렌더러에서는 교차 출처라 손댈 수 없지만, 메인 프로세스는 webFrameMain으로
// 그 프레임 안에서 직접 스크립트를 실행할 수 있어 CSS를 심어 아예 그리지 않게 만든다.
const EMBED_CHROME_CSS = `
  .ytp-chrome-top, .ytp-chrome-top-buttons, .ytp-chrome-bottom, .ytp-chrome-controls,
  .ytp-title, .ytp-title-channel, .ytp-title-text, .ytp-show-cards-title,
  .ytp-gradient-top, .ytp-gradient-bottom,
  .ytp-pause-overlay, .ytp-pause-overlay-container, .ytp-scroll-min,
  .ytp-suggestion-set, .ytp-suggested-action, .ytp-suggested-action-badge,
  .ytp-bezel, .ytp-bezel-text-wrapper,
  .ytp-watermark, .ytp-impression-link,
  .ytp-ce-element, .ytp-endscreen-content, .ytp-cards-teaser, .ytp-cards-button,
  .ytp-share-button, .ytp-watch-later-button, .ytp-large-play-button,
  .ytp-copylink-button, .ytp-overflow-button, .ytp-info-panel-preview,
  .ytp-caption-window-container, .caption-window { /* 유튜브 자막 — 가사는 앱이 보여 준다 */
    display: none !important;
    opacity: 0 !important;
    visibility: hidden !important;
    pointer-events: none !important;
  }
  /* 클래스 이름이 바뀌어도 통하도록: 플레이어 안에서 영상·스피너를 뺀 모든 오버레이(자막 포함)를 없앤다 */
  #movie_player > *:not(.html5-video-container):not(.ytp-spinner):not(.ytp-error) {
    display: none !important;
  }
`;

// 작게 보이거나(가사 창 미러, 약 200px) 아예 안 보이는(미리 듣기) 임베드는 낮은 화질로 고정한다 — 유튜브 자동 화질은
// 200px 미러에도 480p를 골랐다(실측). 디코딩·합성 부담이 화질에 비례하고, 미리 듣기는 5.5배속이라 더 크다.
// setPlaybackQualityRange는 고른 화질을 localStorage 'yt-player-quality'(유튜브 프레임 공통, 1년)에 저장해 메인 창 영상까지
// 240p로 떨어뜨린다(실측) — 이 프레임에서만 그 저장을 막는다. 곡이 바뀌면(loadedmetadata) 다시 건다.
function qualityCapSnippet(quality) {
  return `(() => {
    window.__ympQualityCap = ${JSON.stringify(quality)};
    const apply = () => {
      const p = document.getElementById('movie_player');
      const cap = window.__ympQualityCap;
      if (!p || typeof p.setPlaybackQualityRange !== 'function') return;
      if (!cap) { // 상한 해제(메인 창 영상을 다시 보일 때) — 유튜브 자동 화질로
        if (window.__ympQualityCapped) { window.__ympQualityCapped = false; try { p.setPlaybackQualityRange('auto', 'auto'); } catch (e) {} }
        return;
      }
      window.__ympQualityCapped = true;
      if (p.getPlaybackQuality() === cap) return;
      try { p.setPlaybackQualityRange(cap, cap); } catch (e) {}
    };
    if (!window.__ympQualityHook) {
      window.__ympQualityHook = true;
      const setItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k, v) { if (k === 'yt-player-quality') return; return setItem.call(this, k, v); };
      document.addEventListener('loadedmetadata', apply, true);
    }
    apply();
  })()`;
}

function capEmbedQuality(frame, quality) {
  if (!frame || typeof frame.url !== 'string' || !/youtube(-nocookie)?\.com\/embed\//.test(frame.url)) return;
  frame.executeJavaScript(qualityCapSnippet(quality)).catch(() => {});
}

// 메인 창 임베드 화질 상한: 영상 최소화 중엔 'tiny'(144p) — 안 보이는 영상을 480p로 받느라 데이터가 소리만의 3~5배였다(실측).
// 소리만 받는 방법은 임베드 플레이어에 없다(화질 하한이 144p). null이면 상한 없음(유튜브 자동).
let mainEmbedQuality = null;

function capMainEmbed(frame) {
  capEmbedQuality(frame, mainEmbedQuality); // null이면 걸어 둔 상한을 푼다(스니펫이 처리)
}


const getMainEmbedQuality = () => mainEmbedQuality;

function refreshEmbedChrome(wc) {
  if (!wc || wc.isDestroyed()) return;
  // 곡마다 불린다 — 임베드 iframe이 그 사이 새로 로드됐어도 가드를 다시 심어 둔다(이미 있으면 무시됨).
  // 가사 창(음소거 미러)은 소리가 없으므로 메인 창일 때만.
  const isMain = ctx.mainWindow && !ctx.mainWindow.isDestroyed() && wc === ctx.mainWindow.webContents;
  try {
    for (const frame of wc.mainFrame.framesInSubtree) {
      if (isMain) { installAudioGuard(frame); capMainEmbed(frame); }
      else capEmbedQuality(frame, 'small');
      hideEmbedChrome(frame);
    }
  } catch {}
}

const AD_PRUNE_SNIPPET = `(() => {
  if (window.__ympAdPrune) return;
  window.__ympAdPrune = true;
  const AD_KEYS = ['adPlacements', 'playerAds', 'adSlots', 'adBreakHeartbeatParams'];
  const prune = (o) => {
    if (!o || typeof o !== 'object') return o;
    for (const k of AD_KEYS) { if (k in o) { try { delete o[k]; } catch (e) {} } }
    if (o.playerResponse) prune(o.playerResponse);
    return o;
  };
  const np = JSON.parse;
  JSON.parse = function (t, r) { return prune(np.call(this, t, r)); };
  if (window.Response && Response.prototype && Response.prototype.json) {
    const nj = Response.prototype.json;
    Response.prototype.json = function (...a) { return nj.apply(this, a).then(prune); };
  }
})()`;

function hideEmbedChrome(frame, attempt = 0) {
  if (!frame || typeof frame.url !== 'string' || !/youtube(-nocookie)?\.com\//.test(frame.url)) return;
  // 임베드 플레이어가 받는 광고 데이터를 걷어낸다 (곡 전환은 loadVideoById → XHR이라 여기서 잡힌다)
  frame.executeJavaScript(AD_PRUNE_SNIPPET).catch(() => {});
  frame.executeJavaScript(`(() => {
    // ① 알려진 클래스는 CSS로 차단
    let s = document.getElementById('__ymp_no_chrome');
    if (!s) {
      s = document.createElement('style');
      s.id = '__ymp_no_chrome';
      (document.head || document.documentElement).appendChild(s);
    }
    s.textContent = ${JSON.stringify(EMBED_CHROME_CSS)};

    // ② 클래스 이름·구조가 바뀌어도 통하도록: <video>로 이어지는 계보(조상 체인)만 남기고,
    //    그 각 단계의 형제 요소를 전부 숨긴다 = 영상 말고 화면에 그려지는 것이 남지 않는다.
    //    (로딩·오류 표시와 head/script류는 예외 — 유튜브 자막도 숨긴다, 가사는 앱이 보여 준다.) 유튜브가 나중에 만들어 붙여도 옵저버가 즉시 숨긴다.
    const hideOverlays = () => {
      const v = document.querySelector('video');
      if (!v) return;
      const keep = new Set();
      for (let n = v; n; n = n.parentElement) keep.add(n);
      for (const node of keep) {
        for (const child of Array.from(node.children)) {
          if (keep.has(child)) continue;
          const tag = child.tagName;
          if (tag === 'HEAD' || tag === 'SCRIPT' || tag === 'STYLE' || tag === 'LINK' || tag === 'TEMPLATE') continue;
          const cls = String(child.className || '');
          if (/spinner|error|loading/i.test(cls)) continue;
          if (child.style.display !== 'none') child.style.setProperty('display', 'none', 'important');
        }
      }
    };
    hideOverlays();
    if (!window.__ympChromeGuard) {
      window.__ympChromeGuard = new MutationObserver(() => {
        if (!document.getElementById('__ymp_no_chrome')) (document.head || document.documentElement).appendChild(s);
        hideOverlays();
      });
      window.__ympChromeGuard.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style'] });
    }
    return document.querySelectorAll('#movie_player').length;
  })()`).catch(() => {
    if (attempt < 4) setTimeout(() => hideEmbedChrome(frame, attempt + 1), 600); // 프레임 준비 전이면 재시도
  });
}

function registerIpc() {
  // 곡이 바뀔 때마다(임베드 프레임이 새로 준비될 수 있으므로) 유튜브 UI 숨김 CSS를 다시 심는다
  ipcMain.on('embed:refresh-chrome', (event) => refreshEmbedChrome(event.sender));
  ipcMain.on('embed:quality', (event, quality) => {
    mainEmbedQuality = quality === 'tiny' ? 'tiny' : null;
    try { for (const frame of event.sender.mainFrame.framesInSubtree) capMainEmbed(frame); } catch {}
  });
}

module.exports = { hideEmbedChrome, capEmbedQuality, capMainEmbed, getMainEmbedQuality, refreshEmbedChrome, registerIpc };
