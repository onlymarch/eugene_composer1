/**
 * 샘플 음원 (M5). apps/web/public/samples/ 의 manifest와 MP3를 필요한 음만 불러온다.
 * 음원 출처와 라이선스: docs/audio-samples.md
 */

import { makeLoop, type Loop } from "./loop.js";

export interface SampleRef {
  /** 녹음된 음의 MIDI 번호 (팀파니는 소수). */
  m: number;
  /** 이 층이 맡는 최대 velocity. */
  v: number;
  /** manifest 기준 상대 경로. */
  f: string;
}

export interface Manifest {
  version: number;
  sets: Record<string, SampleRef[]>;
}

/** 악기 ID → 음원 세트 이름. 없는 이름은 악기 ID를 그대로 쓴다. */
const SET_OF: Record<string, string> = {
  "clarinet-bb": "clarinet",
  "horn-f": "horn",
  "trumpet-bb": "trumpet",
  "alto-sax-eb": "alto-sax",
  soprano: "choir",
  alto: "choir",
  tenor: "choir",
  "bass-voice": "choir",
};
export const sampleSetOf = (instrumentId: string) => SET_OF[instrumentId] ?? instrumentId;

/** 음높이가 없는 타악기: 재생 속도를 바꾸지 않고 끝까지 울린다. */
export const UNPITCHED_SETS = new Set(["snare-drum", "bass-drum", "suspended-cymbal", "triangle", "woodblock"]);

/** 음을 뗀 뒤 소리가 사라지는 시간(초). null이면 자르지 않는다. */
export function releaseOf(set: string): number | null {
  if (UNPITCHED_SETS.has(set)) return null;
  return set === "timpani" || set === "harp" ? 1.2 : set === "piano" || set === "guitar" ? 0.3 : 0.15;
}

export interface Pick {
  sample: SampleRef;
  /** AudioBufferSourceNode.playbackRate. */
  rate: number;
}

/** 가장 가까운 음을 고르고, 그 음에서 velocity를 담을 수 있는 가장 여린 층을 쓴다. */
export function pickSample(manifest: Manifest, instrumentId: string, midi: number, velocity: number): Pick | null {
  const set = sampleSetOf(instrumentId);
  const list = manifest.sets[set];
  if (!list?.length) return null;
  const unpitched = UNPITCHED_SETS.has(set);
  const nearest = unpitched ? list[0]!.m : list.reduce((best, s) => (Math.abs(s.m - midi) < Math.abs(best - midi) ? s.m : best), list[0]!.m);
  const layers = list.filter((s) => s.m === nearest).sort((a, b) => a.v - b.v);
  const sample = layers.find((s) => velocity <= s.v) ?? layers.at(-1)!;
  return { sample, rate: unpitched ? 1 : 2 ** ((midi - sample.m) / 12) };
}

export interface LoadedSample {
  buffer: AudioBuffer;
  /** MP3 앞쪽의 빈 구간을 건너뛸 시작 위치(초). */
  offset: number;
  /** 파일의 최대 진폭. 층마다 녹음 크기가 달라 재생 때 맞춘다. */
  peak: number;
  /** 긴 음에서 되풀이할 구간. */
  loop?: Loop;
}

const peakOf = (data: Float32Array) => data.reduce((m, x) => Math.max(m, Math.abs(x)), 0);

/** velocity → 음량 (MIDI 관례의 제곱 곡선). mf(80)가 약 0.5. */
export const amplitudeOf = (velocity: number) => 1.3 * (velocity / 127) ** 2;

/** 샘플에 곱할 값. 어느 층을 골라도 세기가 클수록 크게 들린다. */
export const sampleGain = (velocity: number, peak: number) => (amplitudeOf(velocity) * 0.7) / Math.max(peak, 0.02);

/**
 * 악기별 음량 보정(dB). 샘플은 최대 진폭으로 맞춰져 있어 들리는 크기가 악기마다 다르다.
 * mf 한 음의 순간 음량(LUFS, ITU-R BS.1770)을 재서 중앙값 쪽으로 -4~+6 dB 범위에서 당긴 값이다.
 */
const TRIM_DB: Readonly<Record<string, number>> = {
  oboe: -4, flute: -4, piccolo: -3, "alto-sax": -2.5, horn: -2, clarinet: -2, bassoon: -1.5, trumpet: -1.5,
  cello: 1, violin: 1.5, trombone: 2.5, guitar: 3, tuba: 3.5, piano: 4,
  triangle: 5, timpani: 6, "bass-drum": 6, "snare-drum": 6, woodblock: 6,
};

