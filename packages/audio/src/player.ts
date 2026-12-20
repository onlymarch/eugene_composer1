import type { Schedule, ScheduledNote } from "./schedule.js";

/**
 * Web Audio 재생기 (M2 임시 음원).
 *
 * 현재 음원은 외부 샘플 없이 브라우저에서 합성한 "피아노 비슷한 감쇠음"이다.
 * 라이선스 문제가 없는 대신 실제 악기 음색과는 거리가 있다.
 * 악기별 샘플 음원(재배포·상업 사용이 허용된 것만)은 M5에서 교체한다.
 */

export interface PlayerCallbacks {
  /** 현재 울리는 음표 ID 목록이 바뀔 때. */
  onActive?: (noteIds: string[]) => void;
  onEnd?: () => void;
}

export class Player {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private nodes: AudioScheduledSourceNode[] = [];
  private timer: number | null = null;
  private startTime = 0;
  playing = false;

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
    const ctx = await this.ensureContext();
    this.playing = true;
    this.startTime = ctx.currentTime + 0.08;
    for (const n of schedule.notes) this.voice(ctx, n);
    const notes = schedule.notes;
    let lastKey = "";
    const tick = () => {
      if (!this.playing || !this.ctx) return;
      const t = this.ctx.currentTime - this.startTime;
      const active = notes.filter((n) => n.startSec <= t && t < n.endSec).flatMap((n) => n.noteIds);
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

  /** 건반을 눌렀을 때 짧게 들려주는 미리듣기. */
  async preview(midi: number) {
    const ctx = await this.ensureContext();
    this.voice(ctx, { partIndex: 0, midi, velocity: 80, startSec: ctx.currentTime - this.startTime + 0.01, endSec: ctx.currentTime - this.startTime + 0.5, noteIds: [] }, true);
  }

  private voice(ctx: AudioContext, n: ScheduledNote, immediate = false) {
    const start = immediate ? ctx.currentTime + 0.01 : this.startTime + n.startSec;
    const dur = Math.max(0.05, n.endSec - n.startSec);
    const freq = 440 * 2 ** ((n.midi - 69) / 12);
    const peak = (n.velocity / 127) * 0.35;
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
