// 재생목록(들) → 대기열: 첫 페이지로 즉시 재생 + 나머지 백그라운드 이어받기, 폴더 재생, 내 편집(미러) 적용
import { emit } from './events.js';
import { shuffleArray } from './util.js';
import { titleCache, durationCache } from './tracks.js';
import { player, playerReady, placeholder, setPendingPlay } from './player.js';
import { queue, queueIndex, insertIntoQueue, setQueue, setQueueIndex, playCurrent, fetchMissingTitles } from './queue.js';
import { playlists, allPlaylistRefs, trackSource, dropRemoved, addedTail, withHead, fetchFirstPage, isLocalOnly } from './playlists.js';
import { accountPlaylists } from './account.js';
import { showToast } from '../ui/toast.js';

export let activeListId = null;
export let activePlaylistName = ''; // 추천 패널 표시용
export let activePlaylistThumb = ''; // 최근 재생(홈) 표지용 — 보관함에 없는 재생목록도
export let activeSources = []; // 지금 대기열을 만든 재생목록들(폴더 재생이면 여럿)
export let activeFolder = null; // 폴더 재생 중이면 그 폴더
let loadToken = 0;

// 링크 없는 재생목록에 유튜브 재생목록을 합쳐 키가 바뀐 경우 — 재생 중인 표시·곡 출처를 새 키로 옮긴다('playlist:relinked', recent.js가 부른다)
export function renameSource(oldId, newId) {
  if (activeListId === oldId) activeListId = newId;
  activeSources = activeSources.map((id) => (id === oldId ? newId : id));
  for (const [vid, src] of trackSource) if (src === oldId) trackSource.set(vid, newId);
}

// preset: 곡 구성 화면에서 넘어온 경우 — items(이미 받아둔 곡, 있으면 재수집 생략), cont(아직 덜 받았으면 이어받을 자리), startId(이 곡부터)
export function playPlaylist(listId, shuffle, preset = {}) {
  const ref = allPlaylistRefs().find((p) => p.listId === listId)
    || accountPlaylists.find((p) => p.listId === listId);
  return playSources([listId], shuffle, preset, { activeId: listId, name: (ref && ref.name) || preset.name || '', thumb: (ref && ref.thumb) || preset.thumb || '' });
}

// 폴더 재생 — 폴더 안(하위 폴더까지)의 재생목록 전부를 한 대기열로. 셔플이면 전체를 섞는다.
export function playFolder(folder, shuffle) {
  const listIds = [...new Set(allPlaylistRefs(folder.items).map((p) => p.listId).filter(Boolean))];
  if (!listIds.length) {
    showToast('폴더에 재생목록이 없습니다');
    return;
  }
  return playSources(listIds, shuffle, {}, { activeId: null, name: folder.name, folder });
}

