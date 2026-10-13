// 오디오 가드 — 유튜브 영상이 재생되는 모든 프레임(메인 창의 임베드 iframe, 직접 재생 웹뷰)에 심는다.
//
// ① 볼륨 상한: HTMLMediaElement.prototype.volume의 setter를 가로채, 유튜브(또는 누구든)가 쓰는 값을
//    앱 볼륨(cap)과 비교해 min(요청값, cap)만 실제로 적용한다. 쓰기 시점에 동기적으로 막으므로
//    "유튜브가 곡 시작 시 자기 저장 볼륨(보통 100%)을 복원 → 앱이 나중에 되돌림" 사이의 누출 틈이 없다.
//    새로 만든 요소는 기본 볼륨이 1.0이라 play() 직전에도 상한을 건다.
// ② 소리 받기: 아래 "소리 받아 두기" — 자동 싱크(음성 인식)가 쓸 16kHz 모노 PCM을 쌓아 둔다.
//    **재생 경로는 절대 Web Audio로 돌리지 않는다**(v1.46.0): 예전 EQ·소리 받기는 createMediaElementSource로 요소를
//    AudioContext에 통과시켰는데, 그러면 요소의 재생 시계가 컨텍스트에 묶여 컨텍스트가 멈추면 곡이 '재생 중'인 채로
//    멈추고(소리 없음), 컨텍스트가 죽으면 정지/재생·다음 곡으로도 풀리지 않았다(실측 — 사용자 신고 "갑자기 소리가 안 나고
//    정지/재생도 안 먹힘"). 한 번 연결한 요소는 떼어 낼 수도 없다. 그래서 EQ를 없애고, 소리 받기는 captureStream()
//    복사본만 쓴다 — 컨텍스트가 멈추거나 죽어도 재생은 그대로(실측).
//
// 초기 상태는 window.__ympAudioInit, 이후 갱신은 window.__ympSetAudio(state).
// state = { cap: 0~1(앱 볼륨의 실제 진폭), capture?: 자동 싱크용 소리 받기 }

