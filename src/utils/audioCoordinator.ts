type PauseCallback = () => void;

/**
 * Module-level singleton ensuring only one Practice Audio Block plays at a time
 * app-wide, and pausing active playback whenever the user switches songs or leaves.
 */
class AudioCoordinator {
  private readonly players = new Map<string, PauseCallback>();
  private activeId: string | null = null;

  register(id: string, pauseFn: PauseCallback): () => void {
    this.players.set(id, pauseFn);
    return () => {
      this.players.delete(id);
      if (this.activeId === id) {
        this.activeId = null;
      }
    };
  }

  notifyPlay(id: string): void {
    this.activeId = id;
    for (const [playerId, pauseFn] of this.players.entries()) {
      if (playerId !== id) {
        try {
          pauseFn();
        } catch {
          // Ignore pause errors on unmounting audio elements
        }
      }
    }
  }

  notifyPause(id: string): void {
    if (this.activeId === id) {
      this.activeId = null;
    }
  }

  pauseAll(): void {
    this.activeId = null;
    for (const pauseFn of this.players.values()) {
      try {
        pauseFn();
      } catch {
        // Ignore pause errors
      }
    }
  }
}

export const audioCoordinator = new AudioCoordinator();
