# 외부 구성요소 라이선스 정책

- 기준일: 2026-12-20
- 원칙(사용자 결정): 웹앱에는 **재배포와 상업적 사용이 허용된 공개 라이선스**의 구성요소만 넣는다.
- 점검 방법: `pnpm license-check` (`scripts/license-check.mjs`). CI에서 매 커밋마다 실행한다.
  - 웹앱 배포물에 들어가는 패키지(`--prod`)만 대상이다. 개발용 도구(Vite, Vitest, TypeScript 등)는 배포물에 포함되지 않는다.
  - 허용 목록 밖의 라이선스가 나오면 실패한다.
  - 결과로 `apps/web/src/third-party.json`(앱의 "오픈소스 라이선스" 화면)과 `apps/web/public/THIRD_PARTY_LICENSES.txt`(라이선스 원문)를 만든다.

## 허용 목록

| 구분 | 라이선스 | 조건 |
|---|---|---|
| 허용 | MIT, ISC, BSD-2/3-Clause, Apache-2.0, 0BSD, CC0-1.0, Zlib, Unlicense | 저작권·라이선스 문구 포함 |
| 허용(글꼴) | SIL OFL 1.1 | 글꼴만 따로 판매 금지, 라이선스 문구 포함 |
| 조건부(개별 승인) | LGPL-3.0 | 아래 Verovio 항목 |
| 불가 | GPL, AGPL, CC-BY-NC, 라이선스 없음 등 | — |

## 현재 배포물 구성 (2026-12-20)

| 패키지 | 버전 | 라이선스 | 용도 |
|---|---|---|---|
| react, react-dom, scheduler | 19.3.1 / 0.28.0 | MIT | 화면 |
| immer | 10.2.0 | MIT | 편집 트랜잭션·Undo |
| zod | 3.25.76 | MIT | 파일 형식 검증 |
| verovio | 6.5.0 | LGPL-3.0-only (조건부) | 악보 그리기 |
| Verovio 내장 글꼴 (Leipzig, Bravura, Tinos) | — | SIL OFL 1.1 | 악보 기호·문자 |

음원: 외부 음원 파일을 쓰지 않는다. 재생 소리는 브라우저 Web Audio로 직접 합성한 임시 음이다. 샘플 음원은 M5에서 같은 기준(재배포·상업 사용 허용)으로 고른다.

## Verovio(LGPL-3.0)를 쓰는 방식

LGPL-3.0은 재배포와 상업적 사용을 허용한다. 대신 다음 의무가 있다. [추론: 라이선스 원문 기준의 해석이며 법률 자문이 아니다. 근거 수준 중간]

1. 라이선스 원문(LGPL-3.0과 GPL-3.0)을 함께 배포한다 → `THIRD_PARTY_LICENSES.txt`에 포함.
2. Verovio를 쓴다는 사실과 소스 위치를 알린다 → 앱의 "오픈소스 라이선스" 화면.
3. 사용자가 Verovio를 다른 버전으로 바꿀 수 있어야 한다 → Verovio는 앱 코드와 섞지 않은 별도 파일(`verovio-module-*.js`)로 빌드되고, 수정하지 않았다.
4. Verovio 자체를 수정하면 수정본 소스를 공개해야 한다 → 수정하지 않는다.

Verovio npm 패키지에는 라이선스 파일이 들어 있지 않다. 그래서 공식 저장소의 `version-6.5.0` 태그에서 원문을 받아 `docs/licenses/`에 보관했다.
- `verovio-6.5.0-COPYING.LESSER.txt`, `verovio-6.5.0-COPYING.txt`: https://github.com/rism-digital/verovio (태그 version-6.5.0)
- `verovio-6.5.0-fonts-README.md`: 같은 태그의 `fonts/README.md`. "All fonts included in Verovio are licensed under the SIL Open Font License"라고 적혀 있다.
- `OFL-1.1-bravura.txt`: https://github.com/steinbergmedia/bravura 의 LICENSE.txt (OFL 1.1 원문)

조건 없는 라이선스(MIT·BSD)만 허용하기로 정하면 Verovio를 OSMD(BSD-3-Clause)로 바꿔야 한다. 렌더러는 어댑터 뒤에 있어 교체할 수 있다. 비교 결과는 [renderer-spike.md](renderer-spike.md)에 있다.

## 확인하지 못한 것

- Leipzig 글꼴 저장소(rism-digital/leipzig)의 개별 라이선스 파일: 확인 불가 (파일 위치를 찾지 못함). Verovio fonts/README의 일괄 문구로 판단했다.
- 법률 검토: 하지 않았다. 상용 출시 전에는 보호자를 통해 전문가 확인을 받는 것을 권한다.
