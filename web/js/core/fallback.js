// ── 폴백 재생: 임베드가 차단된 곡을 앱 내장 브라우저 뷰(유튜브 워치페이지)로 재생 ──
// 오디오 게이트(호스트 단 음소거) · 광고 차단 안내 감지와 게스트 신원 교체 · 스킵 버튼 네이티브 클릭 · 종료 감지
import { diag } from './diag.js';
import { emit } from './events.js';
import { titleCache } from './tracks.js';
import { publishLyricsState, setNowPlaying } from './now-playing.js';
import { player, placeholder } from './player.js';
import { queue, queueIndex, fallbackIds, unplayableIds, playCurrent, nextTrack, reopenCurrentTrack, clearWatchdogs } from './queue.js';
import { effectiveVolume } from './volume.js';
import { absorbElementFullscreen } from './immersive.js';
import { accountState } from './account.js';
import { saveSettings } from './settings.js';
import { showToast } from '../ui/toast.js';

export let fallbackActive = false;
export let fallbackVideoId = '';   // 지금 워치페이지로 재생 중인 영상 id
let fallbackSeenId = '';    // 폴링이 이 곡의 워치페이지를 실제로 본 영상 id — 열리기 전 이전 곡 페이지를 '곡이 바뀜'으로 오인하지 않게
let fallbackAdShowing = false; // 마지막 폴링에서 광고가 보이고 있었는가(스킵 버튼 폴링은 그때만 돈다)
// 직접 재생은 계정과 분리된 메모리 전용 게스트 신원으로 한다. 앱 실행마다 새 방문자라 유튜브의 광고 차단 판정이 쌓이지 않고,
// 계정이 이미 표시돼 있어도(서버가 차단 안내문을 미리 넣어 보내는 상태) 영향이 없다. 로그인이 필요한 곡만 계정 세션으로 연다.
const GUEST_PLAYBACK_PARTITION = 'guest-playback'; // 메모리 전용, 계정 쿠키와 분리
let guestIdentity = 0; // 차단 안내가 뜨면 올려 새 파티션(= 새 방문자 신원)으로 바꾼다
const accountFallbackIds = new Set(); // 게스트로는 로그인이 필요하다고 나온 곡(연령 제한 등)
const enforcementRetries = new Map(); // 곡 id → 차단 안내 때문에 다시 연 횟수(곡당 2번까지)
// 광고는 main이 네트워크 단계에서 플레이어 응답의 광고 데이터를 걷어내 없앤다(ad-netprune.js — 페이지 안에는 손대지 않는다).
// 재생 중인 광고를 조작하는 구식 방식은 유튜브에 감지돼 재생 자체가 막히므로 기본값이 꺼짐이다.
export let adEvasionEnabled = false; // 워치페이지에서 광고를 조작(무음·배속·점프·스킵 클릭)할지
export let adEnforcementSeen = false; // 이 세션에서 광고 차단 감지 화면을 본 적이 있는가
let adCssKey = '';           // 광고 숨김 CSS 키 (감지되면 removeInsertedCSS로 걷어낸다)
export let precisePlaybackActive = false; // 소수점 볼륨 선택 후 HTML5 video.volume 정밀 재생 사용
let fallbackPollTimer = null;
let skipPollTimer = null;
let fallbackStall = 0;

export let fallbackView = document.getElementById('fallback-view');

export function setPrecisePlayback(flag) { precisePlaybackActive = flag; }

function guestPartition() {
  return guestIdentity ? `${GUEST_PLAYBACK_PARTITION}-${guestIdentity}` : GUEST_PLAYBACK_PARTITION;
}

// partition: '' = 기본(계정) 세션, 그 외 = 게스트 파티션 이름
function selectFallbackSession(partition) {
  if ((fallbackView.getAttribute('partition') || '') === partition) return;
  // Electron의 partition은 첫 탐색 이후 변경할 수 없으므로 웹뷰를 새로 만든다.
  const view = document.createElement('webview');
  view.id = 'fallback-view';
  if (partition) view.setAttribute('partition', partition);
  view.setAttribute('src', 'about:blank');
  view.addEventListener('console-message', onFallbackConsoleMessage);
  view.addEventListener('dom-ready', onFallbackReady);
  clearTimeout(adGateTimer);
  adCssKey = '';
  const previous = fallbackView;
  fallbackView = view;
  previous.replaceWith(view);
}

