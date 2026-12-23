import * as ed from "@composer-ai/editor";
import { exportMidi, exportMusicXML, MXL_MIME, writeMxl } from "@composer-ai/io";
import {
  BARLINES,
  type BarlineStyle,
  canRedo,
  canUndo,
  CLEFS,
  type Clef,
  DYNAMICS,
  type DynamicValue,
  EVENT_MARKS,
  INSTRUMENTS,
  type InstrumentFamily,
  type Jump,
  type Part,
  JUMP_TEXT,
  JUMPS,
  type NoteValue,
  serializeProject,
  type Step,
} from "@composer-ai/score-model";
import { useEffect, useState } from "react";
import { zipSync } from "fflate";
import { VersionsPanel } from "./Versions";
import { download, safeFileName } from "../download";
import { type Paper, pagesToPdf, pageToPng, parsePageRange, renderPages } from "../render/print";
import { DEFAULT_MIX } from "@composer-ai/audio";
import { MARK_LABEL, type Store, useStore } from "../store";
import { Piano } from "./Piano";
import { ScoreView } from "./ScoreView";

const DURATIONS: { key: string; value: NoteValue; label: string }[] = [
  { key: "7", value: "whole", label: "온음표" },
  { key: "6", value: "half", label: "2분음표" },
  { key: "5", value: "quarter", label: "4분음표" },
  { key: "4", value: "eighth", label: "8분음표" },
  { key: "3", value: "16th", label: "16분음표" },
  { key: "2", value: "32nd", label: "32분음표" },
];

/** 음길이 버튼 그림. 음악 기호 글꼴이 없는 기기(iPhone 등)에서도 보이도록 직접 그린다. */
function NoteIcon({ value }: { value: NoteValue }) {
  const flags = value === "eighth" ? 1 : value === "16th" ? 2 : value === "32nd" ? 3 : 0;
  const hollow = value === "whole" || value === "half";
  return (
    <svg className="note-icon" viewBox="0 0 18 26" width="16" height="23" aria-hidden="true" fill="currentColor" stroke="currentColor">
      <ellipse cx="6" cy="21" rx={hollow ? 4.2 : 4.6} ry={hollow ? 2.9 : 3.4} transform="rotate(-20 6 21)" fill={hollow ? "none" : "currentColor"} strokeWidth={hollow ? 1.8 : 0} />
      {value !== "whole" && <path d="M10.3 20V2" strokeWidth="1.4" fill="none" />}
      {Array.from({ length: flags }, (_, i) => (
        <path key={i} d={`M10.3 ${2 + i * 4.5}c1 3 6 3.5 5 8`} strokeWidth="1.6" fill="none" />
      ))}
    </svg>
  );
}

const KEYS: { fifths: number; label: string }[] = [
  { fifths: -7, label: "C♭ 장조 / a♭ 단조" },
  { fifths: -6, label: "G♭ 장조 / e♭ 단조" },
  { fifths: -5, label: "D♭ 장조 / b♭ 단조" },
  { fifths: -4, label: "A♭ 장조 / f 단조" },
  { fifths: -3, label: "E♭ 장조 / c 단조" },
  { fifths: -2, label: "B♭ 장조 / g 단조" },
  { fifths: -1, label: "F 장조 / d 단조" },
  { fifths: 0, label: "C 장조 / a 단조" },
  { fifths: 1, label: "G 장조 / e 단조" },
  { fifths: 2, label: "D 장조 / b 단조" },
  { fifths: 3, label: "A 장조 / f♯ 단조" },
  { fifths: 4, label: "E 장조 / c♯ 단조" },
  { fifths: 5, label: "B 장조 / g♯ 단조" },
  { fifths: 6, label: "F♯ 장조 / d♯ 단조" },
  { fifths: 7, label: "C♯ 장조 / a♯ 단조" },
];

const TIMES = ["2/4", "3/4", "4/4", "5/4", "6/8", "9/8", "12/8", "2/2", "3/8"];

const CLEF_OPTIONS: { key: keyof typeof CLEFS; label: string }[] = [
  { key: "treble", label: "높은음자리표" },
  { key: "bass", label: "낮은음자리표" },
  { key: "alto", label: "가온음자리표(알토)" },
  { key: "tenor", label: "가온음자리표(테너)" },
  { key: "treble8vb", label: "높은음자리표 8vb" },
];

const SAVE_LABEL = { saved: "저장됨", saving: "저장 중…", failed: "저장 실패", unsaved: "저장 대기" } as const;

