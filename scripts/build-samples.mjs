#!/usr/bin/env node
/**
 * 배포용 음원 만들기 (M5). 결과는 apps/web/public/samples/ 이며 저장소에 넣는다.
 * 선정 근거와 라이선스: docs/audio-samples.md
 *
 * 필요: ffmpeg(MP3 인코더 포함), fluidsynth(합창), 아래 저장소를 한 폴더에 git clone.
 *   sgossner/VSCO-2-CE, sgossner/VCSL, sfzinstruments/karoryfer.weresax, freepats/spanish-classical-guitar
 * 사용: node scripts/build-samples.mjs <음원 폴더> <FluidR3_GM.sf2>
 */
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const [src, sf2] = process.argv.slice(2);
if (!src || !sf2) {
  console.error("사용: node scripts/build-samples.mjs <음원 폴더> <FluidR3_GM.sf2>");
  process.exit(1);
}
const out = path.join(path.dirname(fileURLToPath(import.meta.url)), "../apps/web/public/samples");
fs.rmSync(out, { recursive: true, force: true });

const NAMES = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
/** 파일 이름의 음이름 → MIDI (가운데 도 = C4 기준). 옥타브 표기 차이는 세트의 octave로 보정한다. */
function noteOf(file) {
  const m = /(?:^|_)([A-Ga-g])([#b]?)(-?\d)(?=v|_|\.)/.exec(file);
  return m && NAMES[m[1].toUpperCase()] + ({ "#": 1, b: -1, "": 0 })[m[2]] + 12 * (Number(m[3]) + 1);
}
/** 파일 이름의 세기 표시 → 순서용 숫자. */
function strength(file) {
  const v = /(?:_|[A-G]#?-?\d)vl?(\d+)/.exec(file);
  if (v) return Number(v[1]);
  const d = /_(pp|p|mp|mf|f|ff)(?=_|\.)/.exec(file);
  return d ? { pp: 1, p: 2, mp: 3, mf: 4, f: 5, ff: 6 }[d[1]] : 1;
}

const SOFT_MAX = 70; // 이 velocity 이하는 여린 층

/** 음높이 악기: 음마다 가장 여린 파일과 가장 센 파일을 고른다. every=2면 음을 하나 걸러 쓴다. */
function pitched(dir, { filter = /./, octave = 0, seconds = 6, every = 1 } = {}) {
  const full = path.join(src, dir);
  const byNote = new Map();
  for (const f of fs.readdirSync(full).filter((f) => /\.(wav|flac)$/i.test(f) && filter.test(f)).sort()) {
    const n = noteOf(f);
    if (n === null) continue;
    byNote.set(n, [...(byNote.get(n) ?? []), f]);
  }
  const notes = [...byNote.keys()].sort((a, b) => a - b).filter((_, i, all) => i % every === 0 || i === all.length - 1);
  return {
    seconds,
    files: notes.flatMap((n) => {
      const list = byNote.get(n).sort((a, b) => strength(a) - strength(b));
      const [soft, loud] = [list[0], list.at(-1)];
      const m = n + 12 * octave;
      return strength(soft) === strength(loud)
        ? [{ m, v: 127, path: path.join(full, loud) }]
        : [{ m, v: SOFT_MAX, path: path.join(full, soft) }, { m, v: 127, path: path.join(full, loud) }];
    }),
  };
}
/** 파일을 직접 지정하는 세트 (타악기). */
function listed(dir, entries, seconds = 4) {
  return { seconds, files: entries.map(([m, v, f]) => ({ m, v, path: path.join(src, dir, f) })) };
}
/** FluidR3 프리셋을 3반음 간격으로 렌더링 (합창). */
function rendered(program, low, high, seconds = 6) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "choir-"));
  const vlq = (n) => (n < 128 ? [n] : [128 | (n >> 7), n & 127]);
  const files = [];
  for (let m = low; m <= high; m += 3) {
    const ev = [0, 0xc0, program, 0, 0x90, m, 90, ...vlq(480 * 2 * seconds), 0x80, m, 0, ...vlq(480), 0xff, 0x2f, 0];
    const head = Buffer.alloc(22);
    head.write("MThd");
    head.writeUInt32BE(6, 4);
    head.writeUInt16BE(0, 8);
    head.writeUInt16BE(1, 10);
    head.writeUInt16BE(480, 12);
    head.write("MTrk", 14);
    head.writeUInt32BE(ev.length, 18);
    const mid = path.join(tmp, `${m}.mid`);
    const wav = path.join(tmp, `${m}.wav`);
    fs.writeFileSync(mid, Buffer.concat([head, Buffer.from(ev)]));
    execFileSync("fluidsynth", ["-ni", "-r", "44100", "-g", "0.6", "-F", wav, sf2, mid], { stdio: "ignore" });
    files.push({ m, v: 127, path: wav });
  }
  return { seconds, files };
}

