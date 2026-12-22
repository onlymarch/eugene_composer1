import { buildSchedule, DEFAULT_MIX, measureAt, partGains, secondsOf, Player, type PartMix } from "@composer-ai/audio";
import * as ed from "@composer-ai/editor";
import {
  buildTimeline,
  canRedo,
  canUndo,
  type Clef,
  type Command,
  createEditorState,
  createPart,
  type Duration,
  type EditorState,
  execute,
  type Id,
  type Issue,
  type Pitch,
  type Project,
  randomId,
  redo,
  type Step,
  transposePitch,
  undo,
  writtenKeyFifths,
  ZERO,
  type DynamicValue,
  type EventMark,
  concertPitchView,
  showsConcertDifferently,
  scoreOrderIndex,
  CHOIR_SATB,
  type Part,
} from "@composer-ai/score-model";
import { useSyncExternalStore } from "react";
import { maybeAutoVersion, saveProject } from "./storage";

/** 음표 기호의 한국어 이름 (버튼·되돌리기 목록 표시). */
export const MARK_LABEL: Record<EventMark, string> = {
  staccato: "스타카토",
  staccatissimo: "스타카티시모",
  accent: "악센트",
  tenuto: "테누토",
  marcato: "마르카토",
  fermata: "페르마타",
  trill: "트릴",
  mordent: "모르덴트",
  "inverted-mordent": "프랄트릴러",
  turn: "턴",
};

/**
 * 편집기 상태 저장소. 모든 악보 변경은 editor 패키지가 만든 Command[]를
 * score-model의 execute()로 적용한다 (원자적 트랜잭션 + Undo/Redo).
 */
export type SaveStatus = "saved" | "saving" | "failed" | "unsaved";

export interface AppState {
  editor: EditorState;
  /** 선택한 이벤트 ID (같은 성부 안의 연속 범위). 마지막 값이 기준 이벤트다. */
  selection: Id[];
  /** 화음 안에서 클릭으로 고른 한 음. */
  noteId: Id | null;
  /** 선택한 마디 (마디 연산·조표·박자표 변경 위치). */
  measureId: Id | null;
  cursor: ed.Cursor | null;
  /** 입력할 성부 번호 (1~4). 선택한 음표의 성부를 따라간다. */
  voice: number;
  duration: Duration;
  inputMode: boolean;
  message: { text: string; kind: "info" | "error" } | null;
  issues: Issue[];
  playing: boolean;
  active: string[];
  /** 일시정지한 상태. position부터 이어서 재생한다. */
  paused: boolean;
  /** 재생 위치와 전체 길이(초), 연주 중인 마디 번호(0부터). */
  position: number;
  length: number;
  bar: number;
  /** 구간 반복할 마디(0부터, 양끝 포함). */
  loop: { from: number; to: number } | null;
  metronome: boolean;
  countIn: boolean;
  /** 파트 믹서 (파트 ID별). 저장하지 않으며 작품을 다시 열면 처음 값이다. */
  mixer: Record<Id, PartMix>;
  save: SaveStatus;
  zoom: number;
  /** 실음 보기 (M3-c): 이조 악기를 실음으로 표시한다. 저장 데이터는 기보음 그대로다. */
  concertPitch: boolean;
}

type Listener = () => void;

const ids = randomId;

class Store {
  state: AppState;
  private listeners = new Set<Listener>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private lastSavedRevision = -1;
  readonly player = new Player();

  constructor(project: Project) {
    const first = firstVoiceCursor(project);
    this.state = {
      editor: createEditorState(project),
      selection: [],
      noteId: null,
      measureId: project.measures[0]?.id ?? null,
      cursor: first,
      voice: 1,
      duration: { value: "quarter", dots: 0 },
      inputMode: true,
      message: null,
      issues: [],
      playing: false,
      active: [],
      paused: false,
      position: 0,
      length: 0,
      bar: 0,
      loop: null,
      metronome: false,
      countIn: false,
      mixer: {},
      save: "saved",
      zoom: 1,
      concertPitch: false,
    };
    this.lastSavedRevision = project.revision;
  }

  get project() {
    return this.state.editor.project;
  }

  subscribe = (l: Listener) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
  getState = () => this.state;

  set(patch: Partial<AppState>) {
    // 다른 곳을 고르면 일시정지 위치를 버리고 고른 곳부터 재생한다
    const moved = ("selection" in patch && patch.selection!.join() !== this.state.selection.join()) || ("measureId" in patch && patch.measureId !== this.state.measureId);
    if (this.state.paused && moved && !("paused" in patch)) patch = { ...patch, paused: false };
    this.state = { ...this.state, ...patch };
    for (const l of this.listeners) l();
  }

  info(text: string) {
    this.set({ message: { text, kind: "info" } });
  }
  error(text: string) {
    this.set({ message: { text, kind: "error" } });
  }

