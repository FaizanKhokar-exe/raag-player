import { LIMITS, type SoundLabParams } from './soundlab.js';

/**
 * SoundLab (v0.31.0): the Web Audio graph for a set of `SoundLabParams`. Built only while a transformation is active and torn down
 * completely when it ends (every node disconnected, every oscillator / noise source stopped), so "Original" costs nothing.
 *
 * input -> pitch shifter* -> highpass -> lowpass -> bass -> vocal -> treble -> distortion* -> width* -> [dry + reverb + echo] ->
 *   chop* -> auto-pan* -> (+ vinyl noise) -> output trim -> compressor -> hard clip -> output          (* = only in the path when used)
 *
 * It works on any BaseAudioContext, so the same code is measured offline in the tests (frequency, level, clipping).
 */

export interface SoundLabChain {
  readonly input: AudioNode;
  readonly output: AudioNode;
  update(params: SoundLabParams): void;
  dispose(): void;
}

const PITCH_WINDOW = 0.12; // seconds of delay the pitch shifter slides through
const CONTROL_RATE = 8000; // sample rate of the control buffers that drive the shifter's delay and crossfade

function noiseBuffer(ctx: BaseAudioContext, seconds: number, channels: number, fill: (data: Float32Array, channel: number) => void): AudioBuffer {
  const buffer = ctx.createBuffer(channels, Math.max(1, Math.floor(seconds * ctx.sampleRate)), ctx.sampleRate);
  for (let c = 0; c < channels; c += 1) fill(buffer.getChannelData(c), c);
  return buffer;
}

/** A deterministic pseudo-random sequence (xorshift): the same room every time, and tests are repeatable. */
function rng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    return s / 0xffffffff;
  };
}

/** A room: decaying noise, a little darker as it fades. Length = `decay` seconds (60 dB). */
export function impulseResponse(ctx: BaseAudioContext, decay: number): AudioBuffer {
  const seconds = Math.min(6, Math.max(0.3, decay));
  return noiseBuffer(ctx, seconds, 2, (data, channel) => {
    const random = rng(1234 + channel * 77);
    let low = 0;
    for (let i = 0; i < data.length; i += 1) {
      const t = i / data.length;
      const envelope = Math.pow(10, -3 * t); // -60 dB at the end
      const white = random() * 2 - 1;
      low += (white - low) * (0.55 - 0.4 * t); // damping grows with time
      data[i] = low * envelope;
    }
  });
}

/** Vinyl: a faint hiss plus sparse crackle ticks. Two seconds, looped. */
function vinylBuffer(ctx: BaseAudioContext): AudioBuffer {
  return noiseBuffer(ctx, 2, 1, (data) => {
    const random = rng(99);
    let low = 0;
    for (let i = 0; i < data.length; i += 1) {
      low += ((random() * 2 - 1) - low) * 0.5;
      data[i] = low * 0.12;
    }
    const ticks = Math.floor(data.length / ctx.sampleRate * 9);
    for (let n = 0; n < ticks; n += 1) {
      const at = Math.floor(random() * (data.length - 400));
      const size = 0.35 + random() * 0.65;
      for (let k = 0; k < 160; k += 1) data[at + k] = (data[at + k] ?? 0) + (random() * 2 - 1) * size * Math.exp(-k / 24);
    }
  });
}

function softCurve(amount: number): Float32Array<ArrayBuffer> {
  const points = 1024;
  const curve = new Float32Array(points);
  const k = 1 + amount * 28;
  // Loudness match (v0.32.2): the old make-up gain made a strongly distorted song about 7 dB louder than the original (and made the
  // on-screen visuals jump). Now the curve is scaled so a typical music level comes out as loud as it went in; only the harmonics change.
  const reference = 0.3;
  let squares = 0;
  const steps = 720;
  for (let i = 0; i < steps; i += 1) squares += Math.tanh(k * 0.6 * reference * Math.sin((2 * Math.PI * i) / steps)) ** 2;
  const makeup = Math.min(1, reference / Math.SQRT2 / Math.sqrt(squares / steps));
  for (let i = 0; i < points; i += 1) {
    const x = (i / (points - 1)) * 2 - 1;
    curve[i] = amount < 0.001 ? x : Math.tanh(k * x * 0.6) * makeup;
  }
  return curve;
}

const CLIP_CURVE = (() => {
  const curve = new Float32Array(3);
  curve[0] = -1;
  curve[1] = 0;
  curve[2] = 1;
  return curve;
})();

interface Stage {
  readonly input: AudioNode;
  readonly output: AudioNode;
  dispose(): void;
}

