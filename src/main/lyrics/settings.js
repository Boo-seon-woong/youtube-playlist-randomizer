// 플로팅 가사 창·가사 설정: 기본값·정규화·파일 저장(묶어서 쓰기)
const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const L = require('./state');

const LYRICS_SETTINGS_FILE = () => path.join(app.getPath('userData'), 'lyrics-settings.json');

const DEFAULT_LYRICS_SETTINGS = {
  width: 760,
  height: 240,
  backgroundOpacity: 94,
  uiOpacity: 100, // 가사 칩을 제외한 인터페이스(앨범/영상·곡 정보·재생바·컨트롤·상태 문구) 불투명도
  fontSize: 16,
  showProgressBar: true,
  showPlaybackControls: true,
  showPreviousButton: true,
  showPauseButton: true,
  showNextButton: true,
  showVolumeButton: true,
  showLyrics: true, // 오른쪽 가사 영역 (끄면 왼쪽 사각형만 남는다)
  machineTranslate: true, // (구버전 키 — foreignMode로 대체)
  // 한국어 가사가 없는 외국어 가사의 보조 줄: 'pron'(원어+한글 발음) | 'pron+web'·'web'(+웹 번역) | 'off'(원어만)
  // 발음은 일본어만(사전 기반, 즉시). 웹 번역은 Bing/구글 무료 번역(web-translate.js, 곡당 3~6초). 영어는 발음·번역 모두 하지 않는다.
  // (내장 모델 번역 'pron+tr'·'tr'은 없앴다 — 저장된 값은 웹 번역으로 옮긴다)
  foreignMode: 'pron+web',
  foreignModeV: 2, // 기본값을 pron → pron+web으로 바꾼 버전 표시(예전 기본값 그대로 저장된 설정만 1회 옮긴다)
  // 자동 싱크: 싱크 없는 텍스트 가사를 재생되는 소리(음성 인식)에 맞추고, 싱크 가사도 소리로 곡이 맞는지·어긋남을 확인한다
  autoSync: true,
  // 자동 싱크 음성 인식을 외장 그래픽카드(Vulkan)로 — 30초 구간 CPU 7~9초 → 1초 남짓(실측). 게임이 끊기면 끈다
  asrGpu: true,
  showTrackInfo: true,
  // 왼쪽 사각형: 'none' | 'video'(영상 작게 — 음소거 미러 임베드). 앨범 이미지 모드('art')는 없앴다(사용자 지시, 2026-10-13):
  // 임베드로 틀 수 있으면 늘 미니 영상, 임베드가 막힌 곡만 썸네일로 대신한다
  coverMode: 'video',
  // 가사 배경: 'chips'(줄마다 칩) | 'panel'(가사 전체 뒤에 하나로 이어진 반투명 판, 위아래는 흐리게)
  lyricsBackdrop: 'chips',
  videoFit: 'cover', // 영상 맞춤: 'cover'(상하 기준으로 채우고 좌우는 잘림) | 'contain'(전체가 보이도록)
  fontFamily: 'default', // 가사 글꼴 (LYRIC_FONTS 키)
  showStatus: true,
  alwaysOnTop: true,
  clickThrough: false, // 잠금 모드: 창을 눌러도 아래 프로그램(게임 등)으로 클릭이 지나간다
};
const COVER_MODES = ['none', 'video'];
const FOREIGN_MODES = ['pron', 'pron+web', 'web', 'off'];
const LEGACY_FOREIGN_MODES = { 'pron+tr': 'pron+web', tr: 'web' }; // 없앤 내장 모델 번역 → 웹 번역
const VIDEO_FITS = ['cover', 'contain'];
const LYRICS_BACKDROPS = ['chips', 'panel'];
// 가사 글꼴 후보 — 웹폰트(Google Fonts)라 오프라인이면 시스템 글꼴로 대체된다
const LYRIC_FONTS = ['default', 'noto-sans', 'noto-serif', 'nanum-myeongjo', 'gowun-batang', 'gowun-dodum', 'ibm-plex'];


L.settings = { ...DEFAULT_LYRICS_SETTINGS };

// 플로팅 가사 창 크기 범위 — 정규화·테두리 리사이즈가 같이 쓴다(설정 슬라이더 min/max도 이 값과 맞춘다)
const LYRICS_MIN_W = 120, LYRICS_MAX_W = 3840, LYRICS_MIN_H = 60, LYRICS_MAX_H = 2160;

