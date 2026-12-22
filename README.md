# COMPOSER AI

전문 악보 사보, 혼합형 생성형 AI, 통합 음악 제작 Studio를 목표로 하는 웹 작곡 플랫폼입니다.
기획서 1.0만을 기준으로 처음부터 새로 개발하며, 기존 2.0·3.0 코드는 사용하지 않습니다.

## 현재 상태

| 단계 | 내용 | 상태 |
|---|---|---|
| M0 | 개발 환경, 요구사항 추적표 | 완료 |
| M1 | Score Model (데이터·시간축·편집 명령·Undo·저장 형식) | 완료 |
| M1.5 | 렌더러 비교, 기본 MusicXML 내보내기 | 완료 ([보고서](docs/renderer-spike.md)). 라이선스 결정으로 OSMD 채택 |
| M2 | 기본 작곡 웹앱 (화면·입력·재생·저장·내보내기) | 완료: 8.3 체크리스트 10/10 자동 시험 통과 (데스크톱 Chromium) |
| M3-a | 리듬 표기: 붙임줄·마디선 자동 분할·재마디화·잇단음표·겹점·성부 2~4·수동 빔·쉼표 숨기기 | 완료 (브랜치 `claude/m3-notation`). 자동 시험 15/15 통과 ([지원표](docs/notation-support.md)) |
| M3-b | 표현 기호: 아티큘레이션·장식음·페르마타·이음줄·셈여림·헤어핀·글자·페달·옥타브 선·도돌이표·번호 괄호·Segno·Coda·D.C./D.S./Fine | 완료 (같은 브랜치). 자동 시험 16/16 통과. 재생 반영은 M5 |
| M4 (진행 중) | 파일 호환: MusicXML·MXL·MIDI 가져오기(손실 보고서), MXL·PDF·PNG 내보내기. 작품 관리: 폴더·태그·휴지통·버전 기록·전체 백업 | 템플릿 5종·예제 3곡. 자동 시험 24/24. MuseScore 왕복 시험 33개 통과(3.2.3, 4.7.0 testing 빌드). 정식판·데스크톱 화면·실기기 확인은 남음 |
| M5 (진행 중) | 악기별 샘플 음원(26개 악기, CC0·MIT), 필요한 음만 불러오기 | 셈여림·헤어핀·아티큘레이션·페르마타·도돌이표 재생 반영. 재생 제어(일시정지·구간 반복·메트로놈). 파트 믹서. WAV 내보내기. 자동 시험 29/29. 장식음·페달 재생. 긴 음 처리와 실기기 청취는 남음 |
| M3-c | 편성·레이아웃: 악기 27종(음높이 없는 타악기 5종 포함)·총보 순서·합창 SATB·파트 순서·이름, 계열별 꺾쇠, 실음/기보음 보기, 줄바꿈, 음표 간격 | 완료 (같은 브랜치). 자동 시험 19/19. 기호 겹침 자동 측정 0건(시험 악보 10종). 120마디 다시 그리기 중앙값 204~339ms, 첫 편집 338~406ms(헤드리스 Chromium, 목표 300ms 부분 충족). 페이지 나눔은 M4 PDF에서 |

웹앱에서 악보를 만들고, 입력·편집·재생·저장·내보내기를 할 수 있습니다.
작품은 이 브라우저의 저장소(IndexedDB)에만 저장되며 서버로 보내지 않습니다.
재생 소리는 악기별 샘플 음원이며, 불러오지 못하면 합성음으로 대신합니다. AI, Studio, 커뮤니티는 아직 없습니다.
실제 iPhone Safari에서는 아직 시험하지 않았습니다.

- 설계: [docs/score-model.md](docs/score-model.md)
- 요구사항 진행: [docs/requirements-trace.md](docs/requirements-trace.md)
- 라이선스 정책: [docs/licenses.md](docs/licenses.md)
- 단계별 구현계획 (M3~M9): [docs/implementation-plan.md](docs/implementation-plan.md)

## 실행

Node.js 22 이상과 pnpm 10이 필요합니다.

```bash
pnpm install
pnpm test        # 단위·속성 테스트
pnpm typecheck   # 타입 검사
scripts/validate-musicxml.sh   # MusicXML 4.1 XSD 검증 (xmllint·네트워크 필요)
pnpm license-check   # 배포물 라이선스 점검
pnpm --filter @composer-ai/web dev   # 웹앱 개발 서버 (http://localhost:5173)
pnpm build           # 웹앱 빌드 → apps/web/dist
```

8.3 체크리스트 자동 시험에는 Playwright(전역 설치)와 Chromium, xmllint가 필요합니다.

```bash
pnpm e2e   # 결과: docs/m2-e2e/results.json, 스크린숏
node apps/web/e2e/perf.cjs 120 8   # 큰 악보 다시 그리기 시간 (빌드 후)
```

키보드: N 입력 모드 · A–G 음 · Shift+A–G 화음 · 2–7 음길이(32분~온음표) · . 점 · Shift+. 겹점 · Shift+2~7 잇단음표 · 0 쉼표 · T 붙임줄 · S 이음줄 · Alt+1~4 성부 · Alt+Shift+1~4 성부로 옮기기 · ↑↓ 반음 · Ctrl+↑↓ 옥타브 · +/−/= 임시표 · Delete 삭제 · Shift+클릭 범위 선택 · Ctrl+A 성부 전체 · Ctrl+Z/Y · Ctrl+S · Space 재생

렌더러 비교를 다시 실행하려면 Playwright와 Chromium이 필요합니다.

```bash
pnpm --filter @composer-ai/renderer-spike build
cd apps/renderer-spike && node run-spike.mjs results 3
```

## 저장소 구조

```
packages/score-model   악보 데이터 모델 (UI 비의존)
packages/io            MusicXML·MXL·MIDI 가져오기·내보내기, 표준 테스트 악보
packages/editor        편집 동작 → Score Model 명령 변환 (UI 비의존)
packages/audio         재생 일정 계산, Web Audio 재생기, 샘플러 (음원은 apps/web/public/samples)
apps/web               웹앱 (React + Vite + OSMD)
apps/renderer-spike    렌더러 비교 하네스 (VexFlow·OSMD·Verovio)
docs/                  설계서·추적표·예시 데이터
scripts/               예시 데이터 생성, XSD 검증, 라이선스 점검 스크립트
```