export function startFallback(id, startSeconds = 0) {
  absorbElementFullscreen();
  selectFallbackSession(accountFallbackIds.has(id) ? '' : guestPartition());
  fallbackActive = true;
  fallbackVideoId = id;
  fallbackSeenId = '';
  fallbackAdShowing = false;
  emit('np:badge', '직접 재생');
  diag('fallback', { id });
  fallbackStall = 0;
  clearWatchdogs();
  try { player.stopVideo(); } catch {}
  placeholder.hidden = true;
  fallbackView.classList.add('active');
  // 광고 소리 차단은 호스트 단에서: 워치페이지가 뜨는 순간부터 웹뷰 오디오를 통째로 막고,
  // 주입 스크립트가 "광고 아님"을 알려올 때만 연다 → 주입 전 프리롤·광고 사이 전환 구간도 새지 않는다
  fallbackAdGate(true);
  loadFallbackPage(fallbackView, id, startSeconds);
  emit('queue:current');
  const info = titleCache.get(id);
  setNowPlaying(id, (info && info.title) || id, (info && info.author) || '', true);
  clearInterval(fallbackPollTimer);
  fallbackPollTimer = setInterval(() => pollFallback(id), 1000);
  clearInterval(skipPollTimer);
  skipPollTimer = setInterval(pollSkipClick, 300);
}

// 웹뷰가 붙고 main이 광고 제거(네트워크 단계) 준비와 서비스 워커 정리를 끝낸 뒤에 곡을 연다 — 먼저 열면 첫 응답을 놓치고,
// 서비스 워커가 응답한 탐색은 가로채지 못한다. 기다리는 동안 이전 곡 페이지는 about:blank로 내려 소리가 섞이지 않게 한다.
async function loadFallbackPage(view, id, startSeconds = 0) {
  let wcId = null;
  try {
    wcId = view.getWebContentsId();
    if (view.getURL() !== 'about:blank') view.src = 'about:blank';
  } catch {
    // 막 만든 웹뷰는 붙기 전까지 webContents가 없다
    await new Promise((resolve) => view.addEventListener('did-attach', resolve, { once: true }));
    try { wcId = view.getWebContentsId(); } catch {}
  }
  // 준비가 3초 안에 안 끝나면 그냥 연다 — 곡이 영영 안 열리는 것보다 광고가 남는 편이 낫다(소리는 오디오 게이트가 막는다)
  try { await Promise.race([window.fallbackctl.prepare(wcId), new Promise((resolve) => setTimeout(resolve, 3000))]); } catch {}
  if (view !== fallbackView || !fallbackActive || fallbackVideoId !== id) return; // 그 사이 다른 곡·세션으로 바뀌었다
  const t = Math.floor(startSeconds || 0);
  view.src = `https://www.youtube.com/watch?v=${id}${t > 0 ? `&t=${t}s` : ''}`; // 끼워 듣기에서 돌아올 때 멈춘 자리부터
}

export function stopFallback() {
  if (!fallbackActive) return;
  // 웹뷰가 요소 전체화면을 쥔 채 숨겨지면(display:none) 전체화면이 통째로 풀린다
  // → 숨기기 전에 몰입 모드로 전환해 전체화면을 이어간다 (폴백→임베드 전환 시 풀림 방지)
  absorbElementFullscreen();
  fallbackActive = false;
  clearInterval(fallbackPollTimer);
  clearInterval(skipPollTimer);
  fallbackView.classList.remove('active');
  fallbackView.src = 'about:blank';
  fallbackAdGate(false);
}

// ── 오디오 게이트(호스트 단): "실제 음악이 재생 중"일 때만 웹뷰 소리를 연다 ──
// 광고 감지의 찰나 지연을 쫓아 새는 소리를 막는 건 불가능에 가깝다. 대신 웹뷰 오디오를
// setAudioMuted로 기본 차단해 두고, 주입 스크립트가 "광고 아님 + 영상 재생 중"을 알려올 때만 연다.
// 프리롤·광고 묶음 사이·로딩·정지 구간은 전부 '재생 아님'이라 조용하다. 열 때는 250ms 확인 후.
let adGateTimer = null;
let gateMuted = true; // 게이트가 지금 막혀 있어야 하는가
let audioResetting = false; // main이 오디오 출력을 다시 여는 중(6초) — 그동안은 게이트가 열려도 웹뷰를 막아 둔다

function fallbackAdGate(muted) {
  clearTimeout(adGateTimer);
  adGateTimer = null;
  gateMuted = muted;
  if (muted || !audioResetting) try { fallbackView.setAudioMuted(muted); } catch {}
  diag('gate', { open: !muted });
}