const V = "VSCO-2-CE";
const MEM = "VCSL/Membranophones/Struck Membranophones";
const IDIO = "VCSL/Idiophones/Struck Idiophones";
/** 팀파니 북 5개의 주 음높이 (주파수 분석, MIDI 소수). */
const TIMPANI = [41.45, 47.17, 49.5, 52.42, 54.52];

/** 합주 녹음이 없는 높은 음역은 독주 녹음으로 채운다. */
function extendUp(base, more) {
  const top = Math.max(...base.files.map((f) => f.m));
  return { ...base, files: [...base.files, ...more.files.filter((f) => f.m > top + 2)] };
}

const SETS = {
  piano: pitched("VCSL/Chordophones/Zithers/Grand Piano, Steinway B/Sus", { filter: /_vl(2|4)_rr1/ }),
  violin: extendUp(pitched(`${V}/Strings/Violin Section/susVib`, { octave: 1 }), pitched(`${V}/Strings/Solo Violin/Arco Vib`)),
  viola: pitched(`${V}/Strings/Viola Section/susvib`, { octave: 1 }),
  cello: pitched(`${V}/Strings/Cello Section/susvib`, { octave: 1 }),
  contrabass: pitched(`${V}/Strings/Solo Contrabass/SusVib`, { octave: 1 }),
  harp: pitched(`${V}/Strings/Harp`, { seconds: 4 }),
  piccolo: pitched(`${V}/Woodwinds/Piccolo/Sus`, { octave: 1 }),
  flute: pitched(`${V}/Woodwinds/Flute/susvib`, { filter: /_1\.wav/, octave: 1 }),
  oboe: pitched(`${V}/Woodwinds/Oboe/Sus`, { octave: 1 }),
  clarinet: pitched(`${V}/Woodwinds/Clarinet/susLong`, { octave: 1 }),
  bassoon: pitched(`${V}/Woodwinds/Bassoon/sus`, { octave: 1 }),
  "alto-sax": pitched("karoryfer.weresax/Samples/alto", { filter: /_rr1_cnd/, octave: 1, every: 2 }),
  horn: pitched(`${V}/Brass/F Horn/sus`, { octave: 1 }),
  trumpet: pitched(`${V}/Brass/Trumpet/sus`, { octave: 1 }),
  trombone: pitched(`${V}/Brass/Tenor Trombone/sus`, { octave: 1 }),
  tuba: pitched(`${V}/Brass/Tuba/sus`, { octave: 1 }),
  guitar: pitched("spanish-classical-guitar/samples", { seconds: 4 }),
  choir: rendered(52, 40, 82),
  timpani: listed(`${MEM}/Timpani 1/Hit`, TIMPANI.flatMap((m, i) => [[m, SOFT_MAX, `Timpani${i + 1}_Hit_v2_rr1_Sum.wav`], [m, 127, `Timpani${i + 1}_Hit_v4_rr1_Sum.wav`]])),
  "snare-drum": listed(`${MEM}/Snare Drum, Modern 1`, [[38, SOFT_MAX, "Snare2_HitSN_v5_rr1_Mid.wav"], [38, 127, "Snare2_HitSN_v9_rr1_Mid.wav"]]),
  "bass-drum": listed(`${MEM}/Bass Drum 1`, [[36, SOFT_MAX, "BDrumNew_hit_v3_rr1_Sum.wav"], [36, 127, "BDrumNew_hit_v7_rr1_Sum.wav"]]),
  "suspended-cymbal": listed(`${IDIO}/Suspended Cymbal 1`, [[49, SOFT_MAX, "susCymb1_hit_mp1.wav"], [49, 127, "susCymb1_hit_f1.wav"]]),
  triangle: listed(`${IDIO}/Triangles`, [[81, SOFT_MAX, "Triangle1_Hit_v1_rr1_Mid.wav"], [81, 127, "Triangle1_Hit_v2_rr1_Mid.wav"]]),
  woodblock: listed(`${IDIO}/Woodblock`, [[76, SOFT_MAX, "wood_click_mp.wav"], [76, 127, "wood_click_f_rr1.wav"]]),
};