/** Pitch shifter: two delay taps whose delay slides (a saw), crossfaded by sin^2 windows. Pitch ratio = 1 - d(delay)/dt. */
function pitchStage(ctx: BaseAudioContext, semitones: number): Stage {
  const ratio = Math.pow(2, semitones / 12);
  const slope = Math.abs(ratio - 1); // seconds of delay per second
  const period = PITCH_WINDOW / slope;
  const length = Math.max(2, Math.floor(period * CONTROL_RATE));
  const up = ratio > 1;
  const input = ctx.createGain();
  const output = ctx.createGain();
  const sources: AudioBufferSourceNode[] = [];
  const nodes: AudioNode[] = [input, output];
  for (let tap = 0; tap < 2; tap += 1) {
    const delay = ctx.createDelay(PITCH_WINDOW + 0.05);
    delay.delayTime.value = 0;
    const gate = ctx.createGain();
    gate.gain.value = 0;
    const delayBuffer = ctx.createBuffer(1, length, CONTROL_RATE);
    const gateBuffer = ctx.createBuffer(1, length, CONTROL_RATE);
    const d = delayBuffer.getChannelData(0);
    const g = gateBuffer.getChannelData(0);
    for (let i = 0; i < length; i += 1) {
      const phase = (i / length + tap * 0.5) % 1;
      d[i] = PITCH_WINDOW * (up ? 1 - phase : phase) + 0.002;
      g[i] = Math.pow(Math.sin(Math.PI * phase), 2);
    }
    const delayDrive = ctx.createBufferSource();
    const gateDrive = ctx.createBufferSource();
    for (const [drive, buffer, target] of [[delayDrive, delayBuffer, delay.delayTime], [gateDrive, gateBuffer, gate.gain]] as const) {
      drive.buffer = buffer;
      drive.loop = true;
      drive.connect(target);
      drive.start(0);
      sources.push(drive);
    }
    input.connect(delay);
    delay.connect(gate);
    gate.connect(output);
    nodes.push(delay, gate);
  }
  return {
    input,
    output,
    dispose() {
      for (const s of sources) {
        try { s.stop(); } catch { /* already stopped */ }
        s.disconnect();
      }
      for (const n of nodes) n.disconnect();
    },
  };
}

/** Mid/side stereo width. */
function widthStage(ctx: BaseAudioContext, width: number): Stage & { setWidth(w: number): void } {
  const input = ctx.createGain();
  const splitter = ctx.createChannelSplitter(2);
  const merger = ctx.createChannelMerger(2);
  input.channelCount = 2;
  input.channelCountMode = 'explicit';
  input.connect(splitter);
  const gain = (value: number): GainNode => {
    const g = ctx.createGain();
    g.gain.value = value;
    return g;
  };
  // mid = (L+R)/2, side = (L-R)/2 ; L' = mid + w*side, R' = mid - w*side
  const lToMid = gain(0.5), rToMid = gain(0.5), lToSide = gain(0.5), rToSide = gain(-0.5);
  splitter.connect(lToMid, 0);
  splitter.connect(rToMid, 1);
  splitter.connect(lToSide, 0);
  splitter.connect(rToSide, 1);
  const mid = ctx.createGain();
  const side = ctx.createGain();
  lToMid.connect(mid);
  rToMid.connect(mid);
  lToSide.connect(side);
  rToSide.connect(side);
  const sideScaled = gain(width);
  const sideInverted = gain(-width);
  side.connect(sideScaled);
  side.connect(sideInverted);
  const left = ctx.createGain();
  const right = ctx.createGain();
  mid.connect(left);
  mid.connect(right);
  sideScaled.connect(left);
  sideInverted.connect(right);
  left.connect(merger, 0, 0);
  right.connect(merger, 0, 1);
  const all: AudioNode[] = [input, splitter, merger, lToMid, rToMid, lToSide, rToSide, mid, side, sideScaled, sideInverted, left, right];
  return {
    input,
    output: merger,
    setWidth(w) {
      sideScaled.gain.value = w;
      sideInverted.gain.value = -w;
    },
    dispose() {
      for (const n of all) n.disconnect();
    },
  };
}

