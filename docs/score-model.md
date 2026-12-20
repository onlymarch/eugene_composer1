# Score Model 설계서 (M1)

- 기준 문서: COMPOSER AI 종합 프로젝트 기획서 1.0
- 작성일: 2026-12-20
- 범위: 기획서 부록 B의 첫 산출물 중 Score Model, 대보표 예시, 조바꿈·박자 변경 예시, Undo/Redo·저장 구조
- 전제: 기존 2.0·3.0 코드는 사용하지 않는다. 기획서만으로 새로 개발한다. 따라서 부록 B의 "코드 감사표"는 작성하지 않는다.

## 1. 모듈 경계

```
packages/score-model   ← 이번 단계 (UI·렌더러·AI 공급자에 의존하지 않음)
  fraction.ts     정확한 유리수 시간
  duration.ts     음표 종류·점·잇단음표 → 점유 시간
  pitch.ts        음이름·변화량·옥타브, 이조, 조표
  clef.ts         음자리표, 오선 위치 ↔ 음높이
  types.ts        Project / Part / Staff / Voice / Measure / Event
  timeline.ts     마디 상대 위치 → 절대 위치 → 초
  accidentals.ts  임시표 표시 계산 (조표·마디 내 효력)
  validate.ts     Error / Warning / Suggestion 검사
  commands.ts     편집 명령 (직렬화 가능)
  history.ts      트랜잭션, Undo/Redo, revision
  serialize.ts    프로젝트 파일 형식, 스키마 버전, 마이그레이션
  proposal.ts     AI 제안 형식 (생성은 M6)
```

다음 단계의 패키지는 이 모델을 읽기만 한다.
- `engraving`(렌더러), `audio`(재생), `io`(MusicXML·MIDI)가 이 경우에 해당한다.
- 모델을 바꾸는 방법은 `execute(state, commands)` 하나뿐이다.

## 2. 핵심 결정