function onFallbackConsoleMessage(e) {
  if (e.currentTarget !== fallbackView) return;
  const msg = String(e.message || '');
  if (msg.startsWith('__ymp_enforced:')) {
    handleAdBlockEnforcement();
    return;
  }
  if (!msg.startsWith('__ymp_playing:')) return;
  const playing = msg.endsWith('1');
  if (!playing) {
    fallbackAdGate(true);
    return;
  }
  clearTimeout(adGateTimer);
  adGateTimer = setTimeout(() => {
    gateMuted = false;
    if (!audioResetting) try { fallbackView.setAudioMuted(false); } catch {}
    diag('gate', { open: true });
  }, 250);
}

// 유튜브가 "서비스 약관을 위반하는 광고 차단 프로그램" 안내(화면을 가리는 팝업·플레이어 안 차단 화면)를 띄웠다
// = 이 재생 신원이 표시됐다. 안내는 CSS로 가려 둔 채 그 신원을 버리고 새 게스트 신원으로 같은 곡을 다시 연다.
// 곡당 2번까지 — 그래도 막히면 큐가 그 곡에서 멈추지 않도록 다음 곡으로 넘긴다.
function handleAdBlockEnforcement() {
  if (!fallbackActive) return;
  const id = fallbackVideoId;
  diag('enforced', { id });
  if (adEvasionEnabled) {
    // 구식 '광고 강제 스킵'을 켜 둔 상태였다면 그것부터 영구히 끈다 — 재생 중인 광고를 조작하는 방식
    // (무음·16배속·끝점프·페이지 안 스킵 클릭)은 플레이어가 직접 감지한다. 사용자 귀는 호스트 오디오 게이트가 막는다.
    adEnforcementSeen = true;
    adEvasionEnabled = false;
    precisePlaybackActive = false; // 정밀 볼륨 때문에 멀쩡한 곡까지 워치페이지로 보내지 않는다
    window.winctl.disableAdBlock();
    emit('adblock');
    saveSettings(); // 다음 실행부터는 아예 차단하지 않는다
    if (adCssKey) {
      fallbackView.removeInsertedCSS(adCssKey).catch(() => {});
      adCssKey = '';
    }
    fallbackView.executeJavaScript('window.__adEvade = false; 0').catch(() => {});
  }
  // 임베드로 재생할 수 있는 곡이었다면(정밀 볼륨 때문에 워치페이지로 갔던 경우) 임베드로 되돌린다
  if (!fallbackIds.has(id)) {
    precisePlaybackActive = false; // 다시 워치페이지로 보내 같은 안내를 되풀이하지 않게
    showToast('유튜브 광고 차단 안내 — 임베드 재생으로 되돌립니다');
    stopFallback();
    playCurrent();
    return;
  }
  const tries = enforcementRetries.get(id) || 0;
  if (tries < 2) {
    enforcementRetries.set(id, tries + 1);
    if (!accountFallbackIds.has(id)) guestIdentity++; // 계정 세션(로그인이 필요한 곡)은 바꿀 신원이 없다 — 같은 세션으로 한 번 더
    showToast('유튜브 광고 차단 안내 — 새 게스트 신원으로 다시 엽니다');
    startFallback(id);
    return;
  }
  showToast('유튜브가 이 곡의 재생을 막았습니다 — 다음 곡으로 넘어갑니다');
  stopFallback();
  nextTrack();
}

// 설정 패널의 '광고 강제 스킵' 체크박스
export function setAdEvasion(enabled) {
  adEvasionEnabled = enabled;
  adEnforcementSeen = !adEvasionEnabled; // 끈 상태 = 감지 이후와 같은 취급 (재시작해도 유지)
  if (adEvasionEnabled) {
    showToast('광고 차단을 다시 켰습니다 — 유튜브가 감지하면 재생이 막힐 수 있습니다 (앱 재시작 후 적용)');
  } else {
    window.winctl.disableAdBlock();
    fallbackView.executeJavaScript('window.__adEvade = false; 0').catch(() => {});
    if (adCssKey) { fallbackView.removeInsertedCSS(adCssKey).catch(() => {}); adCssKey = ''; }
  }
  saveSettings();
}

