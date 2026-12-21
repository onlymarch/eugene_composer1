import type { Clef } from "./clef.js";
import type { Duration } from "./duration.js";
import type { Fraction } from "./fraction.js";
import type { Interval, Pitch, Step } from "./pitch.js";
import type { EventMark, MeasureStructure, StaffMark } from "./marks.js";

/** 모든 객체는 안정적인 문자열 ID를 가진다. 편집·Undo·AI 제안·협업이 이 ID로 대상을 추적한다. */
export type Id = string;

/**
 * 악보 위치. 마디 ID + 마디 안 오프셋(온음표 = 1)으로 저장한다.
 *
 * 절대 위치가 아닌 "마디 상대 위치"를 쓰는 이유:
 * 앞쪽에 마디를 추가·삭제하거나 박자를 바꿔도 뒤쪽 음표의 저장값이 바뀌지 않는다.
 * 절대 시간은 timeline.ts가 필요할 때 계산한다.
 */
export interface Position {
  measureId: Id;
  offset: Fraction;
}

// ───────────── 시간축 이벤트 (곡 중간 변경 가능) ─────────────

/** 박자표. 마디 시작에만 둔다. 분자·분모는 자유 박자를 위해 임의의 양의 정수를 허용한다. */
export interface TimeSignatureEvent {
  id: Id;
  measureId: Id;
  numerator: number;
  denominator: number;
}

/** 조표. 실음(concert) 기준으로 저장하고, 이조 악기 파트의 기보 조표는 계산한다. */
export interface KeySignatureEvent {
  id: Id;
  measureId: Id;
  /** 5도권 위치: -7(C♭ 장조) ~ +7(C# 장조). */
  fifths: number;
  mode: "major" | "minor" | "none";
}

/** 템포. 마디 중간에도 올 수 있다. bpm은 beatUnit(온음표 = 1) 기준이다. 4분음표 = 1/4. */
export interface TempoEvent {
  id: Id;
  position: Position;
  bpm: number;
  beatUnit: Fraction;
  /** "Allegro" 같은 표시 문자. */
  text?: string;
}

/** 음자리표 변경. 오선별로 저장하며 마디 중간에도 올 수 있다. */
export interface ClefEvent {
  id: Id;
  position: Position;
  clef: Clef;
}

// ───────────── 음표·쉼표 ─────────────

export interface Note {
  id: Id;
  /** 기보음(written pitch). 이조 악기는 파트의 transposition으로 실음을 계산한다. */
  pitch: Pitch;
  /** 다음 같은 음과 붙임줄로 연결되는지. */
  tieToNext?: boolean;
  /** 조표·앞선 임시표와 같아도 임시표를 표시(친절 임시표). */
  forceAccidental?: boolean;
}

interface EventBase {
  id: Id;
  position: Position;
  duration: Duration;
  /** 같은 잇단음표 괄호에 속하는 이벤트끼리 공유하는 그룹 ID. */
  tupletGroupId?: Id;
  /**
   * 수동 빔 (바로 앞 이벤트와의 관계). 없으면 자동 규칙.
   * "break": 앞 음표와 빔을 끊고 여기서 새로 시작. "join": 박 경계여도 앞 음표와 잇는다.
   */
  beam?: "break" | "join";
}

/** 한 시점에 울리는 음표 묶음. 단음은 notes가 1개인 화음이다. */
export interface ChordEvent extends EventBase {
  kind: "chord";
  notes: Note[];
  /** 아티큘레이션·페르마타·장식음 (marks.ts). */
  marks?: EventMark[];
}

export interface RestEvent extends EventBase {
  kind: "rest";
}

export type VoiceEvent = ChordEvent | RestEvent;

// ───────────── 구조 ─────────────

/** 한 오선 안의 독립 성부. 성부 1은 기둥 위, 성부 2는 기둥 아래가 기본이다. */
export interface Voice {
  id: Id;
  number: number;
  events: VoiceEvent[];
  /** 이 성부의 쉼표를 악보에 그리지 않는다 (재생·시간 계산에는 그대로 있음). 성부 2~4에서 주로 쓴다. */
  hideRests?: boolean;
}