export function Editor({ store, onHome, onReopen, onOpenProject }: { store: Store; onHome: () => void; onReopen: () => void; onOpenProject: (id: string) => void }) {
  const s = useStore(store, (x) => x);
  const hideRests = (() => { const c = s.cursor; return !!(c && ed.locateVoice(s.editor.project, c.voiceId)?.voice.hideRests); })();
  const p = s.editor.project;
  const [panel, setPanel] = useState<"none" | "score" | "parts" | "file" | "marks" | "versions">("none");

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => handleKey(store, e);
    window.addEventListener("keydown", onKey);
    const beforeUnload = (e: BeforeUnloadEvent) => {
      if (store.pendingSave) {
        void store.saveNow();
        e.preventDefault();
      }
    };
    window.addEventListener("beforeunload", beforeUnload);
    // iOS는 앱을 닫을 때 beforeunload가 오지 않을 수 있다. 화면이 가려지면 기다리지 않고 저장한다.
    const flush = () => {
      if (store.pendingSave) void store.saveNow();
    };
    const onHidden = () => document.visibilityState === "hidden" && flush();
    document.addEventListener("visibilitychange", onHidden);
    window.addEventListener("pagehide", flush);
    return () => {
      document.removeEventListener("visibilitychange", onHidden);
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("beforeunload", beforeUnload);
    };
  }, [store]);

  const exportFile = (kind: "project" | "musicxml" | "mxl" | "midi") => {
    const name = safeFileName(p.title);
    try {
      if (kind === "project") download(`${name}.cai.json`, serializeProject(p), "application/json");
      else if (kind === "musicxml") download(`${name}.musicxml`, exportMusicXML(p), "application/vnd.recordare.musicxml+xml");
      else if (kind === "mxl") download(`${name}.mxl`, writeMxl(exportMusicXML(p)), MXL_MIME);
      else download(`${name}.mid`, exportMidi(p), "audio/midi");
      store.info("파일을 만들었습니다. 브라우저의 다운로드 목록을 확인하세요.");
    } catch (e) {
      store.error(`내보내기 실패: ${(e as Error).message}`);
    }
  };

  const [rendering, setRendering] = useState(false);
  const exportWav = async () => {
    setRendering(true);
    const wav = await store.renderWav();
    if (wav) download(`${safeFileName(p.title)}.wav`, wav, "audio/wav");
    setRendering(false);
  };

  const [paper, setPaper] = useState<Paper>("A4");
  const [pageText, setPageText] = useState("");
  const [printing, setPrinting] = useState(false);
  const exportPrint = async (kind: "pdf" | "png") => {
    const name = safeFileName(p.title);
    setPrinting(true);
    store.info(kind === "pdf" ? "PDF를 만드는 중입니다…" : "PNG를 만드는 중입니다…");
    let pages: Awaited<ReturnType<typeof renderPages>> | null = null;
    try {
      pages = await renderPages(p, paper);
      const count = pages.svgs.length;
      const pick = parsePageRange(pageText, count);
      if (!pick) {
        store.error(`페이지는 1~${count} 안에서 "1", "2-3", "1,3" 처럼 적으세요. 비우면 전체입니다.`);
        return;
      }
      if (kind === "pdf") {
        const all = pages.svgs;
        pages.svgs = pick.map((i) => all[i - 1]!);
        download(`${name}.pdf`, await pagesToPdf(pages), "application/pdf");
      } else if (pick.length === 1) {
        download(`${name}${count > 1 ? `-${pick[0]}` : ""}.png`, await pageToPng(pages.svgs[pick[0]! - 1]!, paper), "image/png");
      } else {
        const files: Record<string, Uint8Array> = {};
        for (const i of pick) files[`${name}-${String(i).padStart(2, "0")}.png`] = await pageToPng(pages.svgs[i - 1]!, paper);
        download(`${name}-png.zip`, zipSync(files, { level: 0 }), "application/zip");
      }
      store.info(`${kind.toUpperCase()} 파일을 만들었습니다 (${paper}, 전체 ${count}쪽 중 ${pick.length}쪽). 브라우저의 다운로드 목록을 확인하세요.`);
    } catch (e) {
      store.error(`내보내기 실패: ${(e as Error).message}`);
    } finally {
      pages?.dispose();
      setPrinting(false);
    }
  };

  const goHome = async () => {
    store.stop();
    await store.saveNow();
    onHome();
  };

  return (
    <div className="editor">
      <header className="topbar">
        <button onClick={goHome} aria-label="홈으로">← 홈</button>
        <input
          className="title-input"
          aria-label="작품 제목"
          defaultValue={p.title}
          key={p.title}
          onBlur={(e) => e.target.value.trim() && e.target.value !== p.title && store.setTitle(e.target.value.trim())}
          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
        />
        <span className={`save-status ${s.save}`} data-testid="save-status">{SAVE_LABEL[s.save]}</span>
        <div className="spacer" />
        <button onClick={() => store.undo()} disabled={!canUndo(s.editor)} title="되돌리기 (Ctrl+Z)">↶</button>
        <button onClick={() => store.redo()} disabled={!canRedo(s.editor)} title="다시 실행 (Ctrl+Y)">↷</button>
        <button className={`top-play ${s.playing ? "on" : ""}`} onClick={() => void store.togglePlay()} title="재생/정지 (Space는 일시정지)">{s.playing ? "■ 정지" : "▶ 재생"}</button>
        <button className={panel === "versions" ? "on" : ""} onClick={() => setPanel(panel === "versions" ? "none" : "versions")}>버전</button>
        <button onClick={() => setPanel(panel === "file" ? "none" : "file")}>파일</button>
      </header>

      <Transport store={store} />

      <div className="toolbar" role="toolbar" aria-label="음표 입력">
        <button className={s.inputMode ? "on" : ""} onClick={() => store.toggleInputMode()} title="입력 모드 (N)">✎ 입력{s.inputMode ? " 켜짐" : " 꺼짐"}</button>
        {DURATIONS.map((d) => (
          <button
            key={d.value}
            className={`dur ${s.duration.value === d.value ? "on" : ""}`}
            title={`${d.label} (${d.key})`}
            aria-label={d.label}
            onClick={() => store.setDuration(d.value)}
          >
            <NoteIcon value={d.value} />
          </button>
        ))}
        <button className={s.duration.dots === 1 ? "on" : ""} onClick={() => store.toggleDot()} title="점음표 (.)" aria-label="점음표">•</button>
        <button className={s.duration.dots === 2 ? "on" : ""} onClick={() => store.toggleDoubleDot()} title="겹점음표 (Shift+.)" aria-label="겹점음표">••</button>
        <select
          aria-label="잇단음표"
          title="잇단음표: 현재 음길이 동안 (Shift+2~7)"
          value=""
          onChange={(e) => {
            let v = e.target.value;
            if (v === "custom") v = window.prompt("잇단음표 비율 (음표 수:차지하는 박 수), 예: 5:4, 9:8", "5:4") ?? "";
            const [a, n] = v.split(":").map((x) => Number(x.trim()));
            if (a && n) store.createTuplet(a, n);
            else if (v) store.error("비율은 5:4처럼 두 정수로 적으세요.");
          }}
        >
          <option value="">잇단음표…</option>
          {TUPLETS.map((t) => (
            <option key={t.ratio} value={t.ratio}>{t.label}</option>
          ))}
          <option value="custom">직접 입력 (n:m)…</option>
        </select>
        <button onClick={() => store.enterRest()} title="쉼표 (0)">쉼표</button>
        <span className="sep" />
        <span className="voices" role="group" aria-label="성부">
          {[1, 2, 3, 4].map((n) => (
            <button key={n} className={`voice v${n}btn ${s.voice === n ? "on" : ""}`} onClick={() => store.setVoice(n)} title={`성부 ${n} (Alt+${n})`} aria-label={`성부 ${n}`}>
              {n}
            </button>
          ))}
          <button className={hideRests ? "on" : ""} onClick={() => store.toggleHideRests()} title="지금 성부의 쉼표 숨기기·보이기">쉼표 숨김</button>
        </span>
        <select
          aria-label="빔"
          title="선택한 음표의 빔"
          value=""
          onChange={(e) => e.target.value && store.setBeam(e.target.value as "auto" | "break" | "join")}
        >
          <option value="">빔…</option>
          <option value="join" title="앞 음과 잇기. 여러 음을 골랐으면 하나의 빔으로">잇기</option>
          <option value="break" title="이 음에서 빔을 끊고 새로 시작">끊기</option>
          <option value="auto">자동</option>
        </select>
        <button onClick={() => store.toggleTie()} title="붙임줄 (T)" aria-label="붙임줄">⁀</button>
        <span className="sep" />
        <button onClick={() => store.setAlter(1)} title="올림표 (+)" aria-label="올림표">♯</button>
        <button onClick={() => store.setAlter(0)} title="제자리표 (=)" aria-label="제자리표">♮</button>
        <button onClick={() => store.setAlter(-1)} title="내림표 (-)" aria-label="내림표">♭</button>
        <button onClick={() => store.shiftSelection(12)} title="옥타브 올림 (Ctrl+↑)">8va↑</button>
        <button onClick={() => store.shiftSelection(-12)} title="옥타브 내림 (Ctrl+↓)">8va↓</button>
        <button onClick={() => store.deleteSelection()} title="삭제 (Delete)">삭제</button>
        <span className="sep" />
        <button onClick={() => setPanel(panel === "marks" ? "none" : "marks")} aria-pressed={panel === "marks"}>기호</button>
        <button onClick={() => setPanel(panel === "score" ? "none" : "score")}>마디·조표·박자</button>
        <button onClick={() => setPanel(panel === "parts" ? "none" : "parts")}>악기</button>
        <span className="sep" />
        <button
          onClick={() => store.toggleConcertPitch()}
          aria-pressed={s.concertPitch}
          title="이조 악기를 실제 소리 높이로 보기 / 기보음으로 보기"
        >
          {s.concertPitch ? "실음 보기" : "기보음 보기"}
        </button>
        <button onClick={() => store.set({ zoom: Math.max(0.6, s.zoom - 0.15) })} aria-label="축소">−</button>
        <button onClick={() => store.set({ zoom: Math.min(2, s.zoom + 0.15) })} aria-label="확대">＋</button>
      </div>

      {panel === "score" && <ScorePanel store={store} />}
      {panel === "marks" && <MarksPanel store={store} />}
      {panel === "parts" && <PartsPanel store={store} />}
      {panel === "file" && (
        <div className="panel">
          <button onClick={() => void store.saveNow()}>지금 저장 (Ctrl+S)</button>
          <button onClick={() => exportFile("project")}>프로젝트 파일(.cai.json)</button>
          <button onClick={() => exportFile("musicxml")}>MusicXML</button>
          <button onClick={() => exportFile("mxl")}>MusicXML 압축(.mxl)</button>
          <button onClick={() => exportFile("midi")}>MIDI</button>
          <button disabled={rendering} onClick={() => void exportWav()} title="지금 믹서 설정으로 곡 전체를 녹음한 소리 파일">WAV(소리)</button>
          <span className="sep" aria-hidden="true">|</span>
          <label>
            용지{" "}
            <select aria-label="용지" value={paper} onChange={(e) => setPaper(e.target.value as Paper)}>
              <option value="A4">A4 세로</option>
              <option value="Letter">Letter 세로</option>
            </select>
          </label>
          <label>
            페이지{" "}
            <input aria-label="페이지" className="page-range" placeholder="전체" value={pageText} onChange={(e) => setPageText(e.target.value)} />
          </label>
          <button disabled={printing} onClick={() => void exportPrint("pdf")}>PDF</button>
          <button disabled={printing} onClick={() => void exportPrint("png")}>PNG</button>
        </div>
      )}

      {panel === "versions" && <VersionsPanel store={store} onReopen={onReopen} onOpenCopy={onOpenProject} />}

      {s.message && (
        <div className={`banner ${s.message.kind}`} role={s.message.kind === "error" ? "alert" : "status"} data-testid="message">
          {s.message.text}
          <button className="x" onClick={() => store.set({ message: null })} aria-label="닫기">×</button>
        </div>
      )}

      <main className="score-area">
        {p.parts.length === 0 ? (
          <div className="empty">
            <p>아직 악기가 없습니다.</p>
            <button onClick={() => store.addPart("piano")}>피아노 추가</button>
          </div>
        ) : (
          <ScoreView store={store} />
        )}
      </main>

      <footer className="bottom">
        <Piano onKey={(midi, chord) => store.enterMidi(midi, chord)} />
        <div className="hint small">
          N 입력 모드 · A–G 음 입력 · Shift+A–G 화음 · 2–7 음길이 · . 점 · Shift+. 겹점 · Shift+2~7 잇단음표 · 0 쉼표 · T 붙임줄 · S 이음줄 · Alt+1~4 성부 · Alt+Shift+1~4 성부로 옮기기 · ↑↓ 반음 · Ctrl+↑↓ 옥타브 · +/− 임시표 · Shift+클릭 범위 선택 · Ctrl+A 성부 전체 · Space 재생·일시정지 · 소리: 악기별 샘플
        </div>
      </footer>
    </div>
  );
}

