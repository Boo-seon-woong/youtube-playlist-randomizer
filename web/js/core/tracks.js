// 곡 정보 캐시 — 재생목록 수집·검색·oEmbed로 알게 된 제목/아티스트와 길이
export const titleCache = new Map(); // videoId -> {title, author} | null
export const durationCache = new Map(); // videoId -> 재생목록에 표시된 길이(초) — 다음 곡 가사 미리 찾기에 쓴다

export function cacheTitles(items) {
  for (const it of items) {
    if (it.title) titleCache.set(it.id, { title: it.title, author: it.author || '' });
    if (it.seconds) durationCache.set(it.id, it.seconds);
  }
}