export interface Staff {
  id: Id;
  /** 첫 마디 오프셋 0에 반드시 하나가 있어야 한다. */
  clefs: ClefEvent[];
  voices: Voice[];
  /** 셈여림·헤어핀·글자·이음줄·페달·옥타브 선 (marks.ts). */
  marks?: StaffMark[];
}

export interface Instrument {
  /** 악기 카탈로그 ID (예: "piano", "clarinet-bb"). */
  id: string;
  name: string;
  /** 기보음 → 실음 음정. B♭ 클라리넷 = { diatonic: -1, chromatic: -2 }. 비이조 악기 = 0,0. */
  transposition: Interval;
  /** 실음 기준 연주 가능 음역 (MIDI 번호). 벗어나면 Warning. */
  range?: { lowest: number; highest: number };
  /** 재생용 General MIDI 프로그램 번호 (0~127). 음원 엔진이 정해지면 대체될 수 있다. */
  midiProgram: number;
  /** 악기 계열. 총보에서 같은 계열이 이어지면 꺾쇠(bracket)로 묶는다. */
  family?: InstrumentFamily;
  /**
   * 음높이 없는 타악기(스네어·베이스 드럼·심벌 등). 있으면 한 줄 오선에 모든 음표를 display 위치로 그리고,
   * 재생·MIDI는 General MIDI 타악기 채널(10)의 midiKey로 낸다. 조표는 쓰지 않는다.
   * 여러 소리를 한 오선에 나누어 쓰는 드럼 세트는 지원하지 않는다(악기당 소리 하나).
   */
  unpitched?: UnpitchedSound;
}

export interface UnpitchedSound {
  /** General MIDI 타악기 키 번호 (35~81). */
  midiKey: number;
  /** 표시 위치 (높은음자리표 배치 기준 음이름·옥타브). 한 줄 오선에서는 E4가 줄 위다 (MusicXML staff-lines는 아래 줄부터 남는다). */
  display: { step: Step; octave: number };
}

export type InstrumentFamily = "woodwind" | "brass" | "percussion" | "keyboard" | "plucked" | "voice" | "strings";

export interface Part {
  id: Id;
  name: string;
  abbreviation: string;
  instrument: Instrument;
  /** 피아노·하프·오르간은 2개 이상. 여러 오선은 brace로 묶인다. */
  staves: Staff[];
}

/** 마디. 길이는 적용되는 박자표로 계산한다. 못갖춘마디(pickup)는 actualLength로 덮어쓴다. */
export interface Measure extends MeasureStructure {
  id: Id;
  actualLength?: Fraction;
}

export type ProjectMode = "classical" | "contemporary";
export type SkillLevel = "beginner" | "intermediate" | "advanced";

export interface Project {
  id: Id;
  title: string;
  composer: string;
  mode: ProjectMode;
  skillLevel: SkillLevel;
  /**
   * 모든 변경(편집·Undo·Redo)마다 1씩 증가하는 단조 증가 번호.
   * AI 제안이 어느 버전을 보고 만들어졌는지 확인할 때 사용한다. Undo로 되돌아가지 않는다.
   */
  revision: number;
  createdAt: string;
  updatedAt: string;
  /** 모든 파트가 공유하는 마디 순서. */
  measures: Measure[];
  timeline: {
    timeSignatures: TimeSignatureEvent[];
    keySignatures: KeySignatureEvent[];
    tempos: TempoEvent[];
  };
  /** 위에서 아래로 악보에 표시되는 순서. */
  parts: Part[];
  /** 화면 배치 설정 (M3). 없으면 자동. */
  layout?: ProjectLayout;
}

export interface ProjectLayout {
  /** 음표 가로 간격 배율. 1 = 자동(렌더러 기본), 0.7~1.6. 마디 폭이 이 비율로 줄거나 늘어난다. */
  noteSpacing?: number;
}
