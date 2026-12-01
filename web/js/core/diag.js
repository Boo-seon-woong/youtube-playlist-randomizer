// 소리 끊김 진단 기록(main이 userData/audio-diag.log에 시각과 함께 남긴다 — chromium-audio.log와 맞춰 본다)
export function diag(kind, data) {
  try { window.winctl.diag(kind, data); } catch {}
}
