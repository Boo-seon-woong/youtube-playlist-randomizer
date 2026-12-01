// userData의 JSON 파일: 저장한 재생목록(playlists.json)·제목 캐시(titles.json)·디자인/사운드 설정(settings.json)
const { app, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');
const { localListIds, addedLists } = require('../lib/lyrics-store');
const L = require('./lyrics/state');

const STORE_FILE = () => path.join(app.getPath('userData'), 'playlists.json');
const TITLE_CACHE_FILE = () => path.join(app.getPath('userData'), 'titles.json');
const SETTINGS_FILE = () => path.join(app.getPath('userData'), 'settings.json'); // 디자인 설정 (테마 색)

function loadPlaylists() {
  try {
    return JSON.parse(fs.readFileSync(STORE_FILE(), 'utf8'));
  } catch {
    return [];
  }
}

function savePlaylists(playlists) {
  fs.mkdirSync(path.dirname(STORE_FILE()), { recursive: true });
  fs.writeFileSync(STORE_FILE(), JSON.stringify(playlists, null, 2));
}

function registerIpc() {
  ipcMain.handle('playlists:load', () => loadPlaylists());
  ipcMain.handle('playlists:save', (_event, playlists) => {
    savePlaylists(playlists);
    if (L.store) {
      L.store.setLocalLists(localListIds(playlists)); // 지운 재생목록의 곡 가사는 정리된다
      L.store.setAddedLists(addedLists(playlists)); // 내 편집으로 더한 곡도 가사 저장 대상
    }
  });
  // 디자인 설정: 렌더러 localStorage는 서버 포트가 매번 바뀌어(오리진 변경) 유지되지 않으므로 파일로 저장
  ipcMain.handle('settings:load', () => {
    try {
      return JSON.parse(fs.readFileSync(SETTINGS_FILE(), 'utf8'));
    } catch {
      return null;
    }
  });
  ipcMain.handle('settings:save', (_event, settings) => {
    fs.mkdirSync(path.dirname(SETTINGS_FILE()), { recursive: true });
    fs.writeFileSync(SETTINGS_FILE(), JSON.stringify(settings, null, 2));
  });
}

module.exports = { STORE_FILE, TITLE_CACHE_FILE, SETTINGS_FILE, loadPlaylists, savePlaylists, registerIpc };
