import { amplitudeOf, isSustaining, releaseOf, sampleGain, SampleLibrary, sampleSetOf, trimOf } from "./sampler.js";
import { encodeWav } from "./wav.js";
import { countIn, measureAt, type Beat, type Schedule, type ScheduledNote } from "./schedule.js";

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
  /** 재생 위치(초)와 적힌 마디 번호(0부터). */
  onPosition?: (sec: number, measureIndex: number) => void;
}

export interface PlayOptions {
  /** 시작 위치(초). 그때 울리고 있는 음은 다시 친다. */
  position?: number;
  loop?: boolean;
  countIn?: boolean;
}

export class Player {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private nodes: AudioScheduledSourceNode[] = [];
  private timer: number | null = null;
  /** 일정의 0초에 해당하는 AudioContext 시각. */
  private startTime = 0;
  private clickGain: GainNode | null = null;
  private metronome = false;
  /** 파트별 게인 노드 (일정의 partIndex 순). */
  private buses: GainNode[] = [];
  private gains: number[] = [];
  private current: { total: number; position: number; loop: boolean } | null = null;
  playing = false;
  /** 재생·정지할 때마다 늘어난다. 불러오는 동안 정지하면 재생을 시작하지 않는다. */
  private generation = 0;
  private samples = new SampleLibrary();

  /** 음 → (파트 게인) → 전체 음량 → 압축기 → 출력 여유 → 스피커. */
  private wire(ctx: BaseAudioContext) {
    this.master = ctx.createGain();
    this.master.gain.value = 0.6;
    // 압축기 뒤에도 큰 합주는 +1.5 dBFS까지 나왔다. 출력에서 약 2 dB 여유를 둔다
    const out = ctx.createGain();
    out.gain.value = 0.8;
    this.master.connect(ctx.createDynamicsCompressor()).connect(out).connect(ctx.destination);
  }

  /**
   * 일정 전체를 실시간보다 빠르게 렌더링해 WAV로 만든다. 재생과 같은 경로를 쓰고 메트로놈은 넣지 않는다.
   * 최대 진폭이 한계를 넘으면 전체 음량을 줄인다(scaled).
   */
  async render(schedule: Schedule, gains: number[], onLoading?: PlayerCallbacks["onLoading"]) {
    const rate = 44100;
    const Offline = window.OfflineAudioContext ?? (window as unknown as { webkitOfflineAudioContext: typeof OfflineAudioContext }).webkitOfflineAudioContext;
    // 마지막 음의 여운을 위한 여유. 뒤의 무음은 아래에서 잘라 낸다.
    const ctx = new Offline(2, Math.ceil((schedule.totalSec + 8) * rate), rate);
    const offline = new Player();
    offline.samples = this.samples;
    offline.gains = gains;
    offline.wire(ctx);
    const failed = await this.samples.load(ctx, schedule.notes, onLoading);
    for (const n of schedule.notes) offline.voice(ctx, n, 0);
    const buffer = await ctx.startRendering();
    const channels = [buffer.getChannelData(0), buffer.getChannelData(1)];
    let peak = 0;
    let last = 0;
    for (const c of channels)
      for (let i = 0; i < c.length; i++) {
        const a = Math.abs(c[i]!);
        if (a > peak) peak = a;
        if (a > 1e-4 && i > last) last = i;
      }
    const length = Math.min(buffer.length, Math.max(last + rate / 10, Math.ceil(schedule.totalSec * rate)));
    const scaled = peak > 0.99;
    if (scaled) for (const c of channels) for (let i = 0; i < c.length; i++) c[i]! *= 0.99 / peak;
    return { wav: encodeWav(channels.map((c) => c.subarray(0, length)), rate), failed, scaled, peak };
  }

