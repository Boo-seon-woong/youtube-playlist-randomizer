// "https://www.youtube.com/playlist?list=PL..." / "watch?v=...&list=PL..." / raw ID
export function extractListId(url) {
  const match = url.match(/[?&]list=([\w-]+)/);
  if (match) return match[1];
  if (/^[\w-]{13,}$/.test(url.trim())) return url.trim();
  return null;
}

export function shuffleArray(array) {
  for (let i = array.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [array[i], array[j]] = [array[j], array[i]];
  }
}