function normalizeLyricsSettings(value) {
  const source = value && typeof value === 'object' ? value : {};
  const number = (key, min, max) => {
    const parsed = Number(source[key]);
    return Number.isFinite(parsed) ? Math.min(max, Math.max(min, Math.round(parsed))) : DEFAULT_LYRICS_SETTINGS[key];
  };
  const boolean = (key) => source[key] == null ? DEFAULT_LYRICS_SETTINGS[key] : !!source[key];
  // 구버전 설정의 showAlbumArt(true/false) → coverMode, 없앤 'art'(앨범 이미지)는 'video'로
  const foreignMode = LEGACY_FOREIGN_MODES[source.foreignMode] || source.foreignMode;
  const coverMode = COVER_MODES.includes(source.coverMode) ? source.coverMode
    : source.coverMode === 'art' ? 'video'
      : source.showAlbumArt === false ? 'none' : DEFAULT_LYRICS_SETTINGS.coverMode;
  return {
    width: number('width', LYRICS_MIN_W, LYRICS_MAX_W),
    height: number('height', LYRICS_MIN_H, LYRICS_MAX_H),
    backgroundOpacity: number('backgroundOpacity', 0, 100),
    uiOpacity: number('uiOpacity', 0, 100),
    fontSize: number('fontSize', 10, 48),
    showProgressBar: boolean('showProgressBar'),
    showPlaybackControls: boolean('showPlaybackControls'),
    showPreviousButton: boolean('showPreviousButton'),
    showPauseButton: boolean('showPauseButton'),
    showNextButton: boolean('showNextButton'),
    showVolumeButton: boolean('showVolumeButton'),
    showLyrics: boolean('showLyrics'),
    machineTranslate: boolean('machineTranslate'),
    // 사용자가 웹 번역 품질을 확인하고 "번역 없는 가사에는 웹 번역을 더한다"로 정했다(2026-10-04) — 예전 기본값 'pron'을
    // 그대로 갖고 있던 설정은 한 번 pron+web으로 옮긴다(직접 고른 다른 값은 그대로)
    foreignMode: source.foreignModeV !== 2 && (foreignMode == null || foreignMode === 'pron') ? 'pron+web'
      : FOREIGN_MODES.includes(foreignMode) ? foreignMode : DEFAULT_LYRICS_SETTINGS.foreignMode,
    foreignModeV: 2,
    autoSync: boolean('autoSync'),
    asrGpu: boolean('asrGpu'),
    showTrackInfo: boolean('showTrackInfo'),
    coverMode,
    lyricsBackdrop: LYRICS_BACKDROPS.includes(source.lyricsBackdrop) ? source.lyricsBackdrop : DEFAULT_LYRICS_SETTINGS.lyricsBackdrop,
    videoFit: VIDEO_FITS.includes(source.videoFit) ? source.videoFit : DEFAULT_LYRICS_SETTINGS.videoFit,
    fontFamily: LYRIC_FONTS.includes(source.fontFamily) ? source.fontFamily : DEFAULT_LYRICS_SETTINGS.fontFamily,
    showStatus: boolean('showStatus'),
    alwaysOnTop: boolean('alwaysOnTop'),
    clickThrough: boolean('clickThrough'),
  };
}

function loadLyricsSettings() {
  try {
    return normalizeLyricsSettings(JSON.parse(fs.readFileSync(LYRICS_SETTINGS_FILE(), 'utf8')));
  } catch {
    return { ...DEFAULT_LYRICS_SETTINGS };
  }
}

// 크기 슬라이더를 드래그하면 값이 초당 수십 번 바뀌므로 디스크 쓰기는 묶어서 한 번만 한다
let lyricsSettingsWriteTimer = null;

function writeLyricsSettings() {
  clearTimeout(lyricsSettingsWriteTimer);
  lyricsSettingsWriteTimer = null;
  fs.mkdirSync(path.dirname(LYRICS_SETTINGS_FILE()), { recursive: true });
  fs.writeFileSync(LYRICS_SETTINGS_FILE(), JSON.stringify(L.settings, null, 2));
}

function saveLyricsSettings() {
  clearTimeout(lyricsSettingsWriteTimer);
  lyricsSettingsWriteTimer = setTimeout(writeLyricsSettings, 250);
}

// 종료 직전: 묶어 둔 쓰기가 남았으면 바로 쓴다
function flushLyricsSettings() {
  if (lyricsSettingsWriteTimer) writeLyricsSettings();
}

module.exports = { DEFAULT_LYRICS_SETTINGS, LYRICS_MIN_W, LYRICS_MAX_W, LYRICS_MIN_H, LYRICS_MAX_H, normalizeLyricsSettings, loadLyricsSettings, saveLyricsSettings, flushLyricsSettings };