  // ───────────── 적용·Undo ─────────────

  /** 편집 결과를 하나의 트랜잭션으로 적용한다. 실패하면 이유를 보여주고 아무것도 바꾸지 않는다. */
  apply(r: ed.EditResult, label: string, extra: Partial<AppState> = {}): boolean {
    if (!r.ok) {
      this.error(r.message);
      return false;
    }
    if (r.commands.length === 0) return true;
    return this.run(r.commands, label, {
      ...(r.cursor ? { cursor: r.cursor } : {}),
      ...(r.selectEventId ? { selection: [r.selectEventId], noteId: null } : {}),
      ...extra,
    });
  }

  run(commands: Command[], label: string, extra: Partial<AppState> = {}): boolean {
    const res = execute(this.state.editor, commands, label);
    if (!res.ok) {
      this.error(res.errors.map((e) => e.message).join(" / "));
      return false;
    }
    this.set({ editor: res.state, issues: res.issues, message: null, save: "unsaved", ...extra });
    this.sanitizeSelection();
    this.scheduleSave();
    return true;
  }

  undo() {
    if (!canUndo(this.state.editor)) return this.info("되돌릴 작업이 없습니다.");
    const label = this.state.editor.undoStack.at(-1)!.label;
    this.set({ editor: undo(this.state.editor), save: "unsaved", message: { text: `되돌림: ${label}`, kind: "info" } });
    this.sanitizeSelection();
    this.scheduleSave();
  }
  redo() {
    if (!canRedo(this.state.editor)) return this.info("다시 할 작업이 없습니다.");
    const label = this.state.editor.redoStack.at(-1)!.label;
    this.set({ editor: redo(this.state.editor), save: "unsaved", message: { text: `다시 실행: ${label}`, kind: "info" } });
    this.sanitizeSelection();
    this.scheduleSave();
  }

  /** Undo 등으로 사라진 이벤트·마디를 선택에서 뺀다. */
  private sanitizeSelection() {
    const p = this.project;
    const selection = this.state.selection.filter((id) => ed.locateEvent(p, id));
    const measureId = p.measures.some((m) => m.id === this.state.measureId) ? this.state.measureId : (p.measures[0]?.id ?? null);
    let cursor = this.state.cursor;
    if (cursor && (!ed.locateVoice(p, cursor.voiceId) || !p.measures.some((m) => m.id === cursor!.measureId))) cursor = firstVoiceCursor(p);
    if (!cursor) cursor = firstVoiceCursor(p);
    const noteId = this.state.noteId && ed.locateNote(p, this.state.noteId) ? this.state.noteId : null;
    if (selection.length !== this.state.selection.length || measureId !== this.state.measureId || cursor !== this.state.cursor || noteId !== this.state.noteId)
      this.set({ selection, measureId, cursor, noteId });
  }

  // ───────────── 저장 ─────────────

