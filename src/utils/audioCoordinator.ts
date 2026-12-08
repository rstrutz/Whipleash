export type AudioChannel = 'media' | 'click';

type ExtendedAudioContextCtor = typeof AudioContext;

const unlockedAudioContexts = new WeakSet<AudioContext>();

function getAudioContextCtor(): ExtendedAudioContextCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as Window & { webkitAudioContext?: ExtendedAudioContextCtor };
  return window.AudioContext ?? w.webkitAudioContext ?? null;
}

/**
 * Synchronously switches iOS 17+ WebKit's AudioSession to `'playback'` so Web Audio
 * (alphaTab, Metronome) and media playback remain audible when the hardware
 * Ring/Silent switch is on Silent. Safely no-ops on browsers without `navigator.audioSession`.
 */
export function ensurePlaybackAudioSession(): boolean {
  if (typeof navigator === 'undefined') return false;
  try {
    const nav = navigator as Navigator & {
      audioSession?: { type?: string };
    };
    if (nav.audioSession && 'type' in nav.audioSession) {
      if (nav.audioSession.type !== 'playback') {
        nav.audioSession.type = 'playback';
      }
      return nav.audioSession.type === 'playback';
    }
  } catch {
    // Ignore unsupported or read-only audioSession implementations
  }
  return false;
}

/**
 * Synchronously unlocks/resumes a Web Audio `AudioContext` inside a user gesture
 * (handling both `'suspended'` and iOS `'interrupted'` states) and primes WebKit
 * with a 1-sample silent buffer so audio remains unlocked across async fetches
 * (such as Stage 2 lazy `sonivox.sf2` loading).
 */
export function unlockWebAudioContextSync(ctx?: AudioContext | null): void {
  ensurePlaybackAudioSession();

  if (ctx) {
    try {
      const state = ctx.state as AudioContextState | 'interrupted';
      if (state === 'suspended' || state === 'interrupted') {
        if (typeof ctx.resume === 'function') {
          void Promise.resolve(ctx.resume()).catch(() => {
            // Ignore transient resume rejections outside user gesture
          });
        }
      }
      if (
        state !== 'closed' &&
        (!unlockedAudioContexts.has(ctx) || state !== 'running') &&
        typeof ctx.createBuffer === 'function' &&
        typeof ctx.createBufferSource === 'function'
      ) {
        const sampleRate =
          typeof ctx.sampleRate === 'number' && ctx.sampleRate > 0 ? ctx.sampleRate : 44100;
        const buffer = ctx.createBuffer(1, 1, sampleRate);
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(ctx.destination);
        source.start(0);
        unlockedAudioContexts.add(ctx);
      }
    } catch {
      // Ignore Web Audio unlock errors on restricted contexts
    }
    return;
  }

  // Fallback when no active AudioContext exists yet: prime WebKit inside the gesture
  const Ctor = getAudioContextCtor();
  if (!Ctor) return;
  let tempCtx: AudioContext | null = null;
  try {
    tempCtx = new Ctor();
    if (typeof tempCtx.resume === 'function') {
      void Promise.resolve(tempCtx.resume()).catch(() => {});
    }
    if (
      typeof tempCtx.createBuffer === 'function' &&
      typeof tempCtx.createBufferSource === 'function'
    ) {
      const sampleRate =
        typeof tempCtx.sampleRate === 'number' && tempCtx.sampleRate > 0
          ? tempCtx.sampleRate
          : 44100;
      const buffer = tempCtx.createBuffer(1, 1, sampleRate);
      const source = tempCtx.createBufferSource();
      source.buffer = buffer;
      source.connect(tempCtx.destination);
      source.start(0);
    }
  } catch {
    // Ignore fallback unlock errors
  } finally {
    if (tempCtx && typeof tempCtx.close === 'function') {
      void Promise.resolve(tempCtx.close()).catch(() => {});
    }
  }
}

type PauseCallback = () => void;
type TogglePlayCallback = () => void | Promise<void>;

export interface AudioChannelEvent {
  type: 'play' | 'pause';
  channel: AudioChannel;
  id: string;
}