export function createSoundLabChain(ctx: BaseAudioContext, initial: SoundLabParams): SoundLabChain {
  const disposables: (() => void)[] = [];
  let params = initial;

  const input = ctx.createGain();
  const output = ctx.createGain();
  output.gain.value = 0.9;

  const highpass = ctx.createBiquadFilter();
  highpass.type = 'highpass';
  highpass.Q.value = 0.707;
  const lowpass = ctx.createBiquadFilter();
  lowpass.type = 'lowpass';
  lowpass.Q.value = 0.707;
  const bass = ctx.createBiquadFilter();
  bass.type = 'lowshelf';
  bass.frequency.value = 160;
  const vocal = ctx.createBiquadFilter();
  vocal.type = 'peaking';
  vocal.frequency.value = 2200;
  vocal.Q.value = 0.9;
  const treble = ctx.createBiquadFilter();
  treble.type = 'highshelf';
  treble.frequency.value = 6000;

  const shaper = ctx.createWaveShaper();
  shaper.oversample = '2x';
  const preShaper = ctx.createGain();

  // space: dry + reverb + echo, summed
  const space = ctx.createGain();
  const dry = ctx.createGain();
  const convolver = ctx.createConvolver();
  const reverbSend = ctx.createGain();
  const reverbReturn = ctx.createGain();
  const echoDelay = ctx.createDelay(1.1);
  const echoFeedback = ctx.createGain();
  const echoTone = ctx.createBiquadFilter();
  echoTone.type = 'lowpass';
  echoTone.frequency.value = 4200;
  const echoReturn = ctx.createGain();
  dry.connect(space);
  reverbSend.connect(convolver);
  convolver.connect(reverbReturn);
  reverbReturn.connect(space);
  echoDelay.connect(echoTone);
  echoTone.connect(echoFeedback);
  echoFeedback.connect(echoDelay);
  echoTone.connect(echoReturn);
  echoReturn.connect(space);

  const chopGate = ctx.createGain();
  const trim = ctx.createGain();
  const compressor = ctx.createDynamicsCompressor();
  compressor.threshold.value = -4;
  compressor.knee.value = 8;
  compressor.ratio.value = 12;
  compressor.attack.value = 0.003;
  compressor.release.value = 0.2;
  const clip = ctx.createWaveShaper();
  clip.curve = CLIP_CURVE;

  // fixed part of the path
  input.connect(highpass);
  highpass.connect(lowpass);
  lowpass.connect(bass);
  bass.connect(vocal);
  vocal.connect(treble);
  // `treble` is wired to the optional stages in `wire()`; the tail is fixed:
  space.connect(chopGate);
  // chopGate -> (auto-pan) -> trim in wire()
  trim.connect(compressor);
  compressor.connect(clip);
  clip.connect(output);
  void preShaper;

  let pitch: Stage | undefined;
  let pitchKey = '';
  let widthNode: (Stage & { setWidth(w: number): void }) | undefined;
  let panner: { node: StereoPannerNode; lfo: OscillatorNode; depth: GainNode } | undefined;
  let chop: { lfo: OscillatorNode; smooth: BiquadFilterNode; depth: GainNode } | undefined;
  let vinyl: { source: AudioBufferSourceNode; gain: GainNode } | undefined;
  let irDecay = -1;
  let wired = '';

  function stopSource(node: AudioScheduledSourceNode): void {
    try { node.stop(); } catch { /* already stopped */ }
    node.disconnect();
  }

  function wire(): void {
    const useDistortion = params.distortion > 0.001;
    const useWidth = Math.abs(params.width - 1) > 0.001;
    const usePan = params.panSpeed > 0.001;
    const usePitch = Math.abs(params.pitch) >= 0.05;
    const key = [usePitch ? params.pitch.toFixed(2) : 'off', useDistortion, useWidth, usePan].join();
    if (key === wired) return;
    wired = key;

    // pitch shifter sits at the very front
    input.disconnect();
    if (pitch !== undefined && !usePitch) { pitch.dispose(); pitch = undefined; pitchKey = ''; }
    if (usePitch) {
      const nextKey = params.pitch.toFixed(2);
      if (pitch === undefined || pitchKey !== nextKey) {
        pitch?.dispose();
        pitch = pitchStage(ctx, params.pitch);
        pitchKey = nextKey;
      }
      input.connect(pitch.input);
      pitch.output.connect(highpass);
    } else {
      input.connect(highpass);
    }

    treble.disconnect();
    shaper.disconnect();
    if (widthNode !== undefined) {
      widthNode.output.disconnect();
      if (!useWidth) { widthNode.dispose(); widthNode = undefined; }
    }
    let tail: AudioNode = treble;
    if (useDistortion) {
      tail.connect(shaper);
      tail = shaper;
    }
    if (useWidth) {
      widthNode ??= widthStage(ctx, params.width);
      tail.connect(widthNode.input);
      tail = widthNode.output;
    }
    tail.connect(dry);
    tail.connect(reverbSend);
    tail.connect(echoDelay);
    // reverb/echo send levels are static 1; the return gains carry the amount

    chopGate.disconnect();
    if (panner !== undefined) {
      panner.node.disconnect();
      if (!usePan) { stopSource(panner.lfo); panner.depth.disconnect(); panner = undefined; }
    }
    if (usePan) {
      if (panner === undefined) {
        const node = ctx.createStereoPanner();
        const lfo = ctx.createOscillator();
        lfo.type = 'sine';
        const depth = ctx.createGain();
        lfo.connect(depth);
        depth.connect(node.pan);
        lfo.start();
        panner = { node, lfo, depth };
      }
      chopGate.connect(panner.node);
      panner.node.connect(trim);
    } else {
      chopGate.connect(trim);
    }
  }

  function apply(): void {
    const now = ctx.currentTime;
    const ramp = (param: AudioParam, value: number, seconds = 0.03): void => {
      param.setTargetAtTime(value, now, seconds);
    };
    highpass.frequency.value = params.highpass;
    lowpass.frequency.value = params.lowpass;
    bass.gain.value = params.bass;
    vocal.gain.value = params.vocal;
    treble.gain.value = params.treble;
    if (params.distortion > 0.001) shaper.curve = softCurve(params.distortion);
    widthNode?.setWidth(params.width);

    const reverbAmount = params.reverb * params.wet;
    ramp(reverbReturn.gain, reverbAmount * 1.4);
    ramp(dry.gain, 1 - Math.min(0.5, reverbAmount * 0.5));
    if (reverbAmount > 0.001 && Math.abs(irDecay - params.reverbDecay) > 0.04) {
      convolver.buffer = impulseResponse(ctx, params.reverbDecay);
      irDecay = params.reverbDecay;
    }
    const echoAmount = params.echo * params.wet;
    echoDelay.delayTime.value = Math.min(1, Math.max(0.05, params.echoDelay));
    ramp(echoFeedback.gain, Math.min(LIMITS.echoFeedback.max, params.echoFeedback));
    ramp(echoReturn.gain, echoAmount * 1.1);
    // the echo line only receives sound while it is audible
    // (its send is the `tail -> echoDelay` connection made in wire(); a zero return keeps it silent)

    if (panner !== undefined) {
      panner.lfo.frequency.value = params.panSpeed;
      panner.depth.gain.value = params.panDepth;
    }

    // chopping: a soft square LFO opens and closes the gate
    const choppingNow = params.chopRate > 0.01 && params.chopDepth > 0.01;
    if (choppingNow) {
      if (chop === undefined) {
        const lfo = ctx.createOscillator();
        lfo.type = 'square';
        const smooth = ctx.createBiquadFilter();
        smooth.type = 'lowpass';
        smooth.frequency.value = 60;
        const depth = ctx.createGain();
        lfo.connect(smooth);
        smooth.connect(depth);
        depth.connect(chopGate.gain);
        lfo.start();
        chop = { lfo, smooth, depth };
      }
      chop.lfo.frequency.value = params.chopRate;
      chop.depth.gain.value = params.chopDepth / 2;
      chopGate.gain.value = 1 - params.chopDepth / 2;
    } else if (chop !== undefined) {
      stopSource(chop.lfo);
      chop.smooth.disconnect();
      chop.depth.disconnect();
      chop = undefined;
      chopGate.gain.value = 1;
    }

    if (params.vinyl > 0.001) {
      if (vinyl === undefined) {
        const source = ctx.createBufferSource();
        source.buffer = vinylBuffer(ctx);
        source.loop = true;
        const gain = ctx.createGain();
        source.connect(gain);
        gain.connect(trim);
        source.start();
        vinyl = { source, gain };
      }
      vinyl.gain.gain.value = params.vinyl * 1.6;
    } else if (vinyl !== undefined) {
      stopSource(vinyl.source);
      vinyl.gain.disconnect();
      vinyl = undefined;
    }
  }

  wire();
  apply();

  return {
    input,
    output,
    update(next) {
      params = next;
      wire();
      apply();
    },
    dispose() {
      pitch?.dispose();
      widthNode?.dispose();
      if (panner !== undefined) { stopSource(panner.lfo); panner.depth.disconnect(); panner.node.disconnect(); }
      if (chop !== undefined) { stopSource(chop.lfo); chop.smooth.disconnect(); chop.depth.disconnect(); }
      if (vinyl !== undefined) { stopSource(vinyl.source); vinyl.gain.disconnect(); }
      for (const n of [input, output, highpass, lowpass, bass, vocal, treble, shaper, preShaper, space, dry, convolver, reverbSend, reverbReturn, echoDelay, echoFeedback, echoTone, echoReturn, chopGate, trim, compressor, clip]) n.disconnect();
      for (const d of disposables) d();
      pitch = undefined; widthNode = undefined; panner = undefined; chop = undefined; vinyl = undefined;
    },
  };
}
