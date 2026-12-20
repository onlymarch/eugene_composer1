# COMPOSER AI

전문 악보 사보, 혼합형 생성형 AI, 통합 음악 제작 Studio를 목표로 하는 웹 작곡 플랫폼입니다.
기획서 1.0만을 기준으로 처음부터 새로 개발하며, 기존 2.0·3.0 코드는 사용하지 않습니다.

## 현재 상태

| 단계 | 내용 | 상태 |
|---|---|---|
| M0 | 개발 환경, 요구사항 추적표 | 완료 |
| M1 | Score Model (데이터·시간축·편집 명령·Undo·저장 형식) | 완료 |
| M1.5 | 렌더러 비교, 기본 MusicXML 내보내기 | 완료: Verovio 권장 ([보고서](docs/renderer-spike.md)) |
| M2 | 기본 작곡 웹앱 (화면·입력·재생·내보내기) | 예정 |

아직 화면이 있는 앱은 없습니다. 현재 버전은 악보 데이터 엔진만 제공합니다.

- 설계: [docs/score-model.md](docs/score-model.md)
- 요구사항 진행: [docs/requirements-trace.md](docs/requirements-trace.md)

## 실행

Node.js 22 이상과 pnpm 10이 필요합니다.

```bash
pnpm install
pnpm test        # 단위·속성 테스트
pnpm typecheck   # 타입 검사
scripts/validate-musicxml.sh   # MusicXML 4.1 XSD 검증 (xmllint·네트워크 필요)
```

렌더러 비교를 다시 실행하려면 Playwright와 Chromium이 필요합니다.

```bash
pnpm --filter @composer-ai/renderer-spike build
cd apps/renderer-spike && node run-spike.mjs results 3
```

## 저장소 구조

```
packages/score-model   악보 데이터 모델 (UI 비의존)
packages/io            MusicXML 내보내기, 표준 테스트 악보
apps/renderer-spike    렌더러 비교 하네스 (VexFlow·OSMD·Verovio)
docs/                  설계서·추적표·예시 데이터
scripts/               예시 데이터 생성 스크립트
```