// 시작 시 저장값 복원: 한 번 광고 차단 감지에 걸린 적이 있으면 다음 실행부터는 처음부터 차단·조작을 하지 않는다
// — 매 실행마다 다시 걸려 곡이 건너뛰어지는 일을 막는다.
// (v1.30.0까지의 `adEnforced`는 숨겨진 DOM 요소를 보고 오탐한 값이라 무시하고 키를 새로 뒀다)
export function restoreAdEnforcement(saved) {
  if (saved && saved.adEnforcedV2) {
    adEnforcementSeen = true;
    adEvasionEnabled = false;
    window.winctl.disableAdBlock();
  }
}

// 광고 스킵 버튼 네이티브 클릭: 네트워크 단계 제거를 빠져나온 광고(서버가 영상 스트림에 끼워 넣는 광고 등)에
// 건너뛰기 버튼이 뜨면, 주입 스크립트가 남긴 버튼 좌표(__skipRect)를 소비해 main이 실제 마우스 입력을 보낸다.
// 사람이 누른 것과 같은 신뢰된 클릭이라 감지되지 않는다(플레이어는 건너뛰기 클릭의 isTrusted를 검사한다 —
// 페이지 안 click()은 그래서 쓰지 않는다). 클릭 직전 elementFromPoint로 그 자리가 여전히 스킵 버튼인지 재검증해
// 좌표가 낡았을 때의 오클릭(영상 일시정지 등)을 방지한다. 광고가 보이는 동안에만 돈다.
async function pollSkipClick() {
  if (!fallbackActive || !fallbackAdShowing) return;
  let rect = null;
  try {
    rect = await fallbackView.executeJavaScript(`(() => {
      const r = window.__skipRect;
      window.__skipRect = null;
      if (!r) return null;
      const el = document.elementFromPoint(r.x, r.y);
      const btn = el && el.closest('button, [role="button"]');
      if (!btn) return null;
      const label = (btn.textContent || '') + (btn.getAttribute('aria-label') || '');
      return (label.includes('건너뛰기') || /skip/i.test(label)) ? r : null;
    })()`);
  } catch {}
  if (rect) {
    window.fallbackctl.click(rect.x, rect.y);
    diag('skip', rect);
  }
}

// 종료/이탈 감지: 영상이 끝났거나 유튜브 자동재생으로 다른 영상에 넘어가면 다음 곡으로
async function pollFallback(id) {
  if (!fallbackActive || queue[queueIndex] !== id) return;
  const view = fallbackView;
  let st = null;
  try {
    st = await fallbackView.executeJavaScript(
      "(() => { const v = document.querySelector('video'); const m = location.href.match(/[?&]v=([\\w-]{11})/); let ps = null; try { const mp = document.getElementById('movie_player'); const r = mp && mp.getPlayerResponse ? mp.getPlayerResponse() : null; ps = r && r.playabilityStatus ? r.playabilityStatus.status : null; } catch (e) {} return { vid: m ? m[1] : null, ended: v ? v.ended : false, paused: v ? v.paused : true, t: v ? v.currentTime : 0, d: v ? v.duration || 0 : 0, ad: !!document.querySelector('.ad-showing'), ps }; })()"
    );
  } catch {}
  // 세션 교체 전에 시작한 비동기 폴링 결과로 새 웹뷰의 곡을 넘기지 않는다.
  if (view !== fallbackView || !fallbackActive || queue[queueIndex] !== id) return;
  const ad = !!(st && st.ad);
  if (ad !== fallbackAdShowing) {
    // 광고 중엔 오디오 게이트가 소리를 막는다 — 영상을 최소화해 두면 무음의 이유가 안 보이므로 하단 바에 알린다
    emit('np:badge', ad ? '직접 재생 · 광고 중(소리 꺼 둠)' : '직접 재생');
    diag('ad', { on: ad, t: st && Math.round(st.t), d: st && Math.round(st.d) });
  }
  fallbackAdShowing = ad;
  if (st && st.vid === id) {
    fallbackSeenId = id;
    // 게스트로는 로그인이 필요한 곡(연령 제한 등) → 로그인돼 있으면 계정 세션으로 다시 연다
    if (st.ps === 'LOGIN_REQUIRED' && accountState.loggedIn && !accountFallbackIds.has(id)) {
      accountFallbackIds.add(id);
      startFallback(id);
      return;
    }
  }
  // 이 곡의 페이지가 열리기 전(이전 곡 페이지·about:blank·로딩 중)에 읽은 값은 시작 대기로만 센다 —
  // 곡을 열기 전에 광고 제거 준비를 기다리므로 첫 폴링이 이전 곡 페이지를 읽을 수 있다
  if (!st || fallbackSeenId !== id || (st.t === 0 && !st.d && !st.ad)) {
    // 워치페이지에서도 재생 시작 실패(삭제/비공개 등) → 10초 후 포기하고 스킵
    if (++fallbackStall >= 10) {
      stopFallback();
      unplayableIds.add(id);
      emit('track:unplayable', id);
      nextTrack();
    }
    return;
  }
  const info = titleCache.get(id);
  publishLyricsState({
    id,
    title: (info && info.title) || id,
    artist: (info && info.author) || '',
    status: st.paused ? 'paused' : 'playing',
    progress: Number(st.t) * 1000,
    duration: Number(st.d) * 1000,
    coverUrl: `https://i.ytimg.com/vi/${id}/mqdefault.jpg`,
  });
  fallbackStall = 0;
  // 광고 재생 중에는 종료 판정을 보류 (광고 종료를 곡 종료로 오인 방지)
  if (st.ad) return;
  if (st.ended || (st.vid && st.vid !== id)) {
    diag('ended', { id, mode: 'fallback', t: Math.round(st.t), d: Math.round(st.d) });
    stopFallback();
    nextTrack();
  }
}