/** 음표 기호 버튼의 모양 글자 (자체 디자인: 기호 + 한국어 이름). */
const MARK_GLYPH: Record<(typeof EVENT_MARKS)[number], string> = {
  staccato: "•",
  staccatissimo: "▾",
  accent: ">",
  tenuto: "–",
  marcato: "^",
  fermata: "⌒",
  trill: "tr",
  mordent: "≁",
  "inverted-mordent": "∿",
  turn: "∽",
};
const BARLINE_LABEL: Record<BarlineStyle, string> = { regular: "보통", double: "겹세로줄", final: "끝세로줄", dashed: "점선", heavy: "굵은 세로줄" };
const ENDINGS = [[1], [2], [3], [1, 2]];

function MarksPanel({ store }: { store: Store }) {
  const measureId = useStore(store, (s) => s.measureId);
  const p = useStore(store, (s) => s.editor.project);
  const selection = useStore(store, (s) => s.selection);
  const m = p.measures.find((x) => x.id === measureId);
  const idx = m ? p.measures.indexOf(m) : -1;
  const [text, setText] = useState("");
  const [above, setAbove] = useState(true);
  const inSel = ed.marksInSelection(p, selection);
  return (
    <div className="panel marks-panel" data-testid="marks-panel">
      <div className="group" role="group" aria-label="음표 기호">
        <span className="glabel">음표 기호</span>
        {EVENT_MARKS.map((mk) => (
          <button key={mk} onClick={() => store.toggleMark(mk)} title={`${MARK_LABEL[mk]} (선택한 음표에 켜기/끄기)`} aria-label={MARK_LABEL[mk]}>
            <span className="glyph">{MARK_GLYPH[mk]}</span> {MARK_LABEL[mk]}
          </button>
        ))}
      </div>
      <div className="group" role="group" aria-label="셈여림과 범위 기호">
        <span className="glabel">셈여림·범위</span>
        <select aria-label="셈여림" value="" onChange={(e) => e.target.value && store.setDynamic(e.target.value as DynamicValue)}>
          <option value="">셈여림…</option>
          {DYNAMICS.map((d) => (
            <option key={d} value={d}>{d}</option>
          ))}
        </select>
        <button onClick={() => store.addRangeMark({ kind: "hairpin", type: "crescendo" })} aria-label="크레셴도">&lt; 크레셴도</button>
        <button onClick={() => store.addRangeMark({ kind: "hairpin", type: "diminuendo" })} aria-label="디미누엔도">&gt; 디미누엔도</button>
        <button onClick={() => store.addRangeMark({ kind: "slur" })} title="이음줄 (S)" aria-label="이음줄">◠ 이음줄</button>
        <button onClick={() => store.addRangeMark({ kind: "pedal" })} aria-label="페달">Ped. 페달</button>
        <select
          aria-label="옥타브 선"
          value=""
          onChange={(e) => e.target.value && store.addRangeMark({ kind: "octave", shift: Number(e.target.value) as 8 | -8 | 15 | -15 })}
        >
          <option value="">옥타브 선…</option>
          <option value="8">8va (한 옥타브 위)</option>
          <option value="-8">8vb (한 옥타브 아래)</option>
          <option value="15">15ma (두 옥타브 위)</option>
          <option value="-15">15mb (두 옥타브 아래)</option>
        </select>
      </div>
      <div className="group" role="group" aria-label="글자">
        <span className="glabel">글자</span>
        <input
          aria-label="글자 내용"
          placeholder="예: dolce, rit."
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && text.trim() && (store.addText(text, above ? "above" : "below"), setText(""))}
          style={{ width: "9em" }}
        />
        <label>
          <input type="checkbox" checked={above} onChange={(e) => setAbove(e.target.checked)} /> 위에
        </label>
        <button onClick={() => text.trim() && (store.addText(text, above ? "above" : "below"), setText(""))}>글자 넣기</button>
        <button onClick={() => store.clearMarks()} title="선택 범위에서 시작하는 기호와 선택한 음표의 기호를 지웁니다">기호 지우기</button>
        <span className="hint small" data-testid="marks-in-selection">
          {selection.length ? `선택 범위 기호: ${inSel.length ? inSel.map((x) => (x.kind === "dynamic" ? x.value : x.kind === "text" ? `"${x.text}"` : MARK_KIND[x.kind])).join(", ") : "없음"}` : "음표를 선택하면 기호를 붙일 수 있습니다."}
        </span>
      </div>
      <div className="group" role="group" aria-label="마디 구조">
        <span className="glabel">마디 {idx >= 0 ? `${idx + 1}` : "—"}</span>
        <select
          aria-label="세로줄"
          value={m?.barline ?? ""}
          onChange={(e) => store.setMeasureStructure({ barline: (e.target.value || undefined) as BarlineStyle | undefined }, "세로줄 바꾸기")}
        >
          <option value="">끝 세로줄: 자동</option>
          {BARLINES.map((b) => (
            <option key={b} value={b}>{BARLINE_LABEL[b]}</option>
          ))}
        </select>
        <label>
          <input type="checkbox" aria-label="도돌이 시작" checked={!!m?.repeatStart} onChange={(e) => store.setMeasureStructure({ repeatStart: e.target.checked }, "도돌이 시작")} /> 도돌이 시작 ‖:
        </label>
        <label>
          <input type="checkbox" aria-label="도돌이 끝" checked={!!m?.repeatEnd} onChange={(e) => store.setMeasureStructure({ repeatEnd: e.target.checked }, "도돌이 끝")} /> 도돌이 끝 :‖
        </label>
        <select
          aria-label="번호 괄호"
          value={m?.ending?.join(",") ?? ""}
          onChange={(e) => store.setMeasureStructure({ ending: e.target.value ? e.target.value.split(",").map(Number) : undefined }, "번호 괄호")}
        >
          <option value="">번호 괄호 없음</option>
          {ENDINGS.map((x) => (
            <option key={x.join(",")} value={x.join(",")}>{x.join(", ")}번 괄호</option>
          ))}
        </select>
        <label>
          <input type="checkbox" aria-label="Segno" checked={!!m?.segno} onChange={(e) => store.setMeasureStructure({ segno: e.target.checked }, "Segno")} /> Segno
        </label>
        <label>
          <input type="checkbox" aria-label="Coda" checked={!!m?.coda} onChange={(e) => store.setMeasureStructure({ coda: e.target.checked }, "Coda")} /> Coda
        </label>
        <select aria-label="마디 끝 지시" value={m?.jump ?? ""} onChange={(e) => store.setMeasureStructure({ jump: (e.target.value || undefined) as Jump | undefined }, "마디 끝 지시")}>
          <option value="">마디 끝 지시 없음</option>
          {JUMPS.map((j) => (
            <option key={j} value={j}>{JUMP_TEXT[j]}</option>
          ))}
        </select>
        <span className="hint small">재생에는 아직 반영되지 않습니다(M5).</span>
      </div>
    </div>
  );
}
const MARK_KIND = { hairpin: "헤어핀", pedal: "페달", octave: "옥타브 선", slur: "이음줄" } as const;

