// 유튜브 음악 카드(곡명·가수) + 설명란 — 앱이 findLyricsCandidates에 넘기는 것과 같은 정보 (run-playlists.js --v2와 같은 방식)
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
let cfgPromise = null;
function cfg() {
  if (!cfgPromise) cfgPromise = fetch('https://www.youtube.com/?hl=ko', { headers: { 'User-Agent': UA, 'Accept-Language': 'ko' } })
    .then((r) => r.text()).then((h) => ({ key: h.match(/"INNERTUBE_API_KEY":"([^"]+)"/)[1], ver: h.match(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/)[1] }));
  return cfgPromise;
}
async function musicCard(videoId) {
  try {
    const c = await cfg();
    const res = await fetch(`https://www.youtube.com/youtubei/v1/next?key=${c.key}&prettyPrint=false`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': UA },
      body: JSON.stringify({ context: { client: { clientName: 'WEB', clientVersion: c.ver, hl: 'ko' } }, videoId }),
    });
    const data = await res.json();
    const text = (x) => (x && (x.content || x.simpleText || (x.runs || []).map((r) => r.text).join(''))) || '';
    let info = null;
    let description = '';
    (function walk(node) {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) return node.forEach(walk);
      if (node.attributedDescription && !description) description = text(node.attributedDescription);
      const vm = node.videoAttributeViewModel;
      if (vm && vm.title && !info) info = { title: text(vm.title) || String(vm.title), artist: text(vm.subtitle) || String(vm.subtitle || '') };
      for (const v of Object.values(node)) walk(v);
    })(data);
    return { title: info ? info.title : '', artist: info ? info.artist : '', description };
  } catch { return null; }
}
module.exports = { musicCard };
