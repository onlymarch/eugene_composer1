import { z } from "zod";
import { NOTE_VALUES } from "./duration.js";
import { isNormalized } from "./fraction.js";
import { STEPS } from "./pitch.js";
import type { Project } from "./types.js";
import { BARLINES, DYNAMICS, EVENT_MARKS, JUMPS } from "./marks.js";
import { type Issue, validateProject } from "./validate.js";

/**
 * COMPOSER AI 프로젝트 파일 형식 (.cai 내부의 project.json).
 *
 *   { "format": "composer-ai-project", "schemaVersion": 1, "project": { ... } }
 *
 * 스키마가 바뀌면 schemaVersion을 올리고 MIGRATIONS에 이전 버전 → 다음 버전 변환을 추가한다.
 * 선택(optional) 필드만 더하는 변경은 이전 파일을 그대로 읽을 수 있으므로 버전을 올리지 않는다
 * (M3에서 추가: 이벤트 beam·marks, 성부 hideRests, 오선 marks, 마디 구조 표시).
 * 이전 버전 파일은 차례로 변환한 뒤 현재 스키마로 검증한다.
 */
export const FORMAT_ID = "composer-ai-project";
export const SCHEMA_VERSION = 1;

const FractionS = z
  .object({ n: z.number().int(), d: z.number().int().positive() })
  .refine(isNormalized, "fraction must be reduced");
const Id = z.string().min(1);
const PositionS = z.object({ measureId: Id, offset: FractionS });
const PitchS = z.object({ step: z.enum(STEPS), alter: z.number().int().min(-2).max(2), octave: z.number().int() });
const IntervalS = z.object({ diatonic: z.number().int(), chromatic: z.number().int() });
const DurationS = z.object({
  value: z.enum(NOTE_VALUES),
  dots: z.number().int().min(0).max(3),
  tuplet: z.object({ actual: z.number().int().positive(), normal: z.number().int().positive() }).optional(),
});
const ClefS = z.object({
  sign: z.enum(["G", "F", "C", "percussion"]),
  line: z.number().int().min(1).max(5),
  octaveChange: z.number().int(),
});
const NoteS = z.object({
  id: Id,
  pitch: PitchS,
  tieToNext: z.boolean().optional(),
  forceAccidental: z.boolean().optional(),
});
const EventBase = {
  id: Id,
  position: PositionS,
  duration: DurationS,
  tupletGroupId: Id.optional(),
  beam: z.enum(["break", "join"]).optional(),
};
const VoiceEventS = z.discriminatedUnion("kind", [
  z.object({ ...EventBase, kind: z.literal("chord"), notes: z.array(NoteS), marks: z.array(z.enum(EVENT_MARKS)).optional() }),
  z.object({ ...EventBase, kind: z.literal("rest") }),
]);

const StaffMarkS = z.discriminatedUnion("kind", [
  z.object({ id: Id, kind: z.literal("dynamic"), position: PositionS, value: z.enum(DYNAMICS) }),
  z.object({ id: Id, kind: z.literal("text"), position: PositionS, text: z.string(), placement: z.enum(["above", "below"]) }),
  z.object({ id: Id, kind: z.literal("hairpin"), start: PositionS, end: PositionS, type: z.enum(["crescendo", "diminuendo"]) }),
  z.object({ id: Id, kind: z.literal("pedal"), start: PositionS, end: PositionS }),
  z.object({
    id: Id,
    kind: z.literal("octave"),
    start: PositionS,
    end: PositionS,
    shift: z.union([z.literal(8), z.literal(-8), z.literal(15), z.literal(-15)]),
  }),
  z.object({ id: Id, kind: z.literal("slur"), voice: z.number().int().positive(), start: PositionS, end: PositionS }),
]);
const MeasureS = z.object({
  id: Id,
  actualLength: FractionS.optional(),
  barline: z.enum(BARLINES).optional(),
  repeatStart: z.boolean().optional(),
  repeatEnd: z.boolean().optional(),
  ending: z.array(z.number().int().positive()).optional(),
  segno: z.boolean().optional(),
  coda: z.boolean().optional(),
  jump: z.enum(JUMPS).optional(),
  systemBreak: z.boolean().optional(),
});