  /** iOS Safari는 사용자 제스처(탭) 안에서 AudioContext를 만들거나 resume해야 소리가 난다. */
  private async ensureContext(): Promise<AudioContext> {
    if (!this.ctx) {
      // iOS는 기본 설정에서 무음 스위치를 켜면 Web Audio가 들리지 않는다. 지원하는 브라우저에서만 재생용으로 바꾼다.
      const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
      if (session) session.type = "playback";
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new Ctor();
      this.wire(this.ctx);
      this.clickGain = this.ctx.createGain();
      this.clickGain.gain.value = this.metronome ? 1 : 0;
      this.clickGain.connect(this.ctx.destination);
    }
    if (this.ctx.state !== "running") await this.ctx.resume();
    return this.ctx;
  }

  async play(schedule: Schedule, cb: PlayerCallbacks = {}, options: PlayOptions = {}) {
    this.stop();
    const generation = this.generation;
    const ctx = await this.ensureContext();
    const failed = await this.samples.load(ctx, schedule.notes, cb.onLoading);
    if (generation !== this.generation) return;
    if (failed.length) cb.onFallback?.(failed);
    const total = schedule.totalSec;
    const position = Math.min(Math.max(0, options.position ?? 0), total);
    const loop = !!options.loop && total > 0.1;
    const lead = options.countIn ? countIn(schedule, position) : { beats: [], totalSec: 0 };
    this.playing = true;
    const begin = ctx.currentTime + 0.08;
    // 카운트인은 메트로놈을 꺼도 들린다
    for (const b of lead.beats) this.click(ctx, begin + b.sec, b.accent, ctx.destination);
    const origin = begin + lead.totalSec - position;
    this.startTime = origin;
    this.current = { total, position, loop };

    /** 반복 pass번째의 음과 메트로놈을 예약한다. */
    const enqueue = (pass: number) => {
      const base = origin + pass * total;
      const from = pass === 0 ? position : 0;
      for (const n of schedule.notes)
        if (n.endSec > from + 1e-6) this.voice(ctx, n.startSec < from ? { ...n, startSec: from } : n, base);
      for (const b of schedule.beats) if (b.sec >= from - 1e-6) this.click(ctx, base + b.sec, b.accent, this.clickGain!);
    };
    enqueue(0);
    let pass = 0;
    let lastKey = "";
    let lastShown = -1;
    const tick = () => {
      if (!this.playing || !this.ctx) return;
      const elapsed = this.ctx.currentTime - origin;
      // 끊김이 없도록 다음 반복을 미리 예약한다
      if (loop && elapsed > (pass + 1) * total - 0.5) enqueue(++pass);
      const counting = elapsed < position;
      const t = counting ? position : loop ? elapsed % total : elapsed;
      const active = counting ? [] : schedule.notes.filter((n) => n.startSec <= t && t < n.writtenEndSec).flatMap((n) => n.noteIds);
      const key = active.join(",");
      if (key !== lastKey) {
        lastKey = key;
        cb.onActive?.(active);
      }
      const shown = Math.floor(Math.min(t, total) * 5);
      if (shown !== lastShown) {
        lastShown = shown;
        cb.onPosition?.(Math.min(t, total), measureAt(schedule, t)?.index ?? 0);
      }
      if (!loop && elapsed > total + 0.3) {
        this.stop();
        cb.onActive?.([]);
        cb.onEnd?.();
        return;
      }
      this.timer = window.setTimeout(tick, 30);
    };
    tick();
  }

  /** 지금 재생 위치(초). 재생 중이 아니면 null. */
  position(): number | null {
    if (!this.playing || !this.ctx || !this.current) return null;
    const { total, position, loop } = this.current;
    const elapsed = Math.max(position, this.ctx.currentTime - this.startTime);
    return loop ? elapsed % total : Math.min(elapsed, total);
  }

  setMetronome(on: boolean) {
    this.metronome = on;
    if (this.clickGain) this.clickGain.gain.value = on ? 1 : 0;
  }

  /** 파트별 게인. 재생 중에도 바로 바뀐다. */
  setPartGains(gains: number[]) {
    this.gains = gains;
    const now = this.ctx?.currentTime ?? 0;
    // 값을 바로 바꾸면 딸깍 소리가 나므로 짧게 옮긴다
    this.buses.forEach((bus, i) => bus?.gain.setTargetAtTime(gains[i] ?? 1, now, 0.015));
  }