| 결정 | 내용 | 이유 |
|---|---|---|
| 시간 단위 | 분수 `{n, d}`. 온음표 = 1 | 셋잇단음표 300개를 더해도 정확히 25가 된다(테스트로 확인). 부동소수점은 오차가 생긴다. |
| 위치 | `{ measureId, offset }` 마디 상대 위치 | 앞 마디를 추가·삭제해도 뒤 음표의 저장값이 바뀌지 않는다. |
| 마디 | 프로젝트 전체가 하나의 마디 목록을 공유 | 모든 파트·오선의 마디선이 구조적으로 정렬된다. |
| 박자·조표 | 마디 시작 이벤트. 첫 마디에 반드시 하나 | 곡 중간 변경을 지원한다. 마디 길이는 계산한다. |
| 템포·음자리표 | 마디 중간에도 올 수 있는 이벤트 | 기획서 3.4·3.5 |
| 화음 | 한 ChordEvent 안에 여러 Note, Note마다 ID 부여 | MusicXML의 `<chord/>` 구조와 대응한다. 음 하나씩 편집할 수 있다. |
| 음높이 | 기보음(step·alter·octave)으로 저장. 실음은 파트 transposition으로 계산 | 철자(C#/D♭)를 보존하고 MusicXML `<transpose>`와 대응한다. |
| 조표 | 실음 기준으로 저장. 이조 악기의 기보 조표는 계산 | B♭ 클라리넷은 실음 C장조에서 기보 D장조가 된다(테스트로 확인). |
| 명령 | JSON 직렬화 가능. 새 객체의 ID를 명령 안에 포함 | 재실행이 결정적이다. AI operations·협업 동기화에 그대로 사용한다. |
| Undo | Immer 패치 기반 트랜잭션 | 여러 명령(AI 제안 등)을 한 번에 되돌린다. |
| revision | 편집·Undo·Redo마다 증가하고 되돌아가지 않음 | AI 제안이 오래되었는지 판정한다(기획서 4.4). |

## 3. 피아노 대보표 데이터 예시

전체 예시는 [example-grand-staff.json](example-grand-staff.json)에 있다. 이 파일은 `scripts/example.ts`가 실제 코드로 생성한다.

예시는 다음 상황을 담는다.
- 1마디: G장조 4/4. 오른손 F#5 2분음표, 왼손 G2·D3 화음.
- 2마디: F장조 3/4로 바뀐다.

```jsonc
// parts[0] = 피아노 한 파트, staves 2개 (brace는 오선이 2개 이상인 파트에서 렌더러가 그린다)
{
  "name": "Piano",
  "instrument": { "id": "piano", "transposition": { "diatonic": 0, "chromatic": 0 }, ... },
  "staves": [
    { "id": "id-8",  "clefs": [{ "position": { "measureId": "id-1", "offset": {"n":0,"d":1} },
                                  "clef": { "sign": "G", "line": 2, "octaveChange": 0 } }],
      "voices": [{ "number": 1, "events": [ /* F#5 2분음표, 2마디 쉼표 */ ] }] },
    { "id": "id-11", "clefs": [{ ..., "clef": { "sign": "F", "line": 4, "octaveChange": 0 } }],
      "voices": [{ "number": 1, "events": [
        { "kind": "chord", "position": { "measureId": "id-1", "offset": {"n":0,"d":1} },
          "duration": { "value": "half", "dots": 0 },
          "notes": [ { "id": "id-17", "pitch": { "step": "G", "alter": 0, "octave": 2 } },
                     { "id": "id-18", "pitch": { "step": "D", "alter": 0, "octave": 3 } } ] } ] }] }
  ]
}
```

## 4. 조바꿈·박자 변경 예시

```json
"timeline": {
  "timeSignatures": [
    { "id": "id-4",  "measureId": "id-1", "numerator": 4, "denominator": 4 },
    { "id": "id-20", "measureId": "id-2", "numerator": 3, "denominator": 4 }
  ],
  "keySignatures": [
    { "id": "id-5",  "measureId": "id-1", "fifths": 1,  "mode": "major" },
    { "id": "id-19", "measureId": "id-2", "fifths": -1, "mode": "major" }
  ],
  "tempos": [
    { "id": "id-6", "position": { "measureId": "id-1", "offset": {"n":0,"d":1} },
      "bpm": 100, "beatUnit": {"n":1,"d":4} }
  ]
}
```

`buildTimeline()`이 이 이벤트들을 다음 값으로 바꾼다.
- 마디 길이 `[1, 3/4]`
- 마디 시작 `[0, 1, 7/4]`
- 각 위치의 초 단위 시간

임시표 효력 규칙은 `accidentalsForMeasure()`가 계산한다.
1. 해당 마디의 조표가 기본값이다.
2. 같은 오선·같은 음이름·같은 옥타브의 임시표는 마디 끝까지 유효하다.
3. 마디선을 넘으면 효력이 사라진다.

## 5. 편집·Undo/Redo·저장 구조

```
사용자 입력 / AI 제안 승인
      │  Command[] (예: insertEvent, setKeySignature …)
      ▼
execute(state, commands, label)
  1. Immer produceWithPatches로 명령을 차례로 적용
  2. validateProject로 새 Error가 생겼는지 검사
  3-a. 실패 → 원래 state 그대로 반환 + 오류 목록 (부분 적용 없음)
  3-b. 성공 → revision+1, Undo 스택에 {label, commands, patches, inversePatches}
      ▼
undo / redo  → inversePatches / patches 적용, revision+1
      ▼
serializeProject  → {"format":"composer-ai-project","schemaVersion":1,"project":{…}}
parseProject      → 형식 확인 → 마이그레이션 → Zod 스키마 검사 → validate
```

- **편집 방식:** 기본 입력은 덮어쓰기다. 같은 성부에서 시간이 겹치는 기존 이벤트를 새 이벤트로 바꾼다.
- **삭제:** 음표를 지우면 같은 ID·같은 길이의 쉼표가 된다. 그래서 뒤 음표의 위치가 바뀌지 않는다.
- **원자성:** 트랜잭션 안의 명령 하나라도 Error를 만들면 전체를 거부한다. 예: 박자 변경으로 기존 음표가 마디를 넘치는 경우.
- **손상 파일:** 부분 복원하지 않고 이유와 함께 거부한다. 기획서의 "데이터를 조용히 잃지 않는다" 원칙을 따른다.
- **검사 등급:** Error는 트랜잭션을 거부하고, Warning(음역 초과 등)은 적용 후 알린다. 기획서 4.6에 따른 구분이다.

## 6. 알려진 한계 (다음 단계 과제)

| 한계 | 해결 단계 |
|---|---|
| 박자 변경 시 넘치는 음표의 자동 재마디화(rebarring) 없음. 현재는 거부한다. | M3 |
| 붙임줄로 이어진 다음 마디 음의 임시표 생략 규칙 없음 | M3 |
| 중첩 잇단음표, 오선 간 음표(cross-staff) 없음 | M3 |
| 이음줄·셈여림·아티큘레이션 등 NotationMark 객체 미정의 | M3 (스키마 v2) |
| 점진적 템포 변화(accel./rit.) 없음 | M5 |
| Undo 기록은 메모리에만 있다. 앱을 다시 열면 사라진다. | M2에서 IndexedDB 저장 범위 결정 |
| 대형 악보에서 매 편집마다 전체 validate를 실행한다. 성능은 측정하지 않았다. | M3에서 측정 후 증분 검사 검토 |

## 7. 결정이 필요한 항목

1. 렌더러 선정을 위해 VexFlow·OSMD·Verovio 스파이크를 진행할지 정해야 한다. 이 결정은 M1.5 단계에 해당한다.
2. 웹 UI 프레임워크로 React를 확정할지 정해야 한다.
3. M2의 앱 실행 범위를 정해야 한다. 현재 계획은 로컬 저장만 하고 계정은 두지 않는 것이다.
