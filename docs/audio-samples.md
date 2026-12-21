# M5 음원 비교

- 기준일: 2026-12-21
- 상태: 비교 완료, **선정 전**. 음색은 사람이 듣고 정한다(작성자는 들어 보지 못했다).
- 방법: 각 저장소를 내려받아 라이선스 원문을 읽고, 지속음 파일을 앞 6초·AAC 96 kbps로 변환해 용량을 쟀다.

## 라이선스

| 음원 | 저장소 (GitHub) | 원문의 라이선스 | 판정 |
|---|---|---|---|
| VSCO 2 CE | sgossner/VSCO-2-CE | LICENSE: CC0 1.0. Readme.txt는 샘플 자체를 팔지 말고 출처를 밝혀 달라고 요청 | 사용 가능. 출처 표시함 |
| VCSL | sgossner/VCSL | CC0 1.0 | 사용 가능 |
| Karoryfer Weresax | sfzinstruments/karoryfer.weresax | CC0 1.0 | 사용 가능 |
| FreePats Spanish Classical Guitar | freepats/spanish-classical-guitar | CC0 1.0 | 사용 가능 |
| Salamander Grand Piano v3 | sfzinstruments/SalamanderGrandPiano | CC BY 3.0 (Alexander Holm) | 사용 가능. 출처 표시 의무 |
| FluidR3 GM | Ubuntu `fluid-soundfont-gm` | MIT (Frank Wen). gleitz/midi-js-soundfonts는 같은 음원의 렌더링본을 CC BY 3.0으로 표기 | 원본 SF2를 직접 변환하면 MIT |
| GeneralUser GS | mrbumpy409/GeneralUser-GS | 자체 라이선스. 제작자가 일부 샘플의 출처를 100% 확신할 수 없다고 명시 | 제외 |
| tonejs-instruments | nbrosowsky/tonejs-instruments | 샘플 CC BY 3.0 표기. 출처에 Freesound 개별 파일이 섞임 | 제외 |
| MusyngKite·FatBoy | gleitz/midi-js-soundfonts | CC BY-SA 3.0 | 제외 (허용 목록 밖) |

## 앱 악기 26종의 수록과 용량

| 악기 | 음원 | 파일 수 / 음높이 수 / 최대 간격(반음) | 용량(MB) |
|---|---|---|---|
| 피콜로 | VSCO | 5 / 5 / 7 | 0.37 |
| 플루트 | VSCO | 10 / 10 / 5 | 0.72 |
| 오보에 | VSCO | 18 / 9 / 5 | 1.33 |
| 클라리넷 | VSCO | 22 / 11 / 5 | 1.61 |
| 바순 | VSCO | 25 / 13 / 7 | 1.85 |
| 알토 색소폰 | Weresax | 64 / 32 / 1 | 4.51 |
| 호른 | VSCO | 29 / 11 / **14** | 2.07 |
| 트럼펫 | VSCO | 20 / 10 / 4 | 1.48 |
| 트롬본 | VSCO | 31 / 11 / 7 | 2.22 |
| 튜바 | VSCO | 23 / 9 / 5 | 1.52 |
| 팀파니 | VCSL | 10개만 표본 | 0.72 |
| 스네어·베이스 드럼·서스펜디드 심벌·트라이앵글·우드블록 | VCSL | 3~4개씩 표본 | 0.44 |
| 하프 | VSCO | 23 / 23 / 4 | 1.45 |
| 기타 | FreePats | 48 / 48 / 2 | 2.10 |
| 피아노 (강약 3단) | Salamander | 90 / 30 / 3 | 6.33 |
| 피아노 (강약 2단) | VCSL Steinway B | 84 / 42 / 2 | 6.19 |
| 피아노 (강약 2단) | VCSL Kawai | 72 / 38 / 3 | 4.82 |
| 바이올린 (합주) | VSCO | 22 / 11 / 4 | 1.63 |
| 바이올린 (독주) | VSCO | 30 / 15 / 4 | 2.22 |
| 비올라 | VSCO | 26 / 13 / 4 | 1.93 |
| 첼로 | VSCO | 27 / 13 / 4 | 2.00 |
| 콘트라베이스 (독주) | VSCO | 26 / 13 / 4 | 1.92 |
| 소프라노·알토·테너·베이스 | FluidR3 Choir Aahs (공용) | 30개 샘플 | 약 0.89 |

- 합계(피아노 Salamander, 바이올린 합주): 약 37 MB. 작품에 쓰인 악기만 불러온다.
- 합창: 재배포할 수 있는 CC0 4성부 음원을 웹 검색에서 찾지 못했다. 없다는 확인은 아니다.
- FluidR3의 다른 프리셋 용량(AAC 96 kbps 환산 추정): 피아노 1.46, 바이올린 0.41, 알토 색소폰 0.31, 기타 0.23 MB.

## 가공할 때 필요한 처리

- VSCO·Weresax의 파일 이름은 실제 음보다 한 옥타브 낮게 적힌 것이 많다(가운데 도 = C3). VSCO 독주 바이올린·하프는 그대로다. 폴더마다 음높이를 확인해야 한다.
- 앞부분 무음을 잘라야 한다.
- 호른은 실음 C5~D5 부근에 녹음이 없는 14반음 구간이 있다. 음높이 이동이 커져 음색이 변할 수 있다 [추론].
- 6초보다 긴 음에는 루프 지점이 필요하다 [추론].

## 형식과 샘플러

- 형식: AAC(.m4a)를 우선한다 [추론]. iPhone Safari에서의 재생은 실제 기기로 확인하지 않았다.
- 샘플러: 직접 구현(가까운 샘플 + 재생 속도 + 음량 곡선)을 우선한다 [추론]. 대안은 smplr 1.3.0(MIT). 코드는 검토하지 않았다.

## 권고 [추론]

1. 관현악: VSCO 2 CE, 타악기: VCSL, 알토 색소폰: Weresax, 기타: FreePats.
2. 피아노: 청취 후 Salamander와 VCSL 중에서 고른다.
3. 합창: FluidR3 Choir Aahs.
4. 악기당 용량 상한: 2.5 MB, 피아노 6 MB. 넘는 악기는 강약 단계나 음높이 수를 줄인다.

대안: FluidR3 하나로 26종을 모두 만든다. 용량과 작업량이 작고 음량 특성이 고르다. 샘플이 짧고 적어 사실감은 떨어질 수 있다 [추론].