  private bus(ctx: BaseAudioContext, part: number): GainNode {
    let bus = this.buses[part];
    if (!bus) {
      bus = this.buses[part] = ctx.createGain();
      bus.gain.value = this.gains[part] ?? 1;
      bus.connect(this.master!);
    }
    return bus;
  }

  private click(ctx: BaseAudioContext, at: number, accent: Beat["accent"], out: AudioNode) {
    const osc = ctx.createOscillator();
    osc.frequency.value = accent ? 1760 : 1175;
    const env = ctx.createGain();
    env.gain.setValueAtTime(accent ? 0.3 : 0.18, at);
    env.gain.exponentialRampToValueAtTime(0.0001, at + 0.05);
    osc.connect(env).connect(out);
    osc.start(at);
    osc.stop(at + 0.06);
    this.keep(osc);
  }

  /** 정지할 때 멈출 수 있게 잡아 두고, 끝난 것은 버린다 (반복 재생에서 쌓이지 않게). */
  private keep(node: AudioScheduledSourceNode) {
    this.nodes.push(node);
    node.onended = () => {
      const i = this.nodes.indexOf(node);
      if (i >= 0) this.nodes.splice(i, 1);
    };
  }

  stop() {
    this.generation++;
    this.playing = false;
    this.current = null;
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
    this.voice(ctx, note, ctx.currentTime, true);
    if (!this.samples.get(instrumentId, midi, note.velocity)) void this.samples.load(ctx, [note]);
  }

  private voice(ctx: BaseAudioContext, n: ScheduledNote, base: number, immediate = false) {
    const start = immediate ? ctx.currentTime + 0.01 : base + n.startSec;
    const dur = Math.max(0.05, n.endSec - n.startSec);
    const s = this.samples.get(n.instrumentId, n.midi, n.velocity);
    // 건반 미리듣기는 믹서를 거치지 않는다
    const out = immediate ? this.master! : this.bus(ctx, n.partIndex);
    if (!s) return this.synth(ctx, n, start, dur, out);
    const source = ctx.createBufferSource();
    source.buffer = s.buffer;
    source.playbackRate.value = s.rate;
    // 녹음보다 긴 음만 가운데를 되풀이한다
    if (s.loop && (dur + (releaseOf(sampleSetOf(n.instrumentId)) ?? 0)) * s.rate > s.loop.end - s.offset) {
      source.loop = true;
      source.loopStart = s.loop.start;
      source.loopEnd = s.loop.end;
    }
    const env = ctx.createGain();
    const set = sampleSetOf(n.instrumentId);
    let level = sampleGain(n.velocity, s.peak) * trimOf(set);
    env.gain.setValueAtTime(level, start);
    // 헤어핀: 지속음 악기는 울리는 동안 음량이 변한다
    if (n.curve && !immediate && isSustaining(set))
      for (const c of n.curve) {
        level = sampleGain(c.velocity, s.peak) * trimOf(set);
        env.gain.linearRampToValueAtTime(level, Math.max(start, base + Math.min(c.sec, n.endSec)));
      }
    source.connect(env).connect(out);
    source.start(start, s.offset);
    const release = releaseOf(set);
    if (release !== null) {
      env.gain.setValueAtTime(level, start + dur);
      env.gain.exponentialRampToValueAtTime(0.0001, start + dur + release);
      source.stop(start + dur + release);
    }
    this.keep(source);
  }

  private synth(ctx: BaseAudioContext, n: ScheduledNote, start: number, dur: number, out: AudioNode) {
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
    env.connect(lp).connect(out);
    for (const [mult, gain, type] of [[1, 1, "triangle"], [2, 0.35, "sine"], [3, 0.12, "sine"]] as const) {
      const o = ctx.createOscillator();
      o.type = type;
      o.frequency.value = freq * mult;
      const g = ctx.createGain();
      g.gain.value = gain;
      o.connect(g).connect(env);
      o.start(start);
      o.stop(start + dur + 0.3);
      this.keep(o);
    }
  }
}
