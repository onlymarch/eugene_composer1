import { amplitudeOf, isSustaining, releaseOf, sampleGain, SampleLibrary, sampleSetOf } from "./sampler.js";
import type { Schedule, ScheduledNote } from "./schedule.js";

/**
 * Web Audio 재생기.
 *
 * 악기별 샘플 음원(M5)을 필요한 음만 불러와 낸다. 불러오지 못한 음은 브라우저에서 합성한 "피아노 비슷한 감쇠음"으로 낸다.
 */

export interface PlayerCallbacks {
  /** 현재 울리는 음표 ID 목록이 바뀔 때. */
  onActive?: (noteIds: string[]) => void;
  onEnd?: () => void;
  /** 음원을 불러오는 진행 상황. */
  onLoading?: (done: number, total: number) => void;
  /** 음원을 불러오지 못해 합성음을 쓰는 악기. */
  onFallback?: (instrumentIds: string[]) => void;
}

export class Player {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private nodes: AudioScheduledSourceNode[] = [];
  private timer: number | null = null;
  private startTime = 0;
  playing = false;
  /** 재생·정지할 때마다 늘어난다. 불러오는 동안 정지하면 재생을 시작하지 않는다. */
  private generation = 0;
  private samples = new SampleLibrary();

  /** iOS Safari는 사용자 제스처(탭) 안에서 AudioContext를 만들거나 resume해야 소리가 난다. */
  private async ensureContext(): Promise<AudioContext> {
    if (!this.ctx) {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new Ctor();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.6;
      const comp = this.ctx.createDynamicsCompressor();
      this.master.connect(comp).connect(this.ctx.destination);
    }
    if (this.ctx.state !== "running") await this.ctx.resume();
    return this.ctx;
  }

  async play(schedule: Schedule, cb: PlayerCallbacks = {}) {
    this.stop();
    const generation = this.generation;
    const ctx = await this.ensureContext();
    const failed = await this.samples.load(ctx, schedule.notes, cb.onLoading);
    if (generation !== this.generation) return;
    if (failed.length) cb.onFallback?.(failed);
    this.playing = true;
    this.startTime = ctx.currentTime + 0.08;
    for (const n of schedule.notes) this.voice(ctx, n);
    const notes = schedule.notes;
    let lastKey = "";
    const tick = () => {
      if (!this.playing || !this.ctx) return;
      const t = this.ctx.currentTime - this.startTime;
      const active = notes.filter((n) => n.startSec <= t && t < n.writtenEndSec).flatMap((n) => n.noteIds);
      const key = active.join(",");
      if (key !== lastKey) {
        lastKey = key;
        cb.onActive?.(active);
      }
      if (t > schedule.totalSec + 0.3) {
        this.stop();
        cb.onActive?.([]);
        cb.onEnd?.();
        return;
      }
      this.timer = window.setTimeout(tick, 30);
    };
    tick();
  }

  stop() {
    this.generation++;
    this.playing = false;
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = null;
    const now = this.ctx?.currentTime ?? 0;
    for (const n of this.nodes) {
      try {
        n.stop(now);
      } catch {
        /* 이미 멈춘 노드 */
      }
    }
    this.nodes = [];
  }

  /** 건반을 눌렀을 때 짧게 들려주는 미리듣기. 음원을 아직 불러오지 않았으면 합성음을 내고 뒤에서 불러온다. */
  async preview(midi: number, instrumentId = "piano") {
    const ctx = await this.ensureContext();
    const note = { partIndex: 0, instrumentId, midi, velocity: 80, startSec: 0, endSec: 0.5, writtenEndSec: 0.5, noteIds: [] };
    this.voice(ctx, note, true);
    if (!this.samples.get(instrumentId, midi, note.velocity)) void this.samples.load(ctx, [note]);
  }

  private voice(ctx: AudioContext, n: ScheduledNote, immediate = false) {
    const start = immediate ? ctx.currentTime + 0.01 : this.startTime + n.startSec;
    const dur = Math.max(0.05, n.endSec - n.startSec);
    const s = this.samples.get(n.instrumentId, n.midi, n.velocity);
    if (!s) return this.synth(ctx, n, start, dur);
    const source = ctx.createBufferSource();
    source.buffer = s.buffer;
    source.playbackRate.value = s.rate;
    const env = ctx.createGain();
    const set = sampleSetOf(n.instrumentId);
    let level = sampleGain(n.velocity, s.peak);
    env.gain.setValueAtTime(level, start);
    // 헤어핀: 지속음 악기는 울리는 동안 음량이 변한다
    if (n.curve && !immediate && isSustaining(set))
      for (const c of n.curve) {
        level = sampleGain(c.velocity, s.peak);
        env.gain.linearRampToValueAtTime(level, Math.max(start, this.startTime + Math.min(c.sec, n.endSec)));
      }
    source.connect(env).connect(this.master!);
    source.start(start, s.offset);
    const release = releaseOf(set);
    if (release !== null) {
      env.gain.setValueAtTime(level, start + dur);
      env.gain.exponentialRampToValueAtTime(0.0001, start + dur + release);
      source.stop(start + dur + release);
    }
    this.nodes.push(source);
  }

  private synth(ctx: AudioContext, n: ScheduledNote, start: number, dur: number) {
    const freq = 440 * 2 ** ((n.midi - 69) / 12);
    const peak = amplitudeOf(n.velocity) * 0.4;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, start);
    env.gain.linearRampToValueAtTime(peak, start + 0.008);
    // 피아노처럼 시간이 지나며 줄어드는 소리 + 건반을 놓을 때 빠른 감쇠
    env.gain.exponentialRampToValueAtTime(peak * 0.25, start + Math.min(dur, 1.2));
    env.gain.setValueAtTime(peak * 0.25, start + dur);
    env.gain.exponentialRampToValueAtTime(0.0001, start + dur + 0.25);
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = Math.min(8000, freq * 6);
    env.connect(lp).connect(this.master!);
    for (const [mult, gain, type] of [[1, 1, "triangle"], [2, 0.35, "sine"], [3, 0.12, "sine"]] as const) {
      const o = ctx.createOscillator();
      o.type = type;
      o.frequency.value = freq * mult;
      const g = ctx.createGain();
      g.gain.value = gain;
      o.connect(g).connect(env);
      o.start(start);
      o.stop(start + dur + 0.3);
      this.nodes.push(o);
    }
  }
}