(() => {
  if (window.__ympAudio) return;
  // 미리 듣기용 숨은 임베드(analysis-capture.js)는 볼륨 상한·소리 받기 대상이 아니다 — 스피커로 나가지 않고 따로 받는다
  if (/[?&]ymp=analysis\b/.test(location.href)) return;
  // 미리 듣기용 숨은 임베드(analysis-capture.js)는 볼륨 상한·소리 받기 대상이 아니다 — 스피커로 나가지 않고 따로 받는다
  if (/[?&]ymp=analysis\b/.test(location.href)) return;
  const proto = window.HTMLMediaElement && HTMLMediaElement.prototype;
  if (!proto) return;
  const volumeDesc = Object.getOwnPropertyDescriptor(proto, 'volume');
  if (!volumeDesc || !volumeDesc.set) return;
  const nativePlay = proto.play;

  const init = window.__ympAudioInit || {};
  // 상태를 모르면 무음 쪽으로 — 상한을 모른 채 소리를 내는 것보다 안전하다
  let cap = Number.isFinite(init.cap) ? Math.min(1, Math.max(0, init.cap)) : 0;

  const requested = new WeakMap(); // 요소별로 "요청받은" 볼륨 — cap이 다시 오르면 이 값까지 되돌린다
  const elements = new Set();

  const clamp01 = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 1;
  };

  function enforce(el) {
    const want = requested.has(el) ? requested.get(el) : 1;
    const target = Math.min(want, cap);
    if (Math.abs(volumeDesc.get.call(el) - target) > 1e-6) volumeDesc.set.call(el, target);
  }

  function track(el) {
    if (!elements.has(el)) {
      elements.add(el);
      if (capturing) attachCapture(el);
    }
  }

  Object.defineProperty(proto, 'volume', {
    configurable: true,
    enumerable: volumeDesc.enumerable,
    // 유튜브가 읽어 갈 때는 자기가 쓴 값을 돌려준다 — 다르면 계속 다시 쓰려 들 수 있다
    get() { return requested.has(this) ? requested.get(this) : volumeDesc.get.call(this); },
    set(value) {
      requested.set(this, clamp01(value));
      track(this);
      enforce(this);
    },
  });

  proto.play = function (...args) {
    track(this);
    enforce(this); // 새 요소의 기본 볼륨 1.0으로 소리가 나기 전에
    return nativePlay.apply(this, args);
  };

  // play()를 거치지 않는 재생(autoplay 속성 등)에 대한 후속 보정
  document.addEventListener('play', (e) => {
    if (e.target instanceof HTMLMediaElement) {
      track(e.target);
      enforce(e.target);
    }
  }, true);

  // ── 소리 받아 두기(자동 싱크용) ──
  // 켜지면 요소마다 captureStream()으로 소리 복사본을 받아 ScriptProcessor에서 16kHz 모노로 줄여 쌓는다. 복사본은
  // 요소의 볼륨·음소거와 무관한 원래 크기다(실측) — 그래서 **절대 스피커(destination)로 잇지 않는다**: 이어지는 건
  // 출력을 쓰지 않는(늘 0인) ScriptProcessor뿐이다(돌게 하려면 destination에 붙어 있어야 한다). 컨텍스트는 기본
  // 표본율 — 16kHz 컨텍스트는 실측에서 시계가 멈췄다. main이 몇 초마다 __ympCapTake()로 가져간다.
  // 곡이 바뀌면(같은 요소에 새 src) 스트림의 오디오 트랙이 갈리므로 addtrack/removetrack마다 다시 잇는다.
  // 청크: { t: 그 순간 영상 시각(초, 청크 끝 무렵), vid: 영상 id, b64: Int16 PCM }
  let capturing = false;
  let ctx = null;
  let tap = null;
  const capSrc = new Map(); // 요소 → { stream, track, node }
  let captured = [];
  let vidCache = { at: 0, vid: '' };
  const OUT_RATE = 16000;
  // captureStream 복사본은 예전 경로(요소를 그래프에 통과)보다 약 60ms 늦게 도착한다 — 청크 시각을 그만큼 당겨
  // 자동 싱크 결과가 예전과 같게 한다(클릭 신호로 실측: Windows 예전 +27ms·지금 −36ms, 리눅스 예전 ≈0·지금 −44~−93ms)
  const CAPTURE_LAG = 0.06;

  function currentVid() {
    const now = Date.now();
    if (now - vidCache.at < 1000) return vidCache.vid;
    let vid = '';
    try {
      const p = document.getElementById('movie_player');
      const d = p && p.getVideoData && p.getVideoData();
      vid = (d && d.video_id) || '';
    } catch {}
    vidCache = { at: now, vid };
    return vid;
  }

  function ensureTap() {
    if (tap) return tap;
    tap = ctx.createScriptProcessor(4096, 2, 1);
    const ratio = ctx.sampleRate / OUT_RATE;
    tap.onaudioprocess = (e) => {
      if (!capturing) return;
      let el = null;
      for (const x of elements) if (capSrc.has(x) && capSrc.get(x).node && !x.paused) { el = x; break; }
      if (!el) return;
      const player = document.getElementById('movie_player');
      if (player && player.classList.contains('ad-showing')) return; // 광고 소리는 받지 않는다
      const a = e.inputBuffer.getChannelData(0);
      const b = e.inputBuffer.numberOfChannels > 1 ? e.inputBuffer.getChannelData(1) : a;
      const n = Math.floor(a.length / ratio);
      const out = new Int16Array(n);
      for (let k = 0; k < n; k++) {
        const s0 = Math.floor(k * ratio);
        const s1 = Math.min(a.length, Math.floor((k + 1) * ratio));
        let acc = 0;
        for (let i = s0; i < s1; i++) acc += a[i] + b[i];
        const v = acc / (2 * Math.max(1, s1 - s0));
        out[k] = Math.max(-32768, Math.min(32767, Math.round(v * 32767)));
      }
      captured.push({ t: el.currentTime + CAPTURE_LAG, vid: currentVid(), d: out });
      if (captured.length > 1500) captured.splice(0, captured.length - 1500); // 안 가져가면 약 2분치만 유지
    };
    tap.connect(ctx.destination);
    return tap;
  }

  function attachCapture(el) {
    if (!ctx || !tap) return;
    let entry = capSrc.get(el);
    if (!entry) {
      let stream = null;
      try { stream = el.captureStream(); } catch { return; }
      entry = { stream, track: null, node: null };
      capSrc.set(el, entry);
      const sync = () => { if (capSrc.get(el) === entry) syncCaptureTrack(entry); }; // 컨텍스트를 새로 만들었으면 옛 항목은 무시
      stream.addEventListener('addtrack', sync);
      stream.addEventListener('removetrack', sync);
    }
    syncCaptureTrack(entry);
  }

  // 스트림의 지금 오디오 트랙을 탭에 잇는다(트랙이 바뀌었을 때만 다시) — 탭 말고는 아무 데도 잇지 않는다.
  // 새 src를 열면 새 트랙이 **뒤에 더해지고 옛 트랙도 'live'로 남는다**(소리는 없음, 실측) — 그래서 마지막 트랙을 쓴다.
  function syncCaptureTrack(entry) {
    if (!ctx || !tap) return;
    const t = entry.stream.getAudioTracks().filter((x) => x.readyState === 'live').pop() || null;
    if (t === entry.track && entry.node) return;
    if (entry.node) { try { entry.node.disconnect(); } catch {} entry.node = null; }
    entry.track = t;
    if (!t) return;
    try {
      entry.node = ctx.createMediaStreamSource(new MediaStream([t]));
      entry.node.connect(tap);
    } catch { entry.track = null; entry.node = null; }
  }

  function setCapture(on) {
    capturing = !!on;
    if (!capturing) {
      captured = [];
      if (ctx && ctx.state === 'running') ctx.suspend().catch(() => {}); // 받을 게 없으면 쉰다 — 재생과는 무관
      return;
    }
    if (ctx && ctx.state === 'closed') { ctx = null; tap = null; capSrc.clear(); } // 장치 문제 등으로 닫혔으면 새로
    if (!ctx) {
      try { ctx = new AudioContext({ latencyHint: 'playback' }); } catch { ctx = null; return; }
    }
    ensureTap();
    for (const el of elements) attachCapture(el);
    if (ctx.state !== 'running') ctx.resume().catch(() => {});
  }

  // 쌓인 청크를 꺼내 간다(꺼낸 것은 비운다). 같은 영상의 이어지는 청크는 하나로 합쳐 보낸다.
  window.__ympCapTake = () => {
    const list = captured;
    captured = [];
    const merged = [];
    for (const c of list) {
      const last = merged[merged.length - 1];
      const dur = c.d.length / OUT_RATE;
      if (last && last.vid === c.vid && Math.abs(c.t - (last.t + dur)) < 0.25) { last.parts.push(c.d); last.t = c.t; continue; }
      merged.push({ t: c.t, vid: c.vid, parts: [c.d] });
    }
    return {
      rate: OUT_RATE,
      chunks: merged.map((m) => {
        const total = m.parts.reduce((s, p) => s + p.length, 0);
        const all = new Int16Array(total);
        let o = 0;
        for (const p of m.parts) { all.set(p, o); o += p.length; }
        const bytes = new Uint8Array(all.buffer);
        let s = '';
        for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        return { t: m.t, vid: m.vid, b64: btoa(s) };
      }),
    };
  };

  // 앱이 상태를 바꿀 때마다 호출 — 볼륨은 모든 요소에 즉시(동기) 적용된다
  window.__ympSetAudio = (state) => {
    if (!state || typeof state !== 'object') return;
    if (Number.isFinite(state.cap)) cap = Math.min(1, Math.max(0, state.cap));
    if (typeof state.capture === 'boolean' && state.capture !== capturing) setCapture(state.capture);
    for (const el of elements) {
      if (!el.isConnected && el.paused) {
        elements.delete(el);
        const entry = capSrc.get(el);
        if (entry && entry.node) { try { entry.node.disconnect(); } catch {} }
        capSrc.delete(el);
        continue;
      }
      enforce(el);
    }
  };

  window.__ympAudio = { get cap() { return cap; }, version: 1 };
  // 이미 문서에 있던 요소(가드가 늦게 심어진 임베드)도 즉시 상한을 건다
  for (const el of document.querySelectorAll('video, audio')) { track(el); enforce(el); }
})();
