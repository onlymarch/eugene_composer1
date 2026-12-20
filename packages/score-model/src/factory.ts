import { type Clef } from "./clef.js";
import { frac, ZERO } from "./fraction.js";
import { type IdGenerator, randomId } from "./ids.js";
import { INSTRUMENTS, type InstrumentSpec } from "./instruments.js";
import type { Id, Part, Project, ProjectMode, SkillLevel, Staff } from "./types.js";

export interface NewProjectOptions {
  title?: string;
  composer?: string;
  mode?: ProjectMode;
  skillLevel?: SkillLevel;
  measures?: number;
  time?: { numerator: number; denominator: number };
  keyFifths?: number;
  keyMode?: "major" | "minor";
  /** 4분음표 기준 bpm. */
  bpm?: number;
  ids?: IdGenerator;
  now?: () => string;
}

/** 빈 프로젝트 (파트 없음). 첫 마디에 박자·조표·템포 이벤트를 하나씩 둔다. */
export function createProject(o: NewProjectOptions = {}): Project {
  const ids = o.ids ?? randomId;
  const now = (o.now ?? (() => new Date().toISOString()))();
  const count = o.measures ?? 4;
  if (count < 1) throw new RangeError("A project needs at least one measure");
  const measures = Array.from({ length: count }, () => ({ id: ids() }));
  const first = measures[0]!.id;
  return {
    id: ids(),
    title: o.title ?? "Untitled",
    composer: o.composer ?? "",
    mode: o.mode ?? "classical",
    skillLevel: o.skillLevel ?? "intermediate",
    revision: 0,
    createdAt: now,
    updatedAt: now,
    measures,
    timeline: {
      timeSignatures: [
        {
          id: ids(),
          measureId: first,
          numerator: o.time?.numerator ?? 4,
          denominator: o.time?.denominator ?? 4,
        },
      ],
      keySignatures: [
        { id: ids(), measureId: first, fifths: o.keyFifths ?? 0, mode: o.keyMode ?? "major" },
      ],
      tempos: [
        {
          id: ids(),
          position: { measureId: first, offset: ZERO },
          bpm: o.bpm ?? 100,
          beatUnit: frac(1, 4),
        },
      ],
    },
    parts: [],
  };
}

function createStaff(clef: Clef, firstMeasureId: Id, ids: IdGenerator): Staff {
  return {
    id: ids(),
    clefs: [{ id: ids(), position: { measureId: firstMeasureId, offset: ZERO }, clef }],
    voices: [{ id: ids(), number: 1, events: [] }],
  };
}

/**
 * 카탈로그 악기로 파트를 만든다. 피아노는 높은음자리표·낮은음자리표 두 오선을 가진
 * 하나의 파트(대보표)가 된다. 두 오선은 프로젝트의 마디 목록을 공유하므로
 * 마디선과 시간축이 항상 정렬된다.
 */
export function createPart(
  instrumentId: string,
  firstMeasureId: Id,
  ids: IdGenerator = randomId,
): Part {
  const spec: InstrumentSpec | undefined = INSTRUMENTS[instrumentId];
  if (!spec) throw new RangeError(`Unknown instrument: ${instrumentId}`);
  const { defaultClefs, abbreviation, ...instrument } = spec;
  return {
    id: ids(),
    name: spec.name,
    abbreviation,
    instrument,
    staves: defaultClefs.map((c) => createStaff(c, firstMeasureId, ids)),
  };
}
