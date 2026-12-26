import type { DrumPieceId } from './engine/types';
import {
  ensurePlaybackAudioSession,
  unlockWebAudioContextSync,
} from '../utils/audioCoordinator';

type ExtendedAudioContextCtor = typeof AudioContext;

function getAudioContextCtor(): ExtendedAudioContextCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as Window & { webkitAudioContext?: ExtendedAudioContextCtor };
  return window.AudioContext ?? w.webkitAudioContext ?? null;
}

export function midiToFrequencyHz(midiPitch: number): number {
  return 440 * Math.pow(2, (midiPitch - 69) / 12);
}

/**
 * Lightweight Web Audio plucked-string preview synthesizer for Clean Up note taps.
 * Initializes lazily on first tap and NEVER fetches `sonivox.sf2`.
 */
export class NotePluckSynth {
  private ctx: AudioContext | null = null;

  private ensureContext(): AudioContext | null {
    if (this.ctx && this.ctx.state !== 'closed') {
      ensurePlaybackAudioSession();
      unlockWebAudioContextSync(this.ctx);
      return this.ctx;
    }

    const Ctor = getAudioContextCtor();
    if (!Ctor) return null;

    try {
      ensurePlaybackAudioSession();
      const ctx = new Ctor();
      this.ctx = ctx;
      unlockWebAudioContextSync(ctx);
      return ctx;
    } catch {
      return null;
    }
  }

  playMidi(midiPitch: number, isBass = false): void {
    const ctx = this.ensureContext();
    if (!ctx) return;

    try {
      const now = ctx.currentTime;
      const freq = midiToFrequencyHz(midiPitch);
      const decaySec = isBass ? 0.48 : 0.36;

      // Fundamental triangle + gentle 2nd harmonic sine for warm plucked-string timbre
      const oscMain = ctx.createOscillator();
      oscMain.type = 'triangle';
      oscMain.frequency.setValueAtTime(freq, now);

      const oscHarm = ctx.createOscillator();
      oscHarm.type = 'sine';
      oscHarm.frequency.setValueAtTime(freq * 2, now);

      const harmGain = ctx.createGain();
      harmGain.gain.setValueAtTime(0.18, now);
      harmGain.gain.exponentialRampToValueAtTime(0.001, now + decaySec * 0.65);

      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.Q.setValueAtTime(1.2, now);
      const startCutoff = Math.min(4800, Math.max(700, freq * (isBass ? 5.5 : 7.5)));
      const endCutoff = Math.min(1400, Math.max(240, freq * 1.8));
      filter.frequency.setValueAtTime(startCutoff, now);
      filter.frequency.exponentialRampToValueAtTime(endCutoff, now + decaySec);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(0.24, now + 0.006);
      env.gain.exponentialRampToValueAtTime(0.0008, now + decaySec);

      oscMain.connect(filter);
      oscHarm.connect(harmGain);
      harmGain.connect(filter);
      filter.connect(env);
      env.connect(ctx.destination);

      oscMain.start(now);
      oscHarm.start(now);
      oscMain.stop(now + decaySec + 0.03);
      oscHarm.stop(now + decaySec + 0.03);
    } catch {
      // Ignore transient Web Audio scheduling errors
    }
  }

  /**
   * Lightweight synthesized percussive hit preview for Drums Clean Up taps
   * (zero bundled samples, strictly zero `sonivox.sf2` fetch).
   */
  playDrumPiece(piece: DrumPieceId): void {
    const ctx = this.ensureContext();
    if (!ctx) return;

    try {
      const now = ctx.currentTime;

      if (piece === 'kick') {
        const osc = ctx.createOscillator();
        const env = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(140, now);
        osc.frequency.exponentialRampToValueAtTime(46, now + 0.14);
        env.gain.setValueAtTime(0.0001, now);
        env.gain.linearRampToValueAtTime(0.36, now + 0.004);
        env.gain.exponentialRampToValueAtTime(0.0008, now + 0.22);
        osc.connect(env);
        env.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.24);
        return;
      }

      if (
        piece === 'tom' ||
        piece === 'tom-high' ||
        piece === 'tom-mid' ||
        piece === 'tom-floor'
      ) {
        const osc = ctx.createOscillator();
        const env = ctx.createGain();
        osc.type = 'triangle';
        const startHz =
          piece === 'tom-floor' ? 118 : piece === 'tom-mid' ? 152 : 192;
        const endHz =
          piece === 'tom-floor' ? 72 : piece === 'tom-mid' ? 96 : 120;
        osc.frequency.setValueAtTime(startHz, now);
        osc.frequency.exponentialRampToValueAtTime(endHz, now + 0.16);
        env.gain.setValueAtTime(0.0001, now);
        env.gain.linearRampToValueAtTime(0.28, now + 0.004);
        env.gain.exponentialRampToValueAtTime(0.0008, now + 0.24);
        osc.connect(env);
        env.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.26);
        return;
      }

      // Noise buffer for snare, hi-hats, and cymbals
      const isCrash = piece === 'cymbal' || piece === 'crash';
      const isRide = piece === 'ride';
      const dur = isCrash
        ? 0.34
        : isRide
          ? 0.26
          : piece === 'hihat-open'
            ? 0.24
            : piece === 'snare'
              ? 0.16
              : 0.07;
      const sampleRate = ctx.sampleRate || 44100;
      const length = Math.max(1, Math.floor(sampleRate * dur));
      const buffer = ctx.createBuffer(1, length, sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < length; i += 1) {
        data[i] = Math.random() * 2 - 1;
      }

      const noise = ctx.createBufferSource();
      noise.buffer = buffer;

      const filter = ctx.createBiquadFilter();
      if (piece === 'snare') {
        filter.type = 'bandpass';
        filter.frequency.setValueAtTime(1800, now);
        filter.Q.setValueAtTime(0.9, now);
      } else if (isRide) {
        filter.type = 'bandpass';
        filter.frequency.setValueAtTime(5800, now);
        filter.Q.setValueAtTime(2.6, now);
      } else {
        filter.type = 'highpass';
        filter.frequency.setValueAtTime(isCrash ? 5200 : 6800, now);
      }

      const env = ctx.createGain();
      const peak = piece === 'snare' ? 0.26 : isCrash || isRide ? 0.16 : 0.18;
      env.gain.setValueAtTime(0.0001, now);
      env.gain.linearRampToValueAtTime(peak, now + 0.003);
      env.gain.exponentialRampToValueAtTime(0.0008, now + dur);

      noise.connect(filter);
      filter.connect(env);
      env.connect(ctx.destination);
      noise.start(now);
      noise.stop(now + dur + 0.02);

      if (piece === 'snare') {
        const body = ctx.createOscillator();
        const bodyEnv = ctx.createGain();
        body.type = 'triangle';
        body.frequency.setValueAtTime(210, now);
        body.frequency.exponentialRampToValueAtTime(145, now + 0.08);
        bodyEnv.gain.setValueAtTime(0.0001, now);
        bodyEnv.gain.linearRampToValueAtTime(0.2, now + 0.003);
        bodyEnv.gain.exponentialRampToValueAtTime(0.0008, now + 0.1);
        body.connect(bodyEnv);
        bodyEnv.connect(ctx.destination);
        body.start(now);
        body.stop(now + 0.12);
      }
    } catch {
      // Ignore transient Web Audio scheduling errors
    }
  }

  dispose(): void {
    const ctx = this.ctx;
    this.ctx = null;
    if (ctx && ctx.state !== 'closed' && typeof ctx.close === 'function') {
      void Promise.resolve(ctx.close()).catch(() => {});
    }
  }
}