type ChannelEventListener = (event: AudioChannelEvent) => void;

interface RegisteredAudioPlayer {
  channel: AudioChannel;
  pause: PauseCallback;
  togglePlay?: TogglePlayCallback;
}

export interface SpaceResolverBlock {
  id: string;
  type: string;
  __unknownRaw?: true;
}

export interface SpaceResolverInput {
  activeMediaId: string | null;
  popOut: {
    mode: 'closed' | 'side' | 'fullscreen' | 'dual';
    primaryId: string | null;
    secondaryId: string | null;
  };
  lastTargetId: string | null;
  blocks: readonly SpaceResolverBlock[];
}

export type SpaceResolverResult =
  | { action: 'pause'; targetId: string; step: 1 }
  | { action: 'toggle'; targetId: string; step: 2 | 3 | 4 }
  | { action: 'noop'; targetId: null; step: 5 };

function isPlayableMediaBlock(block: SpaceResolverBlock | undefined): boolean {
  if (!block || block.__unknownRaw === true) return false;
  return block.type === 'audio' || block.type === 'score';
}

/**
 * Deterministic 5-Step `Space` Playback Resolver:
 * 1. Currently playing `audio` or `alphatab` (`score`) source -> pause it.
 * 2. Active Pop-Out / Fullscreen / Dual Split (Pane A -> Pane B) `AudioBlock` or `ScoreBlock` -> toggle it.
 * 3. Last-interacted `AudioBlock` or `ScoreBlock` in current song (`lastTargetId`, reset on song switch) -> toggle it.
 * 4. First `AudioBlock` or `ScoreBlock` in `song.blocks[]` stack order -> toggle it.
 * 5. No `AudioBlock` or `ScoreBlock` on song -> no-op (caller MUST NOT call `e.preventDefault()`).
 */
export function resolveSpacePlaybackAction(input: SpaceResolverInput): SpaceResolverResult {
  const byId = new Map<string, SpaceResolverBlock>();
  for (const b of input.blocks) {
    byId.set(b.id, b);
  }

  // Step 1: Currently playing audio or alphaTab source -> pause it
  if (input.activeMediaId) {
    return { action: 'pause', targetId: input.activeMediaId, step: 1 };
  }

  // Step 2: Active Pop-Out / Fullscreen / Dual Split (Pane A -> Pane B)
  if (input.popOut.mode !== 'closed') {
    if (input.popOut.primaryId && isPlayableMediaBlock(byId.get(input.popOut.primaryId))) {
      return { action: 'toggle', targetId: input.popOut.primaryId, step: 2 };
    }
    if (
      input.popOut.mode === 'dual' &&
      input.popOut.secondaryId &&
      isPlayableMediaBlock(byId.get(input.popOut.secondaryId))
    ) {
      return { action: 'toggle', targetId: input.popOut.secondaryId, step: 2 };
    }
  }

  // Step 3: Last-interacted AudioBlock or ScoreBlock in current song
  if (input.lastTargetId && isPlayableMediaBlock(byId.get(input.lastTargetId))) {
    return { action: 'toggle', targetId: input.lastTargetId, step: 3 };
  }

  // Step 4: First AudioBlock or ScoreBlock in song.blocks[] stack order
  const firstMediaBlock = input.blocks.find((b) => isPlayableMediaBlock(b));
  if (firstMediaBlock) {
    return { action: 'toggle', targetId: firstMediaBlock.id, step: 4 };
  }

  // Step 5: No AudioBlock or ScoreBlock on song -> no-op (preserve native Space scroll)
  return { action: 'noop', targetId: null, step: 5 };
}

/**
 * Module-level 2-channel audio coordinator ('media' vs 'click'):
 * - Enforces single active playback per channel so Practice Audio & alphaTab
 *   never overlap on 'media', while Metronome runs independently on 'click'.
 * - Exposes `toggle(id)` / `toggleActive(channel)` / `pause(id)` so the 5-step `Space`
 *   resolver can control any registered media or click player (including Stage 2 lazy init)
 *   by raw `block.id` without reaching into player internals.
 * - Song-to-song switches call `pauseChannel('media')` / `pauseMedia()`.
 * - Leaving SongPage, account resets, and destructive restores call `stopAll()`.
 */