const FAMILY_LABEL: Record<InstrumentFamily, string> = {
  woodwind: "목관",
  brass: "금관",
  percussion: "타악기",
  plucked: "발현",
  keyboard: "건반",
  voice: "성악",
  strings: "현",
};

function PartsPanel({ store }: { store: Store }) {
  const p = useStore(store, (s) => s.editor.project);
  const byFamily = new Map<InstrumentFamily, (typeof INSTRUMENTS)[string][]>();
  for (const i of Object.values(INSTRUMENTS)) {
    const f = i.family ?? "keyboard";
    byFamily.set(f, [...(byFamily.get(f) ?? []), i]);
  }
  return (
    <div className="panel parts-panel" data-testid="parts-panel">
      <label>
        악기 추가{" "}
        <select aria-label="추가할 악기" value="" onChange={(e) => e.target.value && store.addPart(e.target.value)}>
          <option value="">선택… (총보 순서 자리에 들어갑니다)</option>
          {[...byFamily].map(([f, list]) => (
            <optgroup key={f} label={FAMILY_LABEL[f]}>
              {list.map((i) => (
                <option key={i.id} value={i.id}>{i.name}</option>
              ))}
              {f === "voice" && <option value="choir-satb">합창 SATB (4파트)</option>}
            </optgroup>
          ))}
        </select>
      </label>
      <ol className="part-list">
        {p.parts.map((part, i) => (
          <PartRow key={part.id} store={store} part={part} first={i === 0} last={i === p.parts.length - 1} />
        ))}
      </ol>
    </div>
  );
}

