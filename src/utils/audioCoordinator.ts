export type AudioChannel = 'media' | 'click';

type PauseCallback = () => void;
type TogglePlayCallback = () => void | Promise<void>;

interface RegisteredAudioPlayer {
  channel: AudioChannel;
  pause: PauseCallback;
  togglePlay?: TogglePlayCallback;
}

/**
 * Module-level 2-channel audio coordinator ('media' vs 'click'):
 * - Enforces single active playback per channel so Practice Audio & Phase 5 alphaTab
 *   never overlap on 'media', while Phase 6 Metronome runs independently on 'click'.
 * - Exposes `toggle(id)` / `toggleActive(channel)` so Phase 6's `Space` resolver
 *   can toggle any registered media or click player (including lazy Stage 2 init)
 *   by raw `block.id` without reaching into player internals.
 * - Song-to-song switches call `pauseChannel('media')` / `pauseMedia()`.
 * - Leaving SongPage, account resets, and destructive restores call `stopAll()`.
 */
class AudioCoordinator {
  private readonly players = new Map<string, RegisteredAudioPlayer>();
  private readonly activeByChannel: Record<AudioChannel, string | null> = {
    media: null,
    click: null,
  };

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
        }
      }
    };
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
  }

  notifyPause(id: string): void {
    const entry = this.players.get(id);
    if (entry) {
      if (this.activeByChannel[entry.channel] === id) {
        this.activeByChannel[entry.channel] = null;
      }
      return;
    }
    if (this.activeByChannel.media === id) this.activeByChannel.media = null;
    if (this.activeByChannel.click === id) this.activeByChannel.click = null;
  }

  getActiveId(channel: AudioChannel): string | null {
    return this.activeByChannel[channel];
  }

  pauseChannel(channel: AudioChannel): void {
    this.activeByChannel[channel] = null;
    for (const player of this.players.values()) {
      if (player.channel !== channel) continue;
      try {
        player.pause();
      } catch {
        // Ignore pause errors
      }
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