// 워치페이지의 페이지 요소(헤더/댓글/추천)와 광고 배너를 숨기고, 광고 자동 스킵을 주입
function onFallbackReady(e) {
  if (e.currentTarget !== fallbackView) return;
  fallbackView.insertCSS(`
    #masthead-container, #secondary, #below, ytd-comments, tp-yt-app-drawer { display: none !important; }
    .ytp-fullscreen-button { display: none !important; } /* 전체화면은 앱 버튼(몰입 모드)으로만 */
    .ytp-caption-window-container, .caption-window { display: none !important; } /* 유튜브 자막 — 가사는 앱이 보여 준다 */
    /* 영상 위 채널 오버레이(구독 워터마크·"앨범 다운로드" 같은 제안 칩·카드·끝 화면) — 임베드와 같게. 광고 요소가 아니다 */
    .ytp-watermark, .iv-branding, .ytp-suggested-action, .ytp-cards-teaser, .ytp-cards-button, .ytp-ce-element { display: none !important; }
    /* 플레이어를 웹뷰 뷰포트 전체에 고정 — 페이지 배치 크기 때문에 몰입(전체화면) 시
       화면을 꽉 채우지 못하는 문제 해결. 크기 재계산은 주입 스크립트의 resize 디스패치가 유도 */
    #movie_player { position: fixed !important; top: 0 !important; left: 0 !important;
      width: 100vw !important; height: 100vh !important; z-index: 999; background: #000 !important; }
    ytd-app { background: #0f0f0f !important; }
    ytd-watch-flexy #columns, ytd-watch-flexy #primary { padding: 0 !important; margin: 0 !important; max-width: 100% !important; }
    ytd-watch-flexy #player { max-height: 100vh; }
    html, body { overflow: hidden !important; }
  `).catch(() => {});
  // 광고 요소(#player-ads·#masthead-ad·ytd-ad-slot-renderer 등)는 **숨기지 않는다** — 유튜브가 같은 이름의 미끼 요소를
  // 만들어 숨겨지는지 검사한다(감지기 e.h_, 예전엔 이 숨김 때문에 매 페이지 걸렸다). 광고는 main이 네트워크 단계에서 걷어낸다.
  // 차단 안내(팝업·플레이어 안 화면)는 가려 둔다 — 감지되면 곧바로 새 신원으로 다시 연다(handleAdBlockEnforcement).
  fallbackView.insertCSS(`
    ytd-enforcement-message-view-model, yt-enforcement-message-view-model,
    tp-yt-paper-dialog:has(ytd-enforcement-message-view-model), tp-yt-paper-dialog:has(yt-enforcement-message-view-model),
    tp-yt-iron-overlay-backdrop, ytd-mealbar-promo-renderer, yt-mealbar-promo-renderer { display: none !important; }
  `).catch(() => {});
  // 아래는 '광고 강제 스킵'(구식 방식)을 켰을 때만 — 재생 중인 광고를 가리고 감지 팝업을 숨긴다.
  // 따로 넣어 두는 이유: 유튜브가 광고 차단을 감지하면 이 스타일만 걷어낸다(removeInsertedCSS).
  if (adEvasionEnabled) {
    fallbackView.insertCSS(`
      tp-yt-paper-dialog:has(ytd-enforcement-message-view-renderer),
      tp-yt-paper-dialog:has([class*="enforcement"]), ytd-popup-container tp-yt-paper-dialog:has(#dismiss-button) { opacity: 0 !important; }
      tp-yt-iron-overlay-backdrop { display: none !important; }
      .ad-showing .html5-main-video { visibility: hidden !important; }
    `).then((key) => { adCssKey = key; }).catch(() => {});
  }
  // 앱 마스터 볼륨을 페이지에 전달 (주입 인터벌이 100ms 주기로 video.volume에 강제한다)
  // __appWantsPlay: 앱이 "지금 재생 중이어야 한다"고 보는 상태 — 주입 인터벌이 이걸 보고 재생을 밀어준다
  fallbackView.executeJavaScript(`window.__appVolume = ${effectiveVolume()}; window.__appWantsPlay = true; window.__adEvade = ${adEvasionEnabled}; 0`).catch(() => {});
  // 영상 광고: 감지 즉시 무음 + 16배속 + 끝으로 점프, 스킵 버튼 자동 클릭,
  // 프리미엄 팝업/일시정지 확인창 자동 처리. 100ms 주기로 돌아 광고 노출 시간을 최소화한다.
  fallbackView.executeJavaScript(`
    // 고정 배치된 플레이어에 맞춰 유튜브가 영상/컨트롤 크기를 다시 계산하도록 유도
    window.dispatchEvent(new Event('resize'));
    setTimeout(() => window.dispatchEvent(new Event('resize')), 1500);
    if (!window.__adSkipInstalled) {
      window.__adSkipInstalled = true;
      window.__adActive = false;
      // 광고 시작 순간을 100ms 인터벌이 아니라 클래스 변화로 즉시 잡아 그 자리에서 음소거한다
      // (인터벌만 쓰면 최대 100ms 동안 광고 소리가 새어 나온다). ad-interrupting이 ad-showing보다 먼저 붙는다.
      // "실제 음악이 재생 중"일 때만 소리를 낸다. 광고 중·정지 중·로딩 중은 전부 '재생 아님'으로 보고
      // 호스트가 웹뷰 오디오를 통째로 막는다(console-message로 상태 변화만 알린다). 광고 감지의
      // 찰나 지연을 쫓기보다, 음악이 확실히 나오는 순간에만 여는 쪽이 단순하고 새지 않는다.
      window.__playReported = null;
      // 앱 마스터 볼륨을 video에 즉시 반영한다. 100ms 인터벌에만 맡기면 유튜브가 자기 기억 볼륨(보통 100%)을
      // 재생 시작 직후 복원하는 순간과 겹쳐 최대 100ms 동안 원래 볼륨이 새어 나온다(실측: 폴백 전환 시 큰 소리).
      window.__applyVolume = () => {
        const v = document.querySelector('video');
        if (!v || typeof window.__appVolume !== 'number') return;
        const target = Math.min(1, Math.max(0, window.__appVolume / 100));
        if (Math.abs(v.volume - target) > 0.0005) v.volume = target;
      };
      // 유튜브가 볼륨을 바꾸는 즉시(같은 이벤트 턴에) 되돌린다 — 폴링 간격만큼의 누출을 없앤다
      document.addEventListener('volumechange', window.__applyVolume, true);
      window.__reportPlaying = () => {
        const moviePlayer = document.querySelector('#movie_player');
        const v = document.querySelector('video');
        const ad = !!moviePlayer && (moviePlayer.classList.contains('ad-showing') || moviePlayer.classList.contains('ad-interrupting'));
        // 호스트가 웹뷰 음소거를 푸는 신호이므로, 소리를 열기 전에 볼륨부터 맞춘다
        if (!ad) window.__applyVolume();
        const playing = !!v && !ad && !v.paused && v.readyState >= 2 && v.currentTime > 0.2;
        if (window.__playReported === playing) return;
        window.__playReported = playing;
        console.log('__ymp_playing:' + (playing ? 1 : 0));
      };
      window.__muteIfAd = () => {
        const moviePlayer = document.querySelector('#movie_player');
        const v = document.querySelector('video');
        window.__reportPlaying();
        if (!moviePlayer || !v || window.__adEvade === false) return;
        const ad = moviePlayer.classList.contains('ad-showing') || moviePlayer.classList.contains('ad-interrupting');
        if (ad) {
          window.__adActive = true;
          if (!v.muted) v.muted = true;
        }
      };
      // 재생/정지/소스 교체 이벤트에서도 즉시 보고 (인터벌 100ms 사이의 틈을 줄인다)
      document.addEventListener('play', window.__reportPlaying, true);
      document.addEventListener('pause', window.__reportPlaying, true);
      document.addEventListener('playing', window.__reportPlaying, true);
      document.addEventListener('emptied', window.__reportPlaying, true);
      document.addEventListener('loadstart', window.__reportPlaying, true);
      // #movie_player는 dom-ready 시점에 아직 없을 수 있으므로 인터벌에서 생길 때 한 번 붙인다
      window.__installAdObserver = () => {
        if (window.__adObserver) return;
        const moviePlayer = document.querySelector('#movie_player');
        if (!moviePlayer) return;
        window.__adObserver = new MutationObserver(window.__muteIfAd);
        window.__adObserver.observe(moviePlayer, { attributes: true, attributeFilter: ['class'] });
        window.__muteIfAd();
      };
      window.__installAdObserver();
      setInterval(() => {
        window.__installAdObserver();
        const video = document.querySelector('video');
        const adShowing = !!document.querySelector('.ad-showing, .ad-interrupting');
        window.__reportPlaying();
        // __adEvade가 꺼지면(유튜브가 광고 차단을 감지한 뒤) 광고를 평범하게 재생시킨다 —
        // 무음·배속·점프·스킵 클릭이 남아 있으면 계속 감지돼 재생 자체가 막힌다.
        // 사용자 귀에 들어가는 소리는 호스트 오디오 게이트(setAudioMuted)가 계속 막아 준다.
        if (adShowing && video && window.__adEvade !== false) {
          window.__adActive = true;
          if (!video.muted) video.muted = true;
          // duration을 모르는 광고(스트리밍형)도 배속으로 빨리 소진 — 스킵 카운트다운도 같이 줄어든다
          try { if (video.playbackRate !== 16) video.playbackRate = 16; } catch {}
          if (isFinite(video.duration) && video.duration > 0) video.currentTime = video.duration;
        } else if (window.__adActive && video) {
          video.muted = false;
          try { video.playbackRate = 1; } catch {}
          window.__adActive = false;
        }
        // 앱 마스터 볼륨 강제: 워치페이지(유튜브) 자체 볼륨 조작을 덮어써 앱 볼륨으로 통일
        if (!adShowing) window.__applyVolume();
        // 창이 최소화되었거나 다른 창에 가려져 있으면 워치페이지가 자동재생을 시작하지 않는다
        // (실측: video.play()는 성공하지만 페이지 스스로는 시작하지 않아 다음 곡에서 재생이 멈춤).
        // 앱이 재생 중이어야 한다고 보는 동안, 아직 시작되지 않은(앞부분에서 멈춘) 영상만 직접 밀어준다
        // — 사용자가 곡 도중에 멈춘 것을 되살리지 않도록 1.5초 미만일 때만 개입한다.
        if (video && window.__appWantsPlay && video.paused && !adShowing && video.currentTime < 1.5) {
          video.play().catch(() => {});
        }
        // 스킵 버튼: 클래스는 자주 바뀌므로 텍스트/aria-label('건너뛰기'/'Skip')로도 찾는다.
        // 좌표를 __skipRect에 남기면 호스트가 네이티브 입력(sendInputEvent)으로 누른다 — 신뢰된 클릭이라 감지되지 않는다.
        // 페이지 안 click()은 구식 강제 스킵(__adEvade)에서만: 플레이어가 isTrusted가 거짓인 건너뛰기 클릭을 감지한다.
        // 전면 스폰서 카드(인터스티셜)는 .ad-showing 없이 뜰 수 있어 구식 모드에서는 늘 찾던 그대로 둔다.
        const findSkip = adShowing || window.__adEvade !== false;
        const cands = new Set(findSkip ? document.querySelectorAll(
          '.ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern, ' +
          '.ytp-ad-skip-button-slot button, .ytp-ad-skip-button-container button'
        ) : []);
        for (const b of (findSkip ? document.querySelectorAll('#movie_player button, #movie_player [role="button"]') : [])) {
          const label = (b.textContent || '') + (b.getAttribute('aria-label') || '');
          if (label.includes('건너뛰기') || /skip ?ads?/i.test(label) || /^\\s*skip\\s*$/i.test(label)) cands.add(b);
        }
        window.__skipRect = null;
        for (const btn of cands) {
          const r = btn.getBoundingClientRect();
          if (!window.__skipRect && r.width > 0 && r.height > 0) {
            window.__skipRect = { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
          }
          if (window.__adEvade !== false) btn.click();
        }
        // 광고 차단 안내가 떴으면 호스트에 알린다(호스트는 새 게스트 신원으로 다시 연다).
        // 지금의 안내 요소(…-view-model)는 띄울 때만 만들어지고 우리 CSS로 가려져 있으므로 '내용이 있는지'로 본다 —
        // 영상이 뒤에서 계속 재생되는 팝업도 있어(사용자 스크린샷) 재생 여부를 조건으로 두면 놓친다.
        // 옛 요소 이름은 아무 문제가 없어도 숨겨진 채 DOM에 상주하므로(실측: enfInDom=true, enfVisible=false)
        // 예전처럼 화면에 보이고 음악이 재생 중이 아닐 때만 친다. 어느 쪽이든 연속 2회(약 200ms) 유지될 때만 확정한다.
        if (!window.__enforcedReported) {
          const vm = document.querySelector('ytd-enforcement-message-view-model, yt-enforcement-message-view-model');
          const enf = document.querySelector('ytd-enforcement-message-view-renderer, yt-playability-error-supported-renderers');
          const shown = !!(vm && (vm.textContent || '').trim())
            || (!!(enf && enf.getClientRects().length > 0 && enf.offsetParent !== null
              && (enf.textContent || '').match(/광고 차단|ad ?block/i)) && window.__playReported !== true);
          if (shown) {
            window.__enfStreak = (window.__enfStreak || 0) + 1;
            if (window.__enfStreak >= 2) {
              window.__enforcedReported = true;
              console.log('__ymp_enforced:1');
            }
          } else {
            window.__enfStreak = 0;
          }
        }
        const dismiss = document.querySelector('ytd-mealbar-promo-renderer #dismiss-button button, yt-mealbar-promo-renderer #dismiss-button button');
        if (dismiss) dismiss.click();
        const cont = document.querySelector('yt-confirm-dialog-renderer #confirm-button button');
        if (cont) cont.click();
        // 광고 차단 감지 팝업: 재생을 멈추므로 닫기 버튼을 눌러 해제하고, 닫힌 직후 재생 재개
        // 마크업이 자주 바뀌므로 렌더러 이름이 아니라 팝업 텍스트("광고 차단"/"ad blocker")로 찾는다
        let enfDialog = null;
        for (const dlg of (window.__adEvade === false ? [] : document.querySelectorAll('tp-yt-paper-dialog, ytd-popup-container dialog'))) {
          if (dlg.offsetParent === null && dlg.style.display === 'none') continue;
          const text = dlg.textContent || '';
          if (/광고 차단|ad ?block/i.test(text)) { enfDialog = dlg; break; }
        }
        if (enfDialog) {
          const closeBtn = enfDialog.querySelector('#dismiss-button button, #close-button button, [aria-label*="닫기"], [aria-label*="Close"], yt-icon-button#close-button, #dismiss-button');
          if (closeBtn) closeBtn.click();
          window.__enfDismissedAt = Date.now();
        } else if (window.__enfDismissedAt && Date.now() - window.__enfDismissedAt < 5000) {
          if (video && video.paused && !adShowing) video.play();
          if (video && !video.paused) window.__enfDismissedAt = 0;
        }
      }, 100);
    }
    0;
  `).catch(() => {});
}