  private scheduleSave() {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => void this.saveNow(), 600);
  }

  async saveNow() {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    const p = this.project;
    if (p.revision === this.lastSavedRevision && this.state.save === "saved") return;
    this.set({ save: "saving" });
    try {
      await saveProject(p);
      this.lastSavedRevision = p.revision;
      // 버전 기록: 마지막 기록 뒤 10분이 지났고 내용이 바뀌었으면 자동으로 남긴다. 실패해도 저장은 성공으로 둔다.
      void maybeAutoVersion(p).catch(() => undefined);
      // 저장 중에 더 편집했으면 '저장 안 됨'으로 남긴다.
      this.set({ save: this.project === p ? "saved" : "unsaved" });
      if (this.project !== p) this.scheduleSave();
    } catch (e) {
      this.set({ save: "failed", message: { text: `자동 저장 실패: ${(e as Error).message}`, kind: "error" } });
    }
  }

  get pendingSave() {
    return this.state.save !== "saved";
  }

  // ───────────── 선택 ─────────────

  selectEvent(eventId: Id, opts: { noteId?: Id | null; extend?: boolean } = {}) {
    const p = this.project;
    const loc = ed.locateEvent(p, eventId);
    if (!loc) return;
    let selection = [eventId];
    if (opts.extend && this.state.selection.length > 0) {
      const anchor = this.state.selection[0]!;
      const aLoc = ed.locateEvent(p, anchor);
      if (aLoc && aLoc.voice.id === loc.voice.id) {
        const list = ed.orderedEvents(p, loc.voice).map((e) => e.id);
        const a = list.indexOf(anchor);
        const b = list.indexOf(eventId);
        selection = list.slice(Math.min(a, b), Math.max(a, b) + 1);
        if (a > b) selection.reverse();
      }
    }
    this.set({
      selection,
      noteId: opts.noteId ?? null,
      measureId: loc.event.position.measureId,
      cursor: { voiceId: loc.voice.id, measureId: loc.event.position.measureId, offset: loc.event.position.offset },
      voice: loc.voice.number,
      message: null,
    });
  }

  selectMeasureStart(staffId: Id, measureId: Id) {
    const p = this.project;
    for (const part of p.parts)
      for (const s of part.staves)
        if (s.id === staffId) {
          const voice = s.voices.find((v) => v.number === this.state.voice) ?? s.voices[0]!;
          this.set({ selection: [], noteId: null, measureId, cursor: { voiceId: voice.id, measureId, offset: ZERO }, message: null });
          return;
        }
  }

  selectAllInVoice() {
    const c = this.state.cursor;
    if (!c) return;
    const v = ed.locateVoice(this.project, c.voiceId);
    if (!v) return;
    const list = ed.orderedEvents(this.project, v.voice).map((e) => e.id);
    if (list.length) this.set({ selection: list, noteId: null });
  }

  clearSelection() {
    this.set({ selection: [], noteId: null });
  }

  get primary(): Id | null {
    return this.state.selection.at(-1) ?? null;
  }

  // ───────────── 입력 ─────────────

  private keyFifthsAtCursor(): number {
    const c = this.state.cursor;
    if (!c) return 0;
    const p = this.project;
    const tl = buildTimeline(p);
    const v = ed.locateVoice(p, c.voiceId);
    const concert = tl.keySignatureAt(tl.measureIndex.get(c.measureId) ?? 0).fifths;
    return v ? writtenKeyFifths(concert, v.part) : concert;
  }

  enterLetter(step: Step, addToChord: boolean) {
    const c = this.state.cursor;
    if (!c) return this.error("먼저 악보에서 입력할 위치를 누르세요.");
    if (this.concertPart(c.voiceId)) {
      // 실음 보기: 음이름은 보이는 음(실음) 기준으로 고르고 기보음으로 바꿔 저장한다.
      this.enterDisplayedPitch(ed.pitchForLetter(this.viewProject, this.cursorForPitch(), step), addToChord);
      return;
    }
    const pitch = ed.pitchForLetter(this.project, this.cursorForPitch(), step);
    this.enterPitch(pitch, addToChord);
  }

  // ───────────── 실음 보기 (M3-c) ─────────────

  private viewCache: { src: Project; view: Project } | null = null;
  /** 화면에 그릴 프로젝트: 실음 보기면 이조 악기를 실음으로 바꾼 사본. ID는 같다. */
  get viewProject(): Project {
    const p = this.project;
    if (!this.state.concertPitch) return p;
    if (this.viewCache?.src !== p) this.viewCache = { src: p, view: concertPitchView(p) };
    return this.viewCache.view;
  }

  toggleConcertPitch() {
    const on = !this.state.concertPitch;
    this.set({ concertPitch: on, message: { kind: "info", text: on ? "실음 보기: 이조 악기를 실제 소리 높이로 표시합니다. 저장은 기보음으로 합니다." : "기보음 보기" } });
  }

  /** 실음 보기에서 이 성부의 파트가 기보음과 다르게 보이면 그 파트. */
  private concertPart(voiceId: Id | undefined): Part | null {
    if (!this.state.concertPitch || !voiceId) return null;
    const v = ed.locateVoice(this.project, voiceId);
    return v && showsConcertDifferently(v.part.instrument.transposition) ? v.part : null;
  }

  /** 화면에 보이는 음높이(실음 보기면 실음)로 입력한다. */
  enterDisplayedPitch(pitch: Pitch, addToChord: boolean) {
    const sel = this.primary;
    const voiceId = addToChord && sel ? ed.locateEvent(this.project, sel)?.voice.id : this.state.inputMode ? this.state.cursor?.voiceId : sel ? ed.locateEvent(this.project, sel)?.voice.id : this.state.cursor?.voiceId;
    const part = this.concertPart(voiceId);
    if (part) {
      const t = part.instrument.transposition;
      pitch = transposePitch(pitch, { diatonic: -t.diatonic, chromatic: -t.chromatic });
    }
    this.enterPitch(pitch, addToChord);
  }

  /** 음이름 옥타브 추정 기준: 선택한 음표가 있으면 그 음표 위치. */
  private cursorForPitch(): ed.Cursor {
    return this.state.cursor!;
  }

  enterPitch(pitch: Pitch, addToChord: boolean) {
    const p = this.project;
    const sel = this.primary;
    if (addToChord) {
      if (!sel) return this.error("화음을 만들 음표를 먼저 선택하세요.");
      this.apply(ed.addPitchToEvent(p, sel, pitch, ids), "화음 음 추가");
      this.preview(pitch);
      return;
    }
    if (this.state.inputMode) {
      const c = this.state.cursor;
      if (!c) return this.error("먼저 악보에서 입력할 위치를 누르세요.");
      if (this.apply(ed.enterAtCursor(p, c, { kind: "chord", pitches: [pitch] }, this.state.duration, ids), "음표 입력")) this.preview(pitch);
      return;
    }
    // 입력 모드가 아니면 선택한 음표의 음높이를 바꾼다 (길이 유지).
    if (!sel) return this.error("음표를 선택하거나 N 키로 입력 모드를 켜세요.");
    const loc = ed.locateEvent(p, sel);
    if (!loc) return;
    const cursor = { voiceId: loc.voice.id, measureId: loc.event.position.measureId, offset: loc.event.position.offset };
    const r = ed.enterAtCursor(p, cursor, { kind: "chord", pitches: [pitch] }, loc.event.duration, ids);
    if (this.apply(r, "음높이 변경", { cursor })) this.preview(pitch);
  }

  enterRest() {
    const c = this.state.cursor;
    if (this.state.inputMode) {
      if (!c) return this.error("먼저 악보에서 입력할 위치를 누르세요.");
      this.apply(ed.enterAtCursor(this.project, c, { kind: "rest" }, this.state.duration, ids), "쉼표 입력");
    } else this.deleteSelection();
  }

  /** 가상 건반: 실음 MIDI 번호 → 기보음 철자. 이조 악기는 기보음으로 바꾼다. */
  enterMidi(midi: number, addToChord: boolean) {
    const c = this.state.cursor;
    const p = this.project;
    const v = c ? ed.locateVoice(p, c.voiceId) : null;
    const tl = buildTimeline(p);
    const concertFifths = tl.keySignatureAt(c ? (tl.measureIndex.get(c.measureId) ?? 0) : 0).fifths;
    let pitch = ed.spellMidi(midi, concertFifths);
    const t = v?.part.instrument.transposition;
    if (t && (t.chromatic !== 0 || t.diatonic !== 0)) pitch = transposePitch(pitch, { diatonic: -t.diatonic, chromatic: -t.chromatic });
    this.enterPitch(pitch, addToChord);
  }

  setDuration(value: Duration["value"]) {
    const d: Duration = { value, dots: 0 };
    if (!this.state.inputMode && this.state.selection.length) {
      const sel = this.primary!;
      const loc = ed.locateEvent(this.project, sel);
      // 잇단음표 구성원을 고른 채 길이를 고르면 묶음 전체 길이를 바꾼다.
      if (loc?.event.tupletGroupId) this.apply(ed.changeTupletSpan(this.project, sel, d, ids), "잇단음표 길이 변경");
      else if (loc) this.apply(ed.changeDuration(this.project, sel, { ...d, dots: loc.event.duration.dots }, ids), "길이 변경");
      return;
    }
    // 새 음길이를 고르면 점은 해제한다 (점음표는 다시 . 키로 켠다).
    this.set({ duration: d });
  }

  toggleDot() {
    if (!this.state.inputMode && this.state.selection.length) {
      const sel = this.primary!;
      const loc = ed.locateEvent(this.project, sel);
      if (loc) this.apply(ed.changeDuration(this.project, sel, { value: loc.event.duration.value, dots: loc.event.duration.dots ? 0 : 1 }, ids), "점음표");
      return;
    }
    this.set({ duration: { ...this.state.duration, dots: this.state.duration.dots ? 0 : 1 } });
  }

  /** 이 오선에서 지금 입력할 성부. 없으면 만든다(작업 하나로 기록). */
  voiceIn(staffId: Id): Id | null {
    const r = ed.voiceForStaff(this.project, staffId, this.state.voice, ids);
    if (!r) return null;
    if (r.commands.length && !this.run(r.commands, `성부 ${this.state.voice} 추가`)) return null;
    return r.voiceId;
  }

  /** 성부 바꾸기 (Alt+1~4). 커서는 같은 오선·같은 위치에서 그 성부로 옮긴다. */
  setVoice(n: number) {
    if (n < 1 || n > 4) return;
    this.set({ voice: n });
    const c = this.state.cursor;
    const loc = c ? ed.locateVoice(this.project, c.voiceId) : null;
    if (!c || !loc) return;
    if (loc.voice.number === n) return;
    const voiceId = this.voiceIn(loc.staff.id);
    if (voiceId) this.set({ cursor: { ...c, voiceId }, selection: [], noteId: null, voice: n });
  }

  /** 수동 빔: 선택한 음들에 적용. */
  setBeam(mode: "auto" | "break" | "join") {
    if (!this.state.selection.length) return this.error("빔을 바꿀 음표를 선택하세요.");
    const label = { auto: "빔 자동", break: "빔 끊기", join: "빔 잇기" }[mode];
    this.apply(ed.setBeamMode(this.project, this.state.selection, mode), label, { selection: this.state.selection });
  }

  // ───────────── 표현 기호 (M3-b) ─────────────

  private withSelection(what: string): Id[] | null {
    if (!this.state.selection.length) {
      this.error(`${what}을(를) 붙일 음표를 먼저 선택하세요.`);
      return null;
    }
    return this.state.selection;
  }

  toggleMark(mark: EventMark) {
    const sel = this.withSelection("기호");
    if (sel) this.apply(ed.toggleEventMark(this.project, sel, mark), `기호 ${MARK_LABEL[mark]}`, { selection: sel });
  }

  addRangeMark(spec: ed.RangeMarkSpec) {
    const sel = this.withSelection("기호");
    if (!sel) return;
    const label =
      spec.kind === "slur" ? "이음줄" : spec.kind === "pedal" ? "페달" : spec.kind === "octave" ? `옥타브 선 ${spec.shift}` : spec.type === "crescendo" ? "크레셴도" : "디미누엔도";
    this.apply(ed.addRangeMark(this.project, sel, spec, ids), label, { selection: sel });
  }

  setDynamic(value: DynamicValue) {
    const sel = this.withSelection("셈여림");
    if (sel) this.apply(ed.setDynamic(this.project, sel, value, ids), `셈여림 ${value}`, { selection: sel });
  }

  addText(text: string, placement: "above" | "below") {
    const sel = this.withSelection("글자");
    if (sel) this.apply(ed.addText(this.project, sel, text, placement, ids), `글자 "${text.trim()}"`, { selection: sel });
  }

  clearMarks() {
    const sel = this.withSelection("기호");
    if (sel) this.apply(ed.clearMarks(this.project, sel), "기호 지우기", { selection: sel });
  }

  /** 선택한 마디의 구조 표시(세로줄·도돌이표·번호 괄호·Segno·Coda·지시). */
  setMeasureStructure(patch: Extract<Command, { type: "setMeasureStructure" }>["patch"], label: string) {
    const measureId = this.state.measureId;
    if (!measureId) return this.error("마디를 먼저 선택하세요.");
    this.run([{ type: "setMeasureStructure", measureId, patch }], label);
  }

  /** 지금 성부(커서가 있는 성부)의 쉼표 숨기기·보이기. */
  toggleHideRests() {
    const c = this.state.cursor;
    const loc = c ? ed.locateVoice(this.project, c.voiceId) : null;
    if (!loc) return this.error("성부를 먼저 고르세요.");
    const hide = !loc.voice.hideRests;
    this.apply(ed.setVoiceHideRests(this.project, loc.voice.id, hide), hide ? `성부 ${loc.voice.number} 쉼표 숨기기` : `성부 ${loc.voice.number} 쉼표 보이기`);
  }

  /** 선택한 음표를 n번 성부로 옮긴다 (Alt+Shift+1~4). */
  moveSelectionToVoice(n: number) {
    if (!this.state.selection.length) return this.error("옮길 음표를 선택하세요.");
    if (this.apply(ed.moveToVoice(this.project, this.state.selection, n, ids), `성부 ${n}(으)로 옮기기`)) this.set({ voice: n });
  }

  /** 겹점 켜기·끄기. 선택한 음표가 있으면 그 길이를 바꾼다. */
  toggleDoubleDot() {
    if (!this.state.inputMode && this.state.selection.length) {
      const sel = this.primary!;
      const loc = ed.locateEvent(this.project, sel);
      if (loc) this.apply(ed.changeDuration(this.project, sel, { value: loc.event.duration.value, dots: loc.event.duration.dots === 2 ? 0 : 2 }, ids), "겹점음표");
      return;
    }
    this.set({ duration: { ...this.state.duration, dots: this.state.duration.dots === 2 ? 0 : 2 } });
  }

  /** 잇단음표 만들기: 현재 음길이 동안 actual:normal 묶음을 커서 위치에 만들고 입력 모드로 들어간다. */
  createTuplet(actual: number, normal: number) {
    const c = this.state.cursor;
    if (!c) return this.error("먼저 악보에서 입력할 위치를 누르세요.");
    if (this.apply(ed.createTuplet(this.project, c, this.state.duration, { actual, normal }, ids), `${actual}:${normal} 잇단음표`))
      this.set({ inputMode: true });
  }

  /** 붙임줄 켜기·끄기 (T). 선택한 음(화음 안 한 음을 골랐으면 그 음만)에 적용한다. */
  toggleTie() {
    const sel = this.primary;
    if (!sel) return this.error("붙임줄을 달 음표를 먼저 선택하세요.");
    this.apply(ed.toggleTie(this.project, sel, this.state.noteId, this.state.duration, ids), "붙임줄");
  }

  toggleInputMode(on?: boolean) {
    this.set({ inputMode: on ?? !this.state.inputMode });
  }

  // ───────────── 일괄 편집 (선택 범위 전체) ─────────────

  shiftSelection(semitones: number) {
    const r = ed.shiftEvents(this.project, this.state.selection, semitones);
    if (!r.ok) return this.error(r.message);
    if (this.run(r.commands, Math.abs(semitones) === 12 ? "옥타브 이동" : "반음 이동")) this.previewSelection();
  }

  setAlter(alter: number) {
    if (this.state.selection.some((id) => this.concertPart(ed.locateEvent(this.project, id)?.voice.id)))
      return this.error("실음 보기에서는 이조 악기의 임시표를 직접 바꿀 수 없습니다. ↑↓ 반음 이동을 쓰거나 기보음 보기로 바꾸세요.");
    const r = ed.setAlterMany(this.project, this.state.selection, alter);
    if (!r.ok) return this.error(r.message);
    if (this.run(r.commands, "임시표")) this.previewSelection();
  }

  deleteSelection() {
    const p = this.project;
    if (this.state.noteId && this.state.selection.length === 1) {
      const loc = ed.locateNote(p, this.state.noteId);
      if (loc?.event.kind === "chord" && loc.event.notes.length > 1) {
        this.apply(ed.deleteNote(p, this.state.noteId, ids), "화음 음 삭제");
        return;
      }
    }
    const chordIds = this.state.selection.filter((id) => ed.locateEvent(p, id)?.event.kind === "chord");
    if (!chordIds.length) {
      // 잇단음표 안의 쉼표를 지우면 묶음 전체를 지운다.
      const sel = this.primary;
      const loc = sel ? ed.locateEvent(p, sel) : null;
      if (loc?.event.tupletGroupId) this.apply(ed.removeTuplet(p, sel!, ids), "잇단음표 지우기", { selection: [], noteId: null });
      return;
    }
    const r = ed.withRestFill(p, chordIds.map((eventId) => ({ type: "deleteEvent", eventId }) as Command), ids);
    this.apply(r, chordIds.length > 1 ? `음표 ${chordIds.length}개 삭제` : "음표 삭제", { noteId: null });
  }

  move(dir: 1 | -1, extend: boolean) {
    const sel = this.primary;
    if (!sel) return;
    const n = ed.neighborEvent(this.project, sel, dir);
    if (n) this.selectEvent(n.id, { extend });
  }

  // ───────────── 마디·시간축 ─────────────

  appendMeasure() {
    this.apply(ed.appendMeasures(this.project, 1, ids), "마디 추가");
  }
  insertMeasure() {
    const m = this.state.measureId;
    if (!m) return this.error("마디를 선택하세요.");
    this.apply(ed.insertMeasureBefore(this.project, m, ids), "마디 삽입");
  }
  deleteMeasure() {
    const m = this.state.measureId;
    if (!m) return this.error("마디를 선택하세요.");
    this.apply(ed.deleteMeasures(this.project, [m]), "마디 삭제", { selection: [] });
  }
  setTime(numerator: number, denominator: number) {
    const m = this.state.measureId;
    if (!m) return this.error("마디를 선택하세요.");
    this.apply(ed.changeTimeSignature(this.project, m, numerator, denominator, ids), "박자표 변경");
  }
  setKey(fifths: number, mode: "major" | "minor") {
    const m = this.state.measureId;
    if (!m) return this.error("마디를 선택하세요.");
    this.apply(ed.changeKeySignature(this.project, m, fifths, mode, ids), "조표 변경");
  }
  setTempo(bpm: number) {
    const m = this.state.measureId;
    if (!m) return this.error("마디를 선택하세요.");
    const offset = this.state.cursor?.measureId === m ? this.state.cursor.offset : ZERO;
    this.run([{ type: "setTempo", id: ids(), position: { measureId: m, offset }, bpm, beatUnit: { n: 1, d: 4 } }], "빠르기 변경");
  }
  /** 커서(선택한 음표) 위치부터 그 오선의 음자리표를 바꾼다. 기보음은 그대로이고 표시 위치가 바뀐다. */
  setClef(clef: Clef) {
    const c = this.state.cursor;
    if (!c) return this.error("음자리표를 바꿀 위치를 선택하세요.");
    const v = ed.locateVoice(this.project, c.voiceId);
    if (!v) return;
    this.run([{ type: "setClef", id: ids(), staffId: v.staff.id, position: { measureId: c.measureId, offset: c.offset }, clef }], "음자리표 변경");
  }

  // ───────────── 파트 ─────────────

  /** 악기 추가. 총보 관례 순서(목관·금관·타악기·발현·건반·성악·현)에 맞는 자리에 넣는다. "choir-satb"는 성악 4파트. */
  addPart(instrumentId: string) {
    const p = this.project;
    const list = instrumentId === "choir-satb" ? [...CHOIR_SATB] : [instrumentId];
    const commands: Command[] = [];
    const order = p.parts.map((x) => scoreOrderIndex(x.instrument.id));
    for (const id of list) {
      const part = createPart(id, p.measures[0]!.id, ids);
      const k = scoreOrderIndex(id);
      let index = order.findIndex((o) => o > k);
      if (index < 0) index = order.length;
      order.splice(index, 0, k);
      commands.push({ type: "addPart", part, index });
    }
    const label = instrumentId === "choir-satb" ? "합창 SATB" : createPart(instrumentId, "x", () => "x").name;
    if (this.run(commands, `악기 추가: ${label}`)) {
      if (!this.state.cursor) this.set({ cursor: firstVoiceCursor(this.project) });
    }
  }
  movePart(partId: Id, delta: number) {
    const i = this.project.parts.findIndex((x) => x.id === partId);
    const to = i + delta;
    if (i < 0 || to < 0 || to >= this.project.parts.length) return;
    this.run([{ type: "movePart", partId, toIndex: to }], delta < 0 ? "파트 위로" : "파트 아래로");
  }
  renamePart(partId: Id, name: string, abbreviation: string) {
    const part = this.project.parts.find((x) => x.id === partId);
    if (!part || (part.name === name && part.abbreviation === abbreviation)) return;
    if (!name.trim()) return this.error("파트 이름을 입력하세요.");
    this.run([{ type: "renamePart", partId, name: name.trim(), abbreviation: abbreviation.trim() }], "파트 이름 바꾸기");
  }
  removePart(partId: Id) {
    this.run([{ type: "removePart", partId }], "악기 삭제", { selection: [], noteId: null });
  }
  setTitle(title: string) {
    this.run([{ type: "setTitle", title }], "제목 변경");
  }

  // ───────────── 재생 ─────────────

  /** 재생 버튼: 재생 중이면 정지, 아니면 재생(일시정지였으면 이어서). */
  async togglePlay() {
    if (this.state.playing) return this.stop();
    return this.play();
  }

  /** Space: 재생 중이면 일시정지. */
  async togglePause() {
    if (this.state.playing) return this.pause();
    return this.play();
  }

  private schedule() {
    const n = this.project.measures.length;
    const { loop } = this.state;
    if (!loop) return buildSchedule(this.project);
    // 마디를 지운 뒤에도 구간이 악보 안에 있게 한다
    const from = Math.min(loop.from, n - 1);
    return buildSchedule(this.project, { range: { from, to: Math.min(Math.max(loop.to, from), n - 1) } });
  }

  /** at(초)을 주지 않으면 일시정지 위치, 없으면 선택한 음·마디부터. */
  private async play(at?: number) {
    const p = this.project;
    const schedule = this.schedule();
    let position = at ?? (this.state.paused ? this.state.position : undefined);
    if (position === undefined) {
      let from = ZERO;
      const sel = this.primary;
      const tl = buildTimeline(p);
      if (sel) {
        const loc = ed.locateEvent(p, sel);
        if (loc) from = tl.absolute(loc.event.position);
      } else if (this.state.measureId) from = tl.absolute({ measureId: this.state.measureId, offset: ZERO });
      position = secondsOf(p, schedule, from);
    }
    if (!schedule.notes.some((x) => this.state.loop || x.endSec > position)) return this.info("재생할 음표가 없습니다.");
    this.set({ playing: true, paused: false, position, length: schedule.totalSec });
    this.playingParts = p.parts.map((x) => x.id);
    this.applyMix();
    await this.player.play(
      schedule,
      {
        onLoading: (done, total) => {
          if (done < total) this.info(`음원 불러오는 중 ${done}/${total}`);
          else if (this.state.message?.text.startsWith("음원 불러오는 중")) this.set({ message: null });
        },
        onFallback: () => this.info("일부 악기의 음원을 불러오지 못해 합성음으로 재생합니다."),
        onActive: (active) => this.set({ active }),
        onPosition: (sec, bar) => this.set({ position: sec, bar }),
        onEnd: () => this.set({ playing: false, active: [], position: 0 }),
      },
      { position, loop: !!this.state.loop, countIn: this.state.countIn },
    );
  }

  pause() {
    // 음원을 불러오는 중이면 재생 위치가 없으므로 시작하려던 위치를 지킨다
    const position = this.player.position() ?? this.state.position;
    this.player.stop();
    this.set({ playing: false, paused: true, position, active: [] });
  }

  stop() {
    this.player.stop();
    this.set({ playing: false, paused: false, position: 0, active: [] });
  }

  /** 재생 위치 막대를 옮긴다. */
  seek(sec: number) {
    if (this.state.playing) void this.play(sec);
    else {
      const schedule = this.schedule();
      this.set({ paused: true, position: sec, bar: measureAt(schedule, sec)?.index ?? 0 });
    }
  }

  /** 구간 반복 켜기·끄기·범위 바꾸기. 켤 때는 선택한 음표들의 마디(없으면 지금 마디). */
  setLoop(range: { from: number; to: number } | null | "selection") {
    const p = this.project;
    if (range === "selection") {
      const index = (id: Id) => p.measures.findIndex((m) => m.id === id);
      const picked = this.state.selection.flatMap((id) => ed.locateEvent(p, id)?.event.position.measureId ?? []).map(index);
      const here = Math.max(0, index(this.state.measureId ?? ""));
      range = picked.length ? { from: Math.min(...picked), to: Math.max(...picked) } : { from: here, to: here };
    }
    const playing = this.state.playing;
    if (playing) this.player.stop();
    this.set({ loop: range, playing: false, paused: false, position: 0, active: [] });
    if (playing) void this.play(range ? 0 : undefined);
  }

  setMetronome(on: boolean) {
    this.player.setMetronome(on);
    this.set({ metronome: on });
  }

  /** 재생 중인 일정의 파트 순서. 재생 중에 악기를 지워도 게인이 어긋나지 않게 한다. */
  private playingParts: Id[] = [];

  private applyMix() {
    this.player.setPartGains(partGains(this.playingParts, this.state.mixer));
  }

  setMix(partId: Id, patch: Partial<PartMix>) {
    this.set({ mixer: { ...this.state.mixer, [partId]: { ...DEFAULT_MIX, ...this.state.mixer[partId], ...patch } } });
    this.applyMix();
  }

  resetMix() {
    this.set({ mixer: {} });
    this.applyMix();
  }

  /** 곡 전체(도돌이 포함)를 WAV로 만든다. 믹서 설정은 반영하고 구간 반복·메트로놈은 넣지 않는다. */
  async renderWav(): Promise<Uint8Array | null> {
    const p = this.project;
    const schedule = buildSchedule(p);
    if (!schedule.notes.length) {
      this.info("내보낼 음표가 없습니다.");
      return null;
    }
    // 렌더링 메모리를 생각해 길이를 제한한다
    if (schedule.totalSec > 15 * 60) {
      this.error("15분이 넘는 곡은 아직 WAV로 내보낼 수 없습니다.");
      return null;
    }
    this.info("WAV를 만드는 중입니다…");
    try {
      const gains = partGains(p.parts.map((x) => x.id), this.state.mixer);
      const { wav, failed, scaled } = await this.player.render(schedule, gains, (done, total) => done < total && this.info(`음원 불러오는 중 ${done}/${total}`));
      const notes = [failed.length && "일부 악기는 합성음입니다.", scaled && "소리가 잘리지 않게 전체 음량을 줄였습니다."].filter(Boolean);
      this.info(["WAV 파일을 만들었습니다.", ...notes].join(" "));
      return wav;
    } catch (e) {
      this.error(`내보내기 실패: ${(e as Error).message}`);
      return null;
    }
  }

  setCountIn(on: boolean) {
    this.set({ countIn: on });
  }

  private preview(pitch: Pitch) {
    const c = this.state.cursor;
    const v = c ? ed.locateVoice(this.project, c.voiceId) : null;
    const t = v?.part.instrument.transposition ?? { diatonic: 0, chromatic: 0 };
    const inst = v?.part.instrument;
    void this.player.preview(inst?.unpitched?.midiKey ?? transposeMidi(pitch, t.chromatic), inst?.id);
  }
  private previewSelection() {
    const loc = this.primary ? ed.locateEvent(this.project, this.primary) : null;
    if (loc?.event.kind === "chord") for (const n of loc.event.notes) this.preview(n.pitch);
  }
}

function transposeMidi(p: Pitch, chromatic: number) {
  const base = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[p.step];
  return (p.octave + 1) * 12 + base + p.alter + chromatic;
}

function firstVoiceCursor(p: Project): ed.Cursor | null {
  const v = p.parts[0]?.staves[0]?.voices[0];
  const m = p.measures[0];
  return v && m ? { voiceId: v.id, measureId: m.id, offset: ZERO } : null;
}

export type { Store };

let current: Store | null = null;
export function openStore(project: Project): Store {
  current?.stop();
  current = new Store(project);
  // 시험(E2E)과 디버깅용. 화면에 영향은 없다.
  (window as unknown as { __composer: unknown }).__composer = current;
  return current;
}

export function useStore<T>(store: Store, pick: (s: AppState) => T): T {
  return useSyncExternalStore(store.subscribe, () => pick(store.getState()));
}
