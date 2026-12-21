import {
  add,
  type Command,
  createEditorState,
  dur,
  durationLength,
  execute,
  type Fraction,
  frac,
  type IdGenerator,
  type NoteValue,
  parsePitch,
  type Project,
  type TupletRatio,
  ZERO,
  type EventMark,
  type StaffMark,
} from "@composer-ai/score-model";

/** 코드로 악보를 채우는 도구. 시험 악보(test-scores)와 예제 작품(templates)이 함께 쓴다. */

/** [음길이, 음높이 목록 | "r", 옵션] */
export type Item = [NoteValue, string[] | "r", { dots?: number; tuplet?: TupletRatio; group?: string; tie?: boolean; marks?: EventMark[] }?];

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export class Builder {
  readonly commands: Command[] = [];
  private groups = new Map<string, string>();
  constructor(
    readonly project: Project,
    private ids: IdGenerator,
  ) {}

  /** partIdx·staffIdx·voiceNo 성부의 measure 마디에 offset부터 차례로 채운다. */
  seq(partIdx: number, staffIdx: number, voiceNo: number, measure: number, items: Item[], offset: Fraction = ZERO) {
    const staff = this.project.parts[partIdx]!.staves[staffIdx]!;
    let voice = staff.voices.find((v) => v.number === voiceNo);
    if (!voice) {
      voice = { id: this.ids(), number: voiceNo, events: [] };
      staff.voices.push(voice);
    }
    const measureId = this.project.measures[measure]!.id;
    let at = offset;
    for (const [value, pitches, o = {}] of items) {
      const duration = dur(value, o.dots ?? 0, o.tuplet);
      let tupletGroupId: string | undefined;
      if (o.group) {
        tupletGroupId = this.groups.get(o.group) ?? this.ids();
        this.groups.set(o.group, tupletGroupId);
      }
      const base = { id: this.ids(), position: { measureId, offset: at }, duration, ...(tupletGroupId ? { tupletGroupId } : {}) };
      this.commands.push({
        type: "insertEvent",
        voiceId: voice.id,
        event:
          pitches === "r"
            ? { ...base, kind: "rest" }
            : {
                ...base,
                kind: "chord",
                notes: pitches.map((p) => ({ id: this.ids(), pitch: parsePitch(p), ...(o.tie ? { tieToNext: true } : {}) })),
                ...(o.marks ? { marks: o.marks } : {}),
              },
      });
      at = add(at, durationLength(duration));
    }
    return this;
  }

  /** 오선 기호. 위치는 [마디 번호, 오프셋 분자, 분모]. */
  mark(partIdx: number, staffIdx: number, mark: DistributiveOmit<StaffMark, "id">) {
    const staffId = this.project.parts[partIdx]!.staves[staffIdx]!.id;
    return this.cmd({ type: "addStaffMark", staffId, mark: { ...mark, id: this.ids() } as StaffMark });
  }

  pos(measure: number, n = 0, d = 1) {
    return { measureId: this.project.measures[measure]!.id, offset: frac(n, d) };
  }

  cmd(c: Command) {
    this.commands.push(c);
    return this;
  }

  build(now = "2026-12-20T00:00:00.000Z"): Project {
    const r = execute(createEditorState(this.project), this.commands, "build", () => now);
    if (!r.ok) throw new Error(`score build failed: ${JSON.stringify(r.errors)}`);
    return r.state.project;
  }
}