export const trimOf = (set: string) => 10 ** ((TRIM_DB[set] ?? 0) / 20);

/** 지속음 악기인가. 피아노·기타·하프·타악기는 친 뒤에 세게 만들 수 없다. */
export const isSustaining = (set: string) => !UNPITCHED_SETS.has(set) && !["piano", "guitar", "harp", "timpani"].includes(set);

/** 처음으로 소리가 나는 위치. MP3 인코더가 앞에 넣는 빈 구간이 브라우저마다 달라 재생 때 찾는다. */
export function onsetSeconds(data: Float32Array, sampleRate: number): number {
  const peak = peakOf(data);
  const i = data.findIndex((x) => Math.abs(x) > peak * 0.02);
  return Math.max(0, i - 40) / sampleRate;
}

export class SampleLibrary {
  private manifest: Promise<Manifest> | null = null;
  private loaded = new Map<string, LoadedSample>();
  private pending = new Map<string, Promise<LoadedSample>>();
  private ready: Manifest | null = null;

  constructor(private base = "samples/") {}

  private loadManifest(): Promise<Manifest> {
    this.manifest ??= fetch(`${this.base}manifest.json`)
      .then((r) => {
        if (!r.ok) throw new Error(`manifest ${r.status}`);
        return r.json() as Promise<Manifest>;
      })
      .then((m) => (this.ready = m))
      .catch((e) => {
        this.manifest = null; // 다음 재생 때 다시 시도
        throw e;
      });
    return this.manifest;
  }

  private loadFile(ctx: BaseAudioContext, file: string): Promise<LoadedSample> {
    let p = this.pending.get(file);
    if (!p) {
      p = fetch(this.base + file)
        .then((r) => {
          if (!r.ok) throw new Error(`${file} ${r.status}`);
          return r.arrayBuffer();
        })
        .then((bytes) => ctx.decodeAudioData(bytes))
        .then((buffer) => {
          const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i));
          const offset = onsetSeconds(channels[0]!, buffer.sampleRate);
          const peak = Math.max(...channels.map(peakOf));
          // 지속음 악기는 긴 음을 위한 반복 구간을 만든다 (파일 이름의 첫 부분이 음원 묶음)
          const loop = isSustaining(file.split("/")[0]!) ? makeLoop(channels, buffer.sampleRate, offset) : null;
          const s: LoadedSample = { buffer, offset, peak, ...(loop && { loop }) };
          this.loaded.set(file, s);
          return s;
        })
        .catch((e) => {
          this.pending.delete(file);
          throw e;
        });
      this.pending.set(file, p);
    }
    return p;
  }

  /** 필요한 음만 불러온다. 실패한 악기 ID를 돌려준다 (그 음은 합성음으로 낸다). */
  async load(
    ctx: BaseAudioContext,
    notes: readonly { instrumentId: string; midi: number; velocity: number }[],
    onProgress?: (done: number, total: number) => void,
  ): Promise<string[]> {
    let manifest: Manifest;
    try {
      manifest = await this.loadManifest();
    } catch {
      return [...new Set(notes.map((n) => n.instrumentId))];
    }
    const files = new Map<string, string>();
    const failed = new Set<string>();
    for (const n of notes) {
      const pick = pickSample(manifest, n.instrumentId, n.midi, n.velocity);
      if (!pick) failed.add(n.instrumentId);
      else if (!this.loaded.has(pick.sample.f)) files.set(pick.sample.f, n.instrumentId);
    }
    let done = 0;
    await Promise.all(
      [...files].map(([file, instrumentId]) =>
        this.loadFile(ctx, file)
          .catch(() => failed.add(instrumentId))
          .finally(() => onProgress?.(++done, files.size)),
      ),
    );
    return [...failed];
  }

  /** 이미 불러온 샘플. 없으면 null. */
  get(instrumentId: string, midi: number, velocity: number): (Pick & LoadedSample) | null {
    const pick = this.ready && pickSample(this.ready, instrumentId, midi, velocity);
    const s = pick && this.loaded.get(pick.sample.f);
    return pick && s ? { ...pick, ...s } : null;
  }
}