class AudioCoordinator {
  private readonly players = new Map<string, RegisteredAudioPlayer>();
  private readonly listeners = new Set<ChannelEventListener>();
  private readonly activeByChannel: Record<AudioChannel, string | null> = {
    media: null,
    click: null,
  };

  private emit(event: AudioChannelEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Ignore subscriber errors
      }
    }
  }

  subscribe(listener: ChannelEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  register(
    id: string,
    pauseFn: PauseCallback,
    channel: AudioChannel = 'media',
    togglePlayFn?: TogglePlayCallback,
  ): () => void {
    this.players.set(id, { channel, pause: pauseFn, togglePlay: togglePlayFn });
    return () => {
      const existing = this.players.get(id);
      if (existing) {
        this.players.delete(id);
        if (this.activeByChannel[existing.channel] === id) {
          this.activeByChannel[existing.channel] = null;
          this.emit({ type: 'pause', channel: existing.channel, id });
        }
      }
    };
  }

  hasPlayer(id: string): boolean {
    return this.players.has(id);
  }

  pause(id: string): boolean {
    const entry = this.players.get(id);
    if (!entry) return false;
    if (this.activeByChannel[entry.channel] === id) {
      this.activeByChannel[entry.channel] = null;
    }
    try {
      entry.pause();
    } catch {
      // Ignore pause errors on unmounting elements
    }
    this.emit({ type: 'pause', channel: entry.channel, id });
    return true;
  }

  toggle(id: string): boolean {
    const entry = this.players.get(id);
    if (!entry?.togglePlay) return false;
    try {
      void Promise.resolve(entry.togglePlay()).catch(() => {
        // Ignore rejected toggle promises from unmounting/blocked audio elements
      });
    } catch {
      // Ignore sync toggle errors
    }
    return true;
  }

  toggleActive(channel: AudioChannel): boolean {
    const activeId = this.activeByChannel[channel];
    if (!activeId) return false;
    return this.toggle(activeId);
  }

  notifyPlay(id: string): void {
    ensurePlaybackAudioSession();
    const entry = this.players.get(id);
    if (!entry) return;

    this.activeByChannel[entry.channel] = id;
    for (const [playerId, player] of this.players.entries()) {
      if (playerId !== id && player.channel === entry.channel) {
        try {
          player.pause();
        } catch {
          // Ignore pause errors on unmounting audio elements
        }
      }
    }
    this.emit({ type: 'play', channel: entry.channel, id });
  }

  notifyPause(id: string): void {
    const entry = this.players.get(id);
    if (entry) {
      if (this.activeByChannel[entry.channel] === id) {
        this.activeByChannel[entry.channel] = null;
        this.emit({ type: 'pause', channel: entry.channel, id });
      }
      return;
    }
    if (this.activeByChannel.media === id) {
      this.activeByChannel.media = null;
      this.emit({ type: 'pause', channel: 'media', id });
    }
    if (this.activeByChannel.click === id) {
      this.activeByChannel.click = null;
      this.emit({ type: 'pause', channel: 'click', id });
    }
  }

  getActiveId(channel: AudioChannel): string | null {
    return this.activeByChannel[channel];
  }

  pauseChannel(channel: AudioChannel): void {
    const prevActive = this.activeByChannel[channel];
    this.activeByChannel[channel] = null;
    for (const player of this.players.values()) {
      if (player.channel !== channel) continue;
      try {
        player.pause();
      } catch {
        // Ignore pause errors
      }
    }
    if (prevActive) {
      this.emit({ type: 'pause', channel, id: prevActive });
    }
  }

  pauseMedia(): void {
    this.pauseChannel('media');
  }

  stopAll(): void {
    this.pauseChannel('media');
    this.pauseChannel('click');
  }
}

export const audioCoordinator = new AudioCoordinator();
