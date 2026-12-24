# 빌드 및 패키징

## 개발 환경에서 실행

```bash
npm install
npm start        # 내부적으로 electron . --no-sandbox
```

- Node.js 20+ 필요. WSL2에서는 WSLg로 창이 표시됩니다 (root 실행 때문에 `--no-sandbox` 사용).
- Linux/WSLg에서는 GPU 합성 버그 방지를 위해 하드웨어 가속이 자동으로 비활성화됩니다
  (Windows 네이티브에서는 가속 사용).
- 진입점은 `src/main/index.js`(package.json `main`). 소스 배치: `src/main/`(메인 프로세스, 역할별 모듈),
  `src/lib/`(Electron 비의존 순수 Node 모듈), `src/worker/lyrics-worker.js`(가사 워커), `src/inject/`(유튜브 프레임에 심는 코드),
  `src/preload.js`, `src/paths.js`(루트 기준 경로 — web/·models/·asr/), `web/`(로컬 서버가 제공하는 화면 — `web/js/`는 번들러 없는
  ES 모듈). 자세한 구조는 [ARCHITECTURE.md](ARCHITECTURE.md) "구성 파일".
- v2.0.0 구조 개편 이전 코드(평평한 저장소, v1.48.0)는 `legacy/v1.48.0` 브랜치에 있습니다.

## 단위 시험

```bash
node --test test/fallback-session.test.js test/ad-netprune.test.js test/lyrics-store.test.js test/delta-parse.test.js test/youtube-catalog.test.js test/lyrics-queries.test.js
```

- `node --test test/`로 돌리지 마세요 — `test/lyrics-eval/`의 측정 스크립트(실제 가사 출처에 요청)까지 실행됩니다.
- 가사 검색·싱크 측정 도구는 `test/lyrics-eval/`(`eval-store.js` = 사용자 PC에 저장된 들은 글자로 채점, `eval-align.js`,
  `http-cache.js` = 응답 캐시로 같은 입력 반복, `yt-card.js`, `eval-lyrics.js`). 네트워크를 쓰므로 필요할 때만.

## Windows 실행 파일 만들기

```bash
npm run package:win
# → dist/YouTube Music Player-win32-x64/YouTube Music Player.exe
# node_modules는 지우면 안 된다 — 런타임 의존성 kuromoji(일본어 발음 사전)가 들어있다.
# (v2.0.0에서 내장 번역 엔진 node-llama-cpp와 번역 모델을 없앴다 — 번역은 웹 번역뿐. package:win은 남아 있는 models/*.gguf도 뺀다.)
# electron-packager --prune이 devDependencies를 알아서 뺀다. 테스트 파일만 정리:
APP="dist/YouTube Music Player-win32-x64/resources/app/node_modules"
rm -rf "$APP/kuromoji/test" "$APP/kuromoji/demo"
# 동봉 파일(gitignore — 저장소에는 없다, 없으면 그 기능만 꺼진다):
#   models/ggml-small-q8_0.bin(264MB, 자동 싱크 음성 인식) — https://huggingface.co/ggerganov/whisper.cpp
#   (그래픽카드용 ggml-large-v3-turbo-q5_0.bin 574MB는 동봉하지 않는다 — 앱이 처음 쓸 때 userData/models로 받는다)
#   asr/win-x64 — whisper.cpp b5130 whisper-bin-x64.zip의 Release/에서 whisper-cli.exe, whisper.dll, ggml*.dll
#   asr/win-x64-vk(그래픽카드 판) — CrispASR v0.8.41 crispasr-windows-x86_64-vulkan.zip의 crispasr.exe·crispasr.dll·ggml*.dll(+LICENSE)
#   (asr/linux-x64는 개발용 — package:win이 뺀다)
```

만들어진 폴더를 통째로 Windows 쪽에 복사하면 `YouTube Music Player.exe` 더블클릭으로 실행됩니다.

## exe 아이콘 넣기 (WSL, wine 불필요)

Linux에서 electron-packager는 exe 아이콘을 넣지 못하므로, Windows용 `rcedit`를
WSL interop으로 실행해 넣습니다:

```
rcedit-x64.exe "...\YouTube Music Player.exe" --set-icon icon.ico
```

- `icon.ico` / `icon.png`는 저장소 루트에 포함되어 있습니다.
- interop에서 cmd 따옴표가 깨지기 쉬우므로 `.bat` 파일로 감싸 실행하는 것이 안전합니다.
- 아이콘 교체 후 탐색기·검색에 옛 아이콘이 보이면 Windows 아이콘 캐시 때문입니다.
  앱을 새 파일로 재배포하면 다시 인덱싱됩니다.

## GitHub Release 배포 (일반 사용자용 다운로드)

일반 사용자는 저장소를 클론하지 않고 Releases의 ZIP만 받도록 안내합니다 (README 최상단).

1. 위 절차로 패키징 + 테스트 파일 정리 + exe 아이콘 적용.
2. 패키징 폴더를 `YouTube Music Player/` 이름으로 zip:
   `zip -r9 YouTube-Music-Player-windows-x64.zip "YouTube Music Player"`
3. GitHub Release(태그 `vX.Y.Z`)를 만들고 ZIP을 자산으로 업로드.
   - **자산 파일명은 버전 없이 `YouTube-Music-Player-windows-x64.zip`으로 고정**합니다 —
     README의 원클릭 링크가 `releases/latest/download/<이 파일명>`을 가리키므로,
     이름을 유지해야 새 버전을 올릴 때마다 링크가 자동으로 최신을 가리킵니다.

동작 원리와 유튜브 관련 기술 제약은 [ARCHITECTURE.md](ARCHITECTURE.md)를 참고하세요.