function PartRow({ store, part, first, last }: { store: Store; part: Part; first: boolean; last: boolean }) {
  const [name, setName] = useState(part.name);
  const [abbr, setAbbr] = useState(part.abbreviation);
  useEffect(() => {
    setName(part.name);
    setAbbr(part.abbreviation);
  }, [part.name, part.abbreviation]);
  const commit = () => store.renamePart(part.id, name, abbr);
  const t = part.instrument.transposition;
  return (
    <li data-testid="part-row">
      <input aria-label={`파트 이름 ${part.name}`} value={name} onChange={(e) => setName(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />
      <input aria-label={`약칭 ${part.name}`} value={abbr} onChange={(e) => setAbbr(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} style={{ width: "5em" }} />
      <span className="hint small">{part.instrument.name}{t.chromatic !== 0 ? " · 이조" : ""}</span>
      <button disabled={first} onClick={() => store.movePart(part.id, -1)} aria-label={`${part.name} 위로`}>↑</button>
      <button disabled={last} onClick={() => store.movePart(part.id, 1)} aria-label={`${part.name} 아래로`}>↓</button>
      <button onClick={() => confirm(`${part.name} 파트를 지울까요? 되돌리기(Ctrl+Z)로 복구할 수 있습니다.`) && store.removePart(part.id)} aria-label={`${part.name} 삭제`}>
        삭제
      </button>
    </li>
  );
}

function ScorePanel({ store }: { store: Store }) {
  const measureId = useStore(store, (s) => s.measureId);
  const p = useStore(store, (s) => s.editor.project);
  const idx = p.measures.findIndex((m) => m.id === measureId);
  const [tempo, setTempo] = useState(100);
  return (
    <div className="panel">
      <span>선택한 마디: {idx >= 0 ? `${idx + 1}번` : "없음"}</span>
      <button onClick={() => store.insertMeasure()}>앞에 마디 삽입</button>
      <button onClick={() => store.appendMeasure()}>끝에 마디 추가</button>
      <button onClick={() => store.deleteMeasure()}>선택 마디 삭제</button>
      <label title="이 마디에서 새 줄을 시작합니다">
        <input
          type="checkbox"
          aria-label="이 마디에서 줄바꿈"
          disabled={idx <= 0}
          checked={!!p.measures[idx]?.systemBreak}
          onChange={(e) => store.setMeasureStructure({ systemBreak: e.target.checked }, e.target.checked ? "줄바꿈" : "줄바꿈 해제")}
        />{" "}
        이 마디에서 줄바꿈
      </label>
      <label title="모든 마디의 음표 가로 간격">
        음표 간격{" "}
        <select
          aria-label="음표 간격"
          value={String(p.layout?.noteSpacing ?? 1)}
          onChange={(e) => store.run([{ type: "setLayout", noteSpacing: Number(e.target.value) }], "음표 간격")}
        >
          <option value="0.8">좁게</option>
          <option value="1">보통(자동)</option>
          <option value="1.3">넓게</option>
          <option value="1.6">아주 넓게</option>
        </select>
      </label>
      <label>
        조표{" "}
        <select aria-label="조표" value="" onChange={(e) => e.target.value !== "" && store.setKey(Number(e.target.value), "major")}>
          <option value="">이 마디부터…</option>
          {KEYS.map((k) => (
            <option key={k.fifths} value={k.fifths}>{k.label}</option>
          ))}
        </select>
      </label>
      <label>
        박자표{" "}
        <select
          aria-label="박자표"
          value=""
          onChange={(e) => {
            const [n, d] = e.target.value.split("/").map(Number);
            if (n && d) store.setTime(n, d);
          }}
        >
          <option value="">이 마디부터…</option>
          {TIMES.map((t) => (
            <option key={t} value={t}>{t}</option>
          ))}
        </select>
      </label>
      <label>
        음자리표{" "}
        <select aria-label="음자리표" value="" onChange={(e) => e.target.value && store.setClef(CLEFS[e.target.value as keyof typeof CLEFS] as Clef)}>
          <option value="">선택 위치부터…</option>
          {CLEF_OPTIONS.map((c) => (
            <option key={c.key} value={c.key}>{c.label}</option>
          ))}
        </select>
      </label>
      <label>
        빠르기 ♩={" "}
        <input type="number" min={20} max={300} value={tempo} onChange={(e) => setTempo(Number(e.target.value))} style={{ width: "4em" }} aria-label="빠르기" />
      </label>
      <button onClick={() => tempo >= 20 && tempo <= 300 && store.setTempo(tempo)}>빠르기 적용</button>
    </div>
  );
}

/** 잇단음표 종류. Shift+숫자 키(e.code 기준)로도 만든다. */
const TUPLETS = [
  { ratio: "2:3", label: "2잇단 (2:3)", code: "Digit2" },
  { ratio: "3:2", label: "셋잇단 (3:2)", code: "Digit3" },
  { ratio: "4:3", label: "4잇단 (4:3)", code: "Digit4" },
  { ratio: "5:4", label: "5잇단 (5:4)", code: "Digit5" },
  { ratio: "6:4", label: "6잇단 (6:4)", code: "Digit6" },
  { ratio: "7:4", label: "7잇단 (7:4)", code: "Digit7" },
];

const DUR_KEYS: Record<string, NoteValue> = { "2": "32nd", "3": "16th", "4": "eighth", "5": "quarter", "6": "half", "7": "whole" };

function handleKey(store: Store, e: KeyboardEvent) {
  const t = e.target as HTMLElement;
  if (t.closest("input, select, textarea, [contenteditable]")) return;
  const mod = e.ctrlKey || e.metaKey;
  const k = e.key;
  const done = () => e.preventDefault();

  if (mod && (k === "z" || k === "Z") && !e.shiftKey) return done(), store.undo();
  if (mod && (k === "y" || ((k === "z" || k === "Z") && e.shiftKey))) return done(), store.redo();
  if (mod && (k === "s" || k === "S")) return done(), void store.saveNow();
  if (mod && (k === "a" || k === "A")) return done(), store.selectAllInVoice();
  if (mod) {
    if (k === "ArrowUp") return done(), store.shiftSelection(12);
    if (k === "ArrowDown") return done(), store.shiftSelection(-12);
    return;
  }
  if (e.altKey && !e.shiftKey && /^Digit[1-4]$/.test(e.code)) return done(), store.setVoice(Number(e.code.slice(5)));
  if (e.altKey && e.shiftKey && /^Digit[1-4]$/.test(e.code)) return done(), store.moveSelectionToVoice(Number(e.code.slice(5)));
  if (e.shiftKey && !e.altKey) {
    const tp = TUPLETS.find((x) => x.code === e.code);
    if (tp) {
      const [a, n] = tp.ratio.split(":").map(Number);
      return done(), store.createTuplet(a!, n!);
    }
    if (e.code === "Period") return done(), store.toggleDoubleDot();
  }
  if (k === " ") return done(), void store.togglePause();
  if (k === "Escape") {
    if (store.state.playing) return store.stop();
    if (store.state.inputMode) return store.toggleInputMode(false);
    return store.clearSelection();
  }
  if (k === "n" || k === "N") return done(), store.toggleInputMode();
  if (k === "t" || k === "T") return done(), store.toggleTie();
  if ((k === "s" || k === "S") && !e.shiftKey) return done(), store.addRangeMark({ kind: "slur" });
  const letter = k.toUpperCase();
  if (/^[A-G]$/.test(letter)) return done(), store.enterLetter(letter as Step, e.shiftKey);
  if (DUR_KEYS[k]) return done(), store.setDuration(DUR_KEYS[k]);
  if (k === ".") return done(), store.toggleDot();
  if (k === "0") return done(), store.enterRest();
  if (k === "Delete" || k === "Backspace") return done(), store.deleteSelection();
  if (k === "ArrowUp") return done(), store.shiftSelection(1);
  if (k === "ArrowDown") return done(), store.shiftSelection(-1);
  if (k === "ArrowRight") return done(), store.move(1, e.shiftKey);
  if (k === "ArrowLeft") return done(), store.move(-1, e.shiftKey);
  if (k === "+" ) return done(), store.setAlter(1);
  if (k === "-") return done(), store.setAlter(-1);
  if (k === "=") return done(), store.setAlter(0);
}

const clock = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, "0")}`;

/** 재생 제어 줄: 일시정지·위치·구간 반복·메트로놈·카운트인. */
function Transport({ store }: { store: Store }) {
  const s = useStore(store, (x) => x);
  const count = s.editor.project.measures.length;
  const active = s.playing || s.paused;
  const loop = s.loop && { from: Math.min(s.loop.from, count - 1), to: Math.min(s.loop.to, count - 1) };
  const bar = (label: string, value: number, pick: (i: number) => { from: number; to: number }) => (
    <select aria-label={label} value={value} onChange={(e) => store.setLoop(pick(Number(e.target.value)))}>
      {Array.from({ length: count }, (_, i) => (
        <option key={i} value={i}>{i + 1}</option>
      ))}
    </select>
  );
  const [mixing, setMixing] = useState(false);
  const mixed = Object.values(s.mixer).some((m) => m.mute || m.solo || m.volume !== 100);
  return (
    <>
    <div className="toolbar" role="group" aria-label="재생 제어">
      <button onClick={() => void store.togglePause()} title="일시정지/계속 (Space)">{s.playing ? "⏸ 일시정지" : s.paused ? "▶ 계속" : "▶ 선택부터"}</button>
      <button onClick={() => store.stop()} disabled={!active} title="정지 (Esc)">■</button>
      {active && (
        <>
          <input type="range" aria-label="재생 위치" min={0} max={s.length} step={0.1} value={Math.min(s.position, s.length)} onChange={(e) => store.seek(Number(e.target.value))} />
          <span className="hint" data-testid="transport-time">마디 {s.bar + 1} · {clock(s.position)} / {clock(s.length)}</span>
        </>
      )}
      <span className="sep" />
      <button aria-pressed={!!loop} onClick={() => store.setLoop(loop ? null : "selection")} title="선택한 마디를 반복 재생">🔁 구간 반복</button>
      {loop && (
        <>
          {bar("반복 시작 마디", loop.from, (from) => ({ from, to: Math.max(from, loop.to) }))}
          <span className="hint">~</span>
          {bar("반복 끝 마디", loop.to, (to) => ({ from: Math.min(to, loop.from), to }))}
          <span className="hint">마디</span>
        </>
      )}
      <button aria-pressed={s.metronome} onClick={() => store.setMetronome(!s.metronome)}>메트로놈</button>
      <button aria-pressed={s.countIn} onClick={() => store.setCountIn(!s.countIn)} title="재생 전에 한 마디를 센다">카운트인</button>
      <button aria-pressed={mixing} onClick={() => setMixing(!mixing)} title="파트별 음량·음소거·솔로">믹서{mixed ? " ●" : ""}</button>
    </div>
    {mixing && <Mixer store={store} />}
    </>
  );
}

/** 파트 믹서: 파트별 음량·음소거·솔로. 재생 중에도 바로 반영된다. */
function Mixer({ store }: { store: Store }) {
  const s = useStore(store, (x) => x);
  return (
    <div className="panel mixer" role="group" aria-label="파트 믹서">
      {s.editor.project.parts.map((part) => {
        const m = s.mixer[part.id] ?? DEFAULT_MIX;
        return (
          <div className="mixer-part" key={part.id} role="group" aria-label={part.name}>
            <span className="mixer-name">{part.name}</span>
            <button aria-pressed={m.mute} aria-label={`${part.name} 음소거`} onClick={() => store.setMix(part.id, { mute: !m.mute })} title="음소거">M</button>
            <button aria-pressed={m.solo} aria-label={`${part.name} 솔로`} onClick={() => store.setMix(part.id, { solo: !m.solo })} title="솔로">S</button>
            <input type="range" min={0} max={150} step={5} value={m.volume} aria-label={`${part.name} 음량`} onChange={(e) => store.setMix(part.id, { volume: Number(e.target.value) })} />
            <span className="hint">{m.volume}%</span>
          </div>
        );
      })}
      <button onClick={() => store.resetMix()}>처음 값</button>
    </div>
  );
}
