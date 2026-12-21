import {
  createPart,
  createProject,
  type IdGenerator,
  INSTRUMENTS,
  type Project,
  randomId,
  type ProjectMode,
  type SkillLevel,
} from "@composer-ai/score-model";
import { Builder, type Item } from "./builder.js";

/**
 * 내장 템플릿과 예제 작품 (M4, 기획서 2.4·6.3).
 * - 템플릿: 음표가 없는 시작점. 편성·조표·박자·빠르기·마디 수만 정한다.
 * - 예제: 음표가 있는 감상·연습용 작품. 선율은 저작권 보호 기간이 끝난 곡이고, 편곡(반주)은 이 앱에서 새로 붙였다.
 */

export interface TemplatePart {
  instrument: string;
  /** 같은 악기가 둘 이상일 때의 파트 이름 (예: Violin I). */
  name?: string;
  abbreviation?: string;
}
export interface ScoreTemplate {
  id: string;
  name: string;
  description: string;
  author: string;
  version: string;
  terms: string;
  parts: TemplatePart[];
  keyFifths: number;
  time: { numerator: number; denominator: number };
  bpm: number;
  measures: number;
}

const BUILTIN = { author: "COMPOSER AI 내장", version: "1.0", terms: "새 작품의 시작점으로 자유롭게 사용" };
const parts = (...ids: string[]): TemplatePart[] => ids.map((instrument) => ({ instrument }));
const violins: TemplatePart[] = [
  { instrument: "violin", name: "Violin I", abbreviation: "Vln. I" },
  { instrument: "violin", name: "Violin II", abbreviation: "Vln. II" },
];

export const TEMPLATES: ScoreTemplate[] = [
  { ...BUILTIN, id: "piano-solo", name: "솔로 피아노", description: "피아노 대보표 16마디", parts: parts("piano"), keyFifths: 0, time: { numerator: 4, denominator: 4 }, bpm: 96, measures: 16 },
  { ...BUILTIN, id: "string-quartet", name: "현악 4중주", description: "바이올린 2, 비올라, 첼로", parts: [...violins, ...parts("viola", "cello")], keyFifths: 0, time: { numerator: 4, denominator: 4 }, bpm: 90, measures: 16 },
  { ...BUILTIN, id: "wind-quintet", name: "목관 5중주", description: "플루트, 오보에, B♭ 클라리넷, F 호른, 바순", parts: parts("flute", "oboe", "clarinet-bb", "horn-f", "bassoon"), keyFifths: 0, time: { numerator: 4, denominator: 4 }, bpm: 96, measures: 16 },
  { ...BUILTIN, id: "choir-satb", name: "합창 SATB", description: "소프라노, 알토, 테너, 베이스", parts: parts("soprano", "alto", "tenor", "bass-voice"), keyFifths: 0, time: { numerator: 4, denominator: 4 }, bpm: 76, measures: 16 },
  {
    ...BUILTIN,
    id: "orchestra-sketch",
    name: "오케스트라 스케치",
    description: "목관·금관·팀파니·현 (13파트)",
    parts: [...parts("flute", "oboe", "clarinet-bb", "bassoon", "horn-f", "trumpet-bb", "trombone", "timpani"), ...violins, ...parts("viola", "cello", "contrabass")],
    keyFifths: 0,
    time: { numerator: 4, denominator: 4 },
    bpm: 100,
    measures: 16,
  },
];

export interface NewScoreOptions {
  title?: string;
  composer?: string;
  mode?: ProjectMode;
  skillLevel?: SkillLevel;
  keyFifths?: number;
  time?: { numerator: number; denominator: number };
  bpm?: number;
  measures?: number;
  ids?: IdGenerator;
  now?: () => string;
}

/** 파트 목록으로 빈 작품을 만든다. 템플릿의 조표·박자·빠르기·마디 수는 o로 바꿀 수 있다. */
export function createFromParts(list: TemplatePart[], o: NewScoreOptions = {}): Project {
  const ids = o.ids ?? randomId;
  const p = createProject({ ...o, ids });
  const first = p.measures[0]!.id;
  p.parts = list.map((t) => {
    const part = createPart(t.instrument, first, ids);
    if (t.name) part.name = t.name;
    if (t.abbreviation) part.abbreviation = t.abbreviation;
    return part;
  });
  return p;
}

export function createFromTemplate(t: ScoreTemplate, o: NewScoreOptions = {}): Project {
  return createFromParts(t.parts, {
    ...o,
    title: o.title ?? t.name,
    keyFifths: o.keyFifths ?? t.keyFifths,
    time: o.time ?? t.time,
    bpm: o.bpm ?? t.bpm,
    measures: o.measures ?? t.measures,
  });
}

export const templatePartNames = (t: ScoreTemplate) => t.parts.map((p) => p.name ?? INSTRUMENTS[p.instrument]!.name);

// ───────────── 예제 작품 ─────────────

export interface ExampleWork {
  id: string;
  name: string;
  description: string;
  /** 선율의 출처와 저작권 상태. 화면에 보여 준다. */
  source: string;
  make: (ids?: IdGenerator, now?: () => string) => Project;
}

const q = (p: string): Item => ["quarter", [p]];
const h = (...p: string[]): Item => ["half", p];
const e8 = (p: string): Item => ["eighth", [p]];

function start(title: string, composer: string, list: TemplatePart[], o: NewScoreOptions, ids: IdGenerator) {
  const p = createFromParts(list, { ...o, title, composer, ids, skillLevel: "beginner" });
  return new Builder(p, ids);
}