export function initFallback() {
  // 오디오 출력 자동 복구(main의 resetAudioOutputIfNeeded): 소리가 나는 창을 모두 잠깐 막아야 크로미움의 가짜 출력 대체가 풀린다.
  // 메인 창은 main이 막고, 직접 재생 웹뷰는 여기서 같은 시간 동안 막았다가 게이트 상태대로 되돌린 뒤, 지금 곡을 같은 위치에서
  // 다시 연다 — 장치가 없을 때 만들어진 스트림은 형식 자체가 가짜로 정해져 있어(실측: AuthorizationCompleted … format: FAKE)
  // 음소거를 풀어도 그대로라, 미디어를 다시 열어 장치 형식을 새로 받게 해야 한다(사용자가 '다음 곡'으로 풀던 것과 같은 효과).
  window.winctl.onAudioReset((ms) => {
    audioResetting = true;
    try { fallbackView.setAudioMuted(true); } catch {}
    diag('audio-reset', { ms, fallback: fallbackActive });
    setTimeout(() => {
      audioResetting = false;
      try { fallbackView.setAudioMuted(gateMuted); } catch {}
      reopenCurrentTrack();
    }, ms);
  });
  fallbackView.addEventListener('console-message', onFallbackConsoleMessage);
  fallbackView.addEventListener('dom-ready', onFallbackReady);
}
