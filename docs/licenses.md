# 외부 구성요소 라이선스 정책

- 기준일: 2026-12-20
- 원칙(사용자 결정): 웹앱에는 **재배포와 상업적 사용이 허용된 공개 라이선스**의 구성요소만 넣는다.
- 결정(2026-12-20): 조건이 붙는 LGPL 구성요소(Verovio)를 빼고, 악보 렌더러를 **OSMD(BSD-3-Clause)** 로 바꿨다.
- 점검 방법: `pnpm license-check` (`scripts/license-check.mjs`). CI에서 매 커밋마다 실행한다.
  - 웹앱 배포물에 들어가는 패키지(`--prod`)를 점검한다. 개발용 도구(Vite, Vitest, TypeScript, Playwright 등)는 배포물에 포함되지 않는다.
  - 다른 패키지 파일 안에 묶여 들어가는 구성요소(OSMD 안의 VexFlow)는 스크립트의 `BUNDLED` 목록으로 따로 관리한다.
  - 허용 목록 밖의 라이선스가 나오거나 라이선스 원문을 찾지 못하면 실패한다.
  - 결과로 `apps/web/src/third-party.json`(앱의 "오픈소스 라이선스" 화면)과 `apps/web/public/THIRD_PARTY_LICENSES.txt`(라이선스 원문)를 만든다.

## 허용 목록

| 구분 | 라이선스 | 조건 |
|---|---|---|
| 허용 | MIT, ISC, BSD-2/3-Clause, Apache-2.0, 0BSD, CC0-1.0, Zlib, Unlicense | 저작권·라이선스 문구 포함 |
| 허용(글꼴) | SIL OFL 1.1 | 글꼴만 따로 판매 금지, 라이선스 문구 포함 |
| 선택형 | "A OR B" | 하나라도 허용이면 통과. 허용형을 선택해 쓴다 (예: JSZip은 MIT 선택) |
| 조건부(개별 승인) | 현재 없음 | — |
| 불가 | GPL·LGPL·AGPL 단독, CC-BY-NC, 라이선스 없음 등 | — |

## 현재 배포물 구성 (2026-12-20, 22개)

| 패키지 | 버전 | 라이선스 | 용도 |
|---|---|---|---|
| opensheetmusicdisplay (OSMD) | 3.0.0 | BSD-3-Clause | 악보 그리기 |
| vexflow (OSMD 안에 포함) | 1.2.93 | MIT | OSMD의 그리기 엔진 |
| jszip | 3.10.2 | MIT 또는 GPL-3.0 → **MIT 선택** | OSMD 의존성 (압축 MusicXML 읽기) |
| pako | 1.0.11 | MIT AND Zlib | jszip 의존성 |
| typescript-collections, @types/vexflow | 1.3.3 / 1.2.42 | MIT | OSMD 의존성 |
| lie, immediate, readable-stream 등 소형 패키지 9개 | — | MIT, ISC | jszip 의존성 |
| react, react-dom, scheduler | 19.3.1 / 0.28.0 | MIT | 화면 |
| immer | 10.2.0 | MIT | 편집 트랜잭션·Undo |
| zod | 3.25.76 | MIT | 파일 형식 검증 |

전체 목록과 원문: 앱의 "오픈소스 라이선스" 화면, `THIRD_PARTY_LICENSES.txt`.

음원(M5, 2026-12-21): VSCO 2 CE·VCSL·Weresax·FreePats Spanish Guitar(CC0), Fluid R3 GM 합창(MIT). 파일은 `apps/web/public/samples/`, 출처와 원문은 `samples/LICENSES.txt`, 선정 근거는 `docs/audio-samples.md`.

## 근거

- OSMD·VexFlow·jszip 등 라이선스: npm 등록 정보와 설치된 패키지의 LICENSE 파일.
- VexFlow 1.2.93: OSMD의 `devDependencies`에 있고 `opensheetmusicdisplay.min.js` 안에 묶여 배포된다. 원문은 https://github.com/0xfe/vexflow 태그 `1.2.93`의 LICENSE(MIT)를 `docs/licenses/vexflow-1.2.93-LICENSE.txt`에 보관했다.
- isarray 1.0.0은 LICENSE 파일이 없어 README의 License 절(MIT 전문)을 사용했다.

## 확인하지 못한 것

- VexFlow 1.2.93이 쓰는 Gonville 글꼴 윤곽 데이터의 원 저작자 라이선스 파일: 확인 불가 (배포 사이트에 접속하지 못함). VexFlow 저장소 안에 MIT 라이선스로 함께 배포되고 있다는 점만 확인했다. [추론: 상업 사용에 문제가 없을 가능성이 높다. 근거 수준 중간]
- 법률 검토: 하지 않았다. 상용 출시 전에는 보호자를 통해 전문가 확인을 받는 것을 권한다.