const TRIM = "silenceremove=start_periods=1:start_threshold=-70dB";
/** 앞 무음을 뺀 뒤의 최대 음량(dB). */
function peakDb(file, seconds) {
  const r = spawnSync("ffmpeg", ["-hide_banner", "-i", file, "-af", `${TRIM},atrim=0:${seconds},volumedetect`, "-f", "null", "-"], { encoding: "utf8" });
  const m = /max_volume: (-?[\d.]+) dB/.exec(r.stderr);
  if (!m) throw new Error(`음량을 읽지 못했습니다: ${file}\n${r.stderr.slice(-400)}`);
  return Number(m[1]);
}

const manifest = { version: 1, sets: {} };
for (const [id, set] of Object.entries(SETS)) {
  fs.mkdirSync(path.join(out, id), { recursive: true });
  // 세트 전체에 같은 증폭을 써서 여린 층과 센 층의 차이를 남긴다.
  const gain = -3 - Math.max(...set.files.map((f) => peakDb(f.path, set.seconds)));
  let bytes = 0;
  manifest.sets[id] = set.files.map((f) => {
    const name = `${id}/${Math.round(f.m)}-${f.v}.mp3`;
    const filters = `${TRIM},atrim=0:${set.seconds},volume=${gain.toFixed(1)}dB,afade=t=out:st=${set.seconds - 0.5}:d=0.5`;
    execFileSync("ffmpeg", ["-v", "error", "-y", "-i", f.path, "-af", filters, "-ar", "44100", "-b:a", "96k", path.join(out, name)]);
    bytes += fs.statSync(path.join(out, name)).size;
    return { m: f.m, v: f.v, f: name };
  });
  console.log(`${id.padEnd(18)} ${String(set.files.length).padStart(3)}개 ${(bytes / 1e6).toFixed(2)} MB`);
}
fs.writeFileSync(path.join(out, "manifest.json"), JSON.stringify(manifest));
fs.writeFileSync(
  path.join(out, "LICENSES.txt"),
  `COMPOSER AI 음원 출처 (가공: 앞 무음 제거, 길이 자르기, 음량 맞춤, MP3 변환)

VSCO 2: Community Edition — CC0 1.0. Versilian Studios / Sam Gossner, Ivy Audio / Simon Dalzell
  https://github.com/sgossner/VSCO-2-CE
Versilian Community Sample Library (VCSL) — CC0 1.0. Versilian Studios
  https://github.com/sgossner/VCSL  (피아노 Steinway B, 타악기)
Weresax — CC0 1.0. Karoryfer Samples
  https://github.com/sfzinstruments/karoryfer.weresax
FreePats Spanish Classical Guitar — CC0 1.0. FreePats project
  https://github.com/freepats/spanish-classical-guitar
Fluid R3 GM (합창) — MIT License. Copyright (c) 2000-2002, 2008 Frank Wen

--- MIT License (Fluid R3) ---
Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:
The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.
THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
`,
);
