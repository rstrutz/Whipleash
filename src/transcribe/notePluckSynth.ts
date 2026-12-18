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

  dispose(): void {
    const ctx = this.ctx;
    this.ctx = null;
    if (ctx && ctx.state !== 'closed' && typeof ctx.close === 'function') {
      void Promise.resolve(ctx.close()).catch(() => {});
    }
  }
}
