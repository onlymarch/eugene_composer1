// 설계서용 예시 JSON 생성: 피아노 대보표 2마디, 2마디에서 G장조→F장조·4/4→3/4 변경.
import {
  createEditorState, createPart, createProject, dur, execute, frac, parsePitch,
  sequentialIds, serializeProject, ZERO,
} from "../packages/score-model/src/index.js";

const ids = sequentialIds("id");
const now = () => "2026-12-20T00:00:00.000Z";
const project = createProject({ title: "Example", measures: 2, keyFifths: 1, ids, now });
const [m1, m2] = project.measures.map((m) => m.id);
const piano = createPart("piano", m1!, ids);
const [rh, lh] = piano.staves;
const r = execute(createEditorState(project), [
  { type: "addPart", part: piano },
  { type: "insertEvent", voiceId: rh!.voices[0]!.id, event: { id: ids(), kind: "chord", position: { measureId: m1!, offset: ZERO }, duration: dur("half"), notes: [{ id: ids(), pitch: parsePitch("F#5") }] } },
  { type: "insertEvent", voiceId: lh!.voices[0]!.id, event: { id: ids(), kind: "chord", position: { measureId: m1!, offset: ZERO }, duration: dur("half"), notes: [{ id: ids(), pitch: parsePitch("G2") }, { id: ids(), pitch: parsePitch("D3") }] } },
  { type: "setKeySignature", id: ids(), measureId: m2!, fifths: -1, mode: "major" },
  { type: "setTimeSignature", id: ids(), measureId: m2!, numerator: 3, denominator: 4 },
  { type: "insertEvent", voiceId: rh!.voices[0]!.id, event: { id: ids(), kind: "rest", position: { measureId: m2!, offset: frac(1, 4) }, duration: dur("quarter") } },
], "example", now);
if (!r.ok) throw new Error(JSON.stringify(r.errors));
console.log(serializeProject(r.state.project));