/** 작은 별: 12마디, 피아노. 선율 C C G G A A G …, 왼손 반주는 C·F·G 화음. */
function twinkle(ids: IdGenerator = randomId, now: () => string = () => new Date().toISOString()): Project {
  const b = start("작은 별", "프랑스 민요 선율", parts("piano"), { measures: 12, bpm: 96 }, ids);
  const A = [[q("C4"), q("C4"), q("G4"), q("G4")], [q("A4"), q("A4"), h("G4")], [q("F4"), q("F4"), q("E4"), q("E4")], [q("D4"), q("D4"), h("C4")]];
  const B = [[q("G4"), q("G4"), q("F4"), q("F4")], [q("E4"), q("E4"), h("D4")]];
  const C = h("C3", "E3", "G3"), F = h("C3", "F3", "A3"), G = h("B2", "D3", "G3");
  const lhA = [[C, C], [F, C], [F, C], [G, C]];
  const lhB = [[C, F], [C, G]];
  const melody = [...A, ...B, ...B, ...A];
  const bass = [...lhA, ...lhB, ...lhB, ...lhA];
  melody.forEach((m, i) => b.seq(0, 0, 1, i, m));
  bass.forEach((m, i) => b.seq(0, 1, 1, i, m));
  return b.build(now());
}

/** 환희의 송가 첫 8마디: 현악 4중주, D장조. 선율은 베토벤 교향곡 9번 4악장 주제. */
function odeToJoy(ids: IdGenerator = randomId, now: () => string = () => new Date().toISOString()): Project {
  const b = start("환희의 송가 (주제)", "L. v. Beethoven", [...violins, ...parts("viola", "cello")], { measures: 8, keyFifths: 2, bpm: 108 }, ids);
  const first = [[q("F#5"), q("F#5"), q("G5"), q("A5")], [q("A5"), q("G5"), q("F#5"), q("E5")], [q("D5"), q("D5"), q("E5"), q("F#5")]];
  const end1: Item[] = [["quarter", ["F#5"], { dots: 1 }], e8("E5"), h("E5")];
  const end2: Item[] = [["quarter", ["E5"], { dots: 1 }], e8("D5"), h("D5")];
  [...first, end1, ...first, end2].forEach((m, i) => b.seq(0, 0, 1, i, m));
  // 마디마다 반 마디씩의 화음: D(I)와 A(V)
  const harmony = ["DA", "AD", "DA", "DA", "DA", "AD", "DA", "AD"];
  const voices = { D: ["A4", "F#4", "D3"], A: ["A4", "E4", "A2"] } as const;
  harmony.forEach((bar, i) => {
    [1, 2, 3].forEach((part, k) => b.seq(part, 0, 1, i, [...bar].map((c) => h(voices[c as "D" | "A"][k]!))));
  });
  return b.build(now());
}

/** 자크 형제(Frère Jacques) 2성 돌림노래: 플루트와 B♭ 클라리넷. 클라리넷은 2마디 뒤에 들어오며 기보음(장2도 위)으로 적는다. */
function frereJacques(ids: IdGenerator = randomId, now: () => string = () => new Date().toISOString()): Project {
  const b = start("자크 형제 (돌림노래)", "프랑스 민요 선율", parts("flute", "clarinet-bb"), { measures: 10, bpm: 104 }, ids);
  const eighths = (...p: string[]) => p.map(e8);
  const flute: Item[][] = [
    [q("C5"), q("D5"), q("E5"), q("C5")],
    [q("E5"), q("F5"), h("G5")],
    [...eighths("G5", "A5", "G5", "F5"), q("E5"), q("C5")],
    [q("C5"), q("G4"), h("C5")],
  ];
  const clarinet: Item[][] = [
    [q("D4"), q("E4"), q("F#4"), q("D4")],
    [q("F#4"), q("G4"), h("A4")],
    [...eighths("A4", "B4", "A4", "G4"), q("F#4"), q("D4")],
    [q("D4"), q("A3"), h("D4")],
  ];
  flute.forEach((m, i) => [0, 1].forEach((k) => b.seq(0, 0, 1, i * 2 + k, m)));
  clarinet.forEach((m, i) => [0, 1].forEach((k) => b.seq(1, 0, 1, i * 2 + k + 2, m)));
  return b.build(now());
}

export const EXAMPLES: ExampleWork[] = [
  {
    id: "twinkle",
    name: "작은 별",
    description: "피아노 12마디 · 왼손 화음 반주",
    source: "선율: 18세기 프랑스 민요 「Ah! vous dirai-je, maman」(저작권 보호 기간 만료). 반주는 이 앱의 예제용으로 새로 붙임.",
    make: twinkle,
  },
  {
    id: "ode-to-joy",
    name: "환희의 송가 (주제)",
    description: "현악 4중주 8마디 · D장조",
    source: "선율: L. v. Beethoven(1770~1827) 교향곡 9번 4악장 주제(저작권 보호 기간 만료). 4중주 반주는 이 앱의 예제용으로 새로 붙임.",
    make: odeToJoy,
  },
  {
    id: "frere-jacques",
    name: "자크 형제 (돌림노래)",
    description: "플루트·B♭ 클라리넷 10마디 · 이조 악기 연습",
    source: "선율: 프랑스 민요 「Frère Jacques」(저작권 보호 기간 만료).",
    make: frereJacques,
  },
];