export const ProjectSchema = z.object({
  id: Id,
  title: z.string(),
  composer: z.string(),
  mode: z.enum(["classical", "contemporary"]),
  skillLevel: z.enum(["beginner", "intermediate", "advanced"]),
  layout: z.object({ noteSpacing: z.number().min(0.7).max(1.6).optional() }).optional(),
  revision: z.number().int().nonnegative(),
  createdAt: z.string(),
  updatedAt: z.string(),
  measures: z.array(MeasureS),
  timeline: z.object({
    timeSignatures: z.array(
      z.object({ id: Id, measureId: Id, numerator: z.number().int(), denominator: z.number().int() }),
    ),
    keySignatures: z.array(
      z.object({ id: Id, measureId: Id, fifths: z.number().int(), mode: z.enum(["major", "minor", "none"]) }),
    ),
    tempos: z.array(
      z.object({ id: Id, position: PositionS, bpm: z.number(), beatUnit: FractionS, text: z.string().optional() }),
    ),
  }),
  parts: z.array(
    z.object({
      id: Id,
      name: z.string(),
      abbreviation: z.string(),
      instrument: z.object({
        id: z.string(),
        name: z.string(),
        transposition: IntervalS,
        range: z.object({ lowest: z.number().int(), highest: z.number().int() }).optional(),
        midiProgram: z.number().int().min(0).max(127),
        family: z.enum(["woodwind", "brass", "percussion", "keyboard", "plucked", "voice", "strings"]).optional(),
        unpitched: z
          .object({
            midiKey: z.number().int().min(0).max(127),
            display: z.object({ step: z.enum(["C", "D", "E", "F", "G", "A", "B"]), octave: z.number().int() }),
          })
          .optional(),
      }),
      staves: z.array(
        z.object({
          id: Id,
          clefs: z.array(z.object({ id: Id, position: PositionS, clef: ClefS })),
          marks: z.array(StaffMarkS).optional(),
          voices: z.array(
            z.object({ id: Id, number: z.number().int().positive(), events: z.array(VoiceEventS), hideRests: z.boolean().optional() }),
          ),
        }),
      ),
    }),
  ),
});

type Migration = (project: unknown) => unknown;
/** MIGRATIONS[v] = 버전 v 파일을 v+1로 변환. 현재는 비어 있다. */
const MIGRATIONS: Record<number, Migration> = {};

export function serializeProject(project: Project): string {
  return JSON.stringify({ format: FORMAT_ID, schemaVersion: SCHEMA_VERSION, project }, null, 2);
}

export class ProjectFileError extends Error {
  constructor(
    message: string,
    readonly details: string[] = [],
  ) {
    super(message);
  }
}

/**
 * 파일 내용을 읽어 프로젝트로 복원한다.
 * 형식이 깨졌으면 ProjectFileError를 던진다 (부분 복원으로 데이터를 조용히 잃지 않는다).
 * 형식은 맞지만 음악적 무결성 문제가 있으면 issues로 알린다.
 */
export function parseProject(text: string): { project: Project; issues: Issue[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ProjectFileError("JSON 형식이 아닙니다.");
  }
  if (typeof raw !== "object" || raw === null || (raw as { format?: unknown }).format !== FORMAT_ID) {
    throw new ProjectFileError("COMPOSER AI 프로젝트 파일이 아닙니다.");
  }
  let version = (raw as { schemaVersion?: unknown }).schemaVersion;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    throw new ProjectFileError("schemaVersion이 없거나 잘못되었습니다.");
  }
  if (version > SCHEMA_VERSION) {
    throw new ProjectFileError(`더 새로운 버전(${version})의 파일입니다. 앱을 업데이트하세요.`);
  }
  let body = (raw as { project?: unknown }).project;
  while (version < SCHEMA_VERSION) {
    const m = MIGRATIONS[version];
    if (!m) throw new ProjectFileError(`버전 ${version} 변환기가 없습니다.`);
    body = m(body);
    version++;
  }
  const parsed = ProjectSchema.safeParse(body);
  if (!parsed.success) {
    throw new ProjectFileError(
      "프로젝트 데이터 구조가 올바르지 않습니다.",
      parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`),
    );
  }
  const project = parsed.data as Project;
  return { project, issues: validateProject(project) };
}