// info: { activeId(단일 재생목록이면 그 id), name(추천 패널 표시용), folder(폴더 재생이면 그 폴더) }
export async function playSources(listIds, shuffle, preset, info) {
  // 빈 재생목록이면 듣던 대기열·재생 중 표시를 건드리지 않는다
  if (listIds.length === 1 && isLocalOnly(listIds[0]) && !addedTail(listIds[0], new Set()).length) {
    showToast('빈 재생목록입니다 — 검색에서 곡을 찾아 "재생목록에 추가"로 담으세요');
    return;
  }
  if (!playerReady) {
    setPendingPlay({ listIds, shuffle, preset, info });
    placeholder.textContent = '플레이어 준비 중… 준비되면 자동으로 재생됩니다';
    return;
  }
  activeListId = info.activeId;
  activeSources = listIds.slice();
  activeFolder = info.folder || null;
  activePlaylistName = info.name || '';
  activePlaylistThumb = info.thumb || '';
  emit('show-player'); // 재생을 누른 순간 중앙은 곡 구성 대신 영상
  placeholder.hidden = true;
  const token = ++loadToken;
  emit('library');
  emit('queue:status', '불러오는 중…');
  emit('sources'); // 추천 패널이 열려 있으면 새 재생목록 기준으로 갱신

  // 재생목록마다 첫 페이지(~100곡, 제목/아티스트 포함)만 동시에 받는 즉시 재생을 시작하고,
  // 나머지는 continuation을 백그라운드로 따라가며 대기열에 이어 붙인다 (전곡 완료를 기다리지 않음)
  let firsts;
  if (preset.items) {
    firsts = [{ items: preset.items, cont: preset.cont || null }]; // 곡 구성 화면이 이미 받아둔 곡부터
  } else {
    firsts = await Promise.all(listIds.map((id) => fetchFirstPage(id).catch(() => null)));
  }
  if (token !== loadToken) return;

  const remember = (it) => {
    if (it.title) titleCache.set(it.id, { title: it.title, author: it.author || '' });
    if (it.seconds) durationCache.set(it.id, it.seconds);
  };
  const sources = listIds.map((listId, i) => ({ listId, first: firsts[i] && { ...firsts[i], items: preset.items ? firsts[i].items : withHead(listId, dropRemoved(listId, firsts[i].items)) } }))
    .filter((src) => src.first && (src.first.items.length > 0 || addedTail(src.listId, new Set()).length > 0));
  trackSource.clear();
  if (sources.length > 0) {
    setQueue([]);
    for (const src of sources) {
      // 원본이 첫 페이지뿐이면 더한 곡까지 바로 붙인다(재생목록 대부분이 100곡 이하)
      const items = src.first.cont ? src.first.items : [...src.first.items, ...addedTail(src.listId, new Set(src.first.items.map((it) => it.id)))];
      src.tailDone = !src.first.cont;
      src.seen = new Set(items.map((it) => it.id));
      items.forEach(remember);
      for (const it of items) trackSource.set(it.id, src.listId);
      queue.push(...items.map((it) => it.id));
      src.firstId = items[0].id;
      src.lastId = items[items.length - 1].id;
      src.total = items.length;
      src.cont = src.first.cont;
    }
    if (shuffle) shuffleArray(queue);
    setQueueIndex(0);
    if (preset.startId) setQueueIndex(Math.max(0, queue.indexOf(preset.startId))); // 곡 구성에서 고른 곡부터
    emit('queue');
    playCurrent();

    // 백그라운드 이어받기: 도착하는 대로 추가. 셔플 중이면 아직 안 들은 구간에 무작위 삽입,
    // 아니면 그 재생목록의 마지막 곡 뒤에(폴더 재생에서 재생목록 순서를 지킨다).
    let total = queue.length;
    // 폴더 재생에서 첫 페이지를 못 받은 재생목록은 한 번 더 받아 끼운다(동시 요청 중 하나가 일시적으로 실패한 적이 있다)
    for (const listId of listIds) {
      if (sources.some((src) => src.listId === listId)) continue;
      let retry = null;
      try { retry = await fetchFirstPage(listId); } catch {}
      if (token !== loadToken) return;
      if (!retry || !retry.items.length) continue;
      retry.items = withHead(listId, dropRemoved(listId, retry.items));
      if (!retry.items.length) continue;
      retry.items.forEach(remember);
      for (const it of retry.items) {
        trackSource.set(it.id, listId);
        if (shuffle) queue.splice(queueIndex + 1 + Math.floor(Math.random() * (queue.length - queueIndex)), 0, it.id);
        else queue.push(it.id);
      }
      const retrySrc = { listId, firstId: retry.items[0].id, lastId: retry.items[retry.items.length - 1].id, total: retry.items.length, cont: retry.cont, seen: new Set(retry.items.map((it) => it.id)), tailDone: !retry.cont };
      if (!retry.cont) {
        for (const it of addedTail(listId, retrySrc.seen)) {
          remember(it);
          trackSource.set(it.id, listId);
          queue.push(it.id);
          retrySrc.total += 1;
          total += 1;
        }
      }
      sources.push(retrySrc);
      total += retry.items.length;
      emit('queue');
    }
    for (const src of sources) {
      let guard = 50; // 무한 루프 방지 (재생목록당 최대 ~5000곡)
      while (src.cont && guard-- > 0) {
        emit('queue:status', `${total}곡 불러오는 중…`);
        let more = null;
        try {
          more = await window.playlist.fetchMore(src.cont);
        } catch {}
        if (token !== loadToken) return; // 다른 재생목록이 시작됨 → 이어받기 중단
        if (!more) break;
        const pageItems = dropRemoved(src.listId, more.items);
        // 마지막 페이지면 더한 곡을 끝에 붙인다
        if (!more.cont) for (const it of pageItems) src.seen.add(it.id);
        const batch = more.cont ? pageItems : [...pageItems, ...addedTail(src.listId, src.seen)];
        if (!more.cont) src.tailDone = true;
        for (const it of batch) {
          remember(it);
          src.seen.add(it.id);
          trackSource.set(it.id, src.listId);
          if (shuffle) {
            const pos = queueIndex + 1 + Math.floor(Math.random() * (queue.length - queueIndex));
            queue.splice(pos, 0, it.id);
          } else {
            const at = sources.length > 1 ? queue.lastIndexOf(src.lastId) : -1;
            if (at >= 0) insertIntoQueue(at + 1, it.id); // 지금 곡보다 앞이면 재생 위치도 함께 민다
            else queue.push(it.id);
            src.lastId = it.id;
          }
        }
        src.total += batch.length;
        total += batch.length;
        emit('queue');
        src.cont = more.cont;
      }
      // 이어받기가 도중에 실패했어도 내가 더한 곡은 붙인다(예전엔 마지막 페이지를 받아야만 붙었다)
      if (!src.tailDone) {
        src.tailDone = true;
        const tail = addedTail(src.listId, src.seen);
        for (const it of tail) {
          remember(it);
          src.seen.add(it.id);
          trackSource.set(it.id, src.listId);
          if (shuffle) queue.splice(queueIndex + 1 + Math.floor(Math.random() * (queue.length - queueIndex)), 0, it.id);
          else queue.push(it.id);
        }
        if (tail.length) { src.total += tail.length; total += tail.length; emit('queue'); }
      }
    }
    if (token !== loadToken) return;

    // 전곡 확보 후 사이드바 썸네일/곡 수 최신화 (계정 재생목록 포함)
    let metaChanged = false;
    for (const src of sources) {
      for (const p of [...allPlaylistRefs(), ...accountPlaylists]) {
        if (p.listId === src.listId && !isLocalOnly(p) && (p.thumb !== src.firstId || p.count !== src.total)) {
          p.thumb = src.firstId;
          p.count = src.total;
          metaChanged = true;
        }
      }
    }
    if (metaChanged) {
      window.store.save(playlists);
      emit('library');
    }
  } else if (listIds.length === 1) {
    // 수집 실패 시 예비 경로: iframe 재생목록에서 ID 수집 (최대 200곡)
    player.cuePlaylist({ list: listIds[0] });
    captureQueue(token, shuffle, 20);
  } else {
    emit('queue:status', '');
    showToast('재생목록을 불러오지 못했습니다');
  }
}

// cuePlaylist 후 곡 ID 목록이 채워질 때까지 기다렸다가 자체 대기열로 가져온다
function captureQueue(token, shuffle, retries) {
  if (token !== loadToken) return;
  const ids = player.getPlaylist();
  if (!ids || ids.length === 0) {
    if (retries > 0) setTimeout(() => captureQueue(token, shuffle, retries - 1), 400);
    return;
  }
  setQueue(ids.slice());
  if (shuffle) shuffleArray(queue);
  setQueueIndex(0);
  emit('queue');
  fetchMissingTitles();
  playCurrent();
}
