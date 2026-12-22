import {
  DEFAULT_SCORE_MASTER_VOLUME,
  createScoreTrackMix,
  type ScoreTrackMixState,
} from '../music/scoreMix';

export interface ScoreLockstepRange {
  startTick: number;
  endTick: number;
}

export interface ScoreLockstepState {
  isPlaying: boolean;
  loadingSoundfont: boolean;
  countInFrozen: boolean;
  speed: number;
  countIn: boolean;
  currentBar: number;
  totalBars: number;
  currentTimeMs: number;
  currentTick: number;
  loopStartBar: number | null;
  loopEndBar: number | null;
  loopEnabled: boolean;
  playbackRange: ScoreLockstepRange | null;
  masterVolume: number;
  trackMix: ScoreTrackMixState;
}

export interface ScoreLockstepPositionEvent {
  currentTimeMs: number;
  currentTick: number;
  isSeek: boolean;
  currentBar: number;
}

export interface ScoreLockstepMasterCommands {
  togglePlayPause: () => void | Promise<void>;
  seekTick: (tick: number, barNumber?: number) => void;
  setSpeed: (nextSpeed: number) => void;
  toggleCountIn: () => void;
  setLoopA: () => void;
  setLoopB: (endBar?: number) => void;
  toggleLoop: () => void;
  clearLoop: () => void;
  setMasterVolume: (nextVolume: number) => void;
  toggleMasterMute: () => void;
  setTrackVolume: (trackIdx: number, nextVolume: number) => void;
  toggleTrackMute: (trackIdx: number) => void;
  toggleTrackSolo: (trackIdx: number) => void;
  resetTrackMix: () => void;
}

type StateListener = (state: ScoreLockstepState) => void;
type PositionListener = (pos: ScoreLockstepPositionEvent) => void;

function createInitialLockstepState(): ScoreLockstepState {
  return {
    isPlaying: false,
    loadingSoundfont: false,
    countInFrozen: false,
    speed: 1.0,
    countIn: false,
    currentBar: 1,
    totalBars: 0,
    currentTimeMs: 0,
    currentTick: 0,
    loopStartBar: null,
    loopEndBar: null,
    loopEnabled: false,
    playbackRange: null,
    masterVolume: DEFAULT_SCORE_MASTER_VOLUME,
    trackMix: createScoreTrackMix(),
  };
}

/**
 * Ephemeral single-synth lockstep transport bridge connecting Pane A (audio master)
 * and Pane B (visual-only `PlayerMode.EnabledExternalMedia` follower) during Wide-Desktop
 * (`>= 1024px`) Same-Tab Multi-Instrument Dual Split.
 */
export class ScoreLockstepBridge {
  private state: ScoreLockstepState = createInitialLockstepState();
  private stateListeners = new Set<StateListener>();
  private positionListeners = new Set<PositionListener>();
  private masterCommands: ScoreLockstepMasterCommands | null = null;

  getSnapshot(): ScoreLockstepState {
    return this.state;
  }

  registerMasterCommands(commands: ScoreLockstepMasterCommands): () => void {
    this.masterCommands = commands;
    return () => {
      if (this.masterCommands === commands) {
        this.masterCommands = null;
      }
    };
  }

  publishState(patch: Partial<ScoreLockstepState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.stateListeners) {
      listener(this.state);
    }
  }

  publishPosition(pos: ScoreLockstepPositionEvent): void {
    this.state = {
      ...this.state,
      currentTimeMs: pos.currentTimeMs,
      currentTick: pos.currentTick,
      currentBar: pos.currentBar,
    };
    for (const listener of this.positionListeners) {
      listener(pos);
    }
  }

  subscribeState(listener: StateListener): () => void {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  subscribePosition(listener: PositionListener): () => void {
    this.positionListeners.add(listener);
    return () => {
      this.positionListeners.delete(listener);
    };
  }

  requestPlayPause(): void {
    void this.masterCommands?.togglePlayPause();
  }

  requestSeekTick(tick: number, barNumber?: number): void {
    const safeTick = Number.isFinite(tick) ? Math.max(0, tick) : 0;
    this.masterCommands?.seekTick(safeTick, barNumber);
  }

  requestSpeed(nextSpeed: number): void {
    this.masterCommands?.setSpeed(nextSpeed);
  }

  requestToggleCountIn(): void {
    this.masterCommands?.toggleCountIn();
  }

  requestSetLoopA(): void {
    this.masterCommands?.setLoopA();
  }

  requestSetLoopB(endBar?: number): void {
    this.masterCommands?.setLoopB(endBar);
  }

  requestToggleLoop(): void {
    this.masterCommands?.toggleLoop();
  }

  requestClearLoop(): void {
    this.masterCommands?.clearLoop();
  }

  requestMasterVolume(nextVolume: number): void {
    this.masterCommands?.setMasterVolume(nextVolume);
  }

  requestToggleMasterMute(): void {
    this.masterCommands?.toggleMasterMute();
  }

  requestTrackVolume(trackIdx: number, nextVolume: number): void {
    this.masterCommands?.setTrackVolume(trackIdx, nextVolume);
  }

  requestToggleTrackMute(trackIdx: number): void {
    this.masterCommands?.toggleTrackMute(trackIdx);
  }

  requestToggleTrackSolo(trackIdx: number): void {
    this.masterCommands?.toggleTrackSolo(trackIdx);
  }

  requestResetTrackMix(): void {
    this.masterCommands?.resetTrackMix();
  }
}
