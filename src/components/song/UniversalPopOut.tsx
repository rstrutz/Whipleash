import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
} from 'react';
import {
  ChevronDown,
  Columns2,
  Rows2,
} from 'lucide-react';
import { isUnknownSongBlock, type Song, type SongBlock } from '../../db/schema';
import { useMusicPrefs } from '../../context/MusicPrefsContext';
import {
  useRegisterDualSplitPaneB,
  useRegisterPopOutFullscreen,
  useRegisterSideReader,
} from '../../context/OverlayContext';
import { useAutoScroll } from '../../hooks/useAutoScroll';
import { useIsLandscape } from '../../hooks/useMediaQuery';
import { DEFAULT_TAB_FONT_SIZE, useTabFontSize } from '../../hooks/useTabFontSize';
import type { BlockReaderState } from '../../types/readerState';
import { getTextScaleAutoScrollFactor } from '../../utils/autoScroll';
import { PDF_ZOOM_STEPS } from '../../utils/musicPreferences';
import {
  getPopOutPaneReaderKey,
  isSameBlockDualSplit,
  type PopOutMode,
  type PopOutState,
} from '../../utils/popOutState';
import { ScoreLockstepBridge } from '../../utils/scoreLockstep';
import type { ScoreTrackSummary, ScoreViewerRole } from '../blocks/ScoreViewerCore';
import { DropdownMenu, type DropdownMenuItem } from '../ui/DropdownMenu';
import { getElementDisplayTitle, getElementMeta } from '../../config/elementMeta';
import { AutoScrollControls } from './AutoScrollControls';
import { ElementRenderer } from './ElementRenderer';

export type { PopOutMode, PopOutState };

const AUTO_SCROLLABLE_BLOCK_TYPES = new Set([
  'lyrics',
  'chords',
  'tab',
  'notes',
  'pdf',
  'score',
  'file',
]);

interface UniversalPopOutProps {
  song: Song;
  /** Optional filtered block pool for Switch / Split pickers (defaults to `song.blocks`). */
  availableBlocks?: SongBlock[];
  activeItemId?: string | null;
  state: PopOutState;
  isDesktop: boolean;
  isWideDesktop: boolean;
  readOnly?: boolean;
  stageModeActive?: boolean;
  autoScrollMultiplier: number;
  onAutoScrollMultiplierChange: (next: number) => void;
  pedalYieldToken?: number;
  stageTopOffsetPx?: number;
  rootRef?: RefObject<HTMLDivElement | null>;
  splitRatio: number;
  onSplitRatioChange: (ratio: number) => void;
  sideWidthRatio: number;
  onSideWidthRatioChange: (ratio: number) => void;
  onEnterFullscreen: () => void;
  onExitFullscreen: () => void;
  onSelectPrimary: (blockId: string) => void;
  onSelectSecondary: (blockId: string) => void;
  onOpenDualSameScoreTrack?: (blockId: string, secondaryTrackIndex: number) => void;
  onClosePaneB: () => void;
  onSwap: () => void;
  onDockAll: () => void;
  onInteractBlock?: (blockId: string) => void;
  onInteractPane?: (pane: 'popout-primary' | 'popout-secondary') => void;
  onScoreTracksLoaded?: (blockId: string, tracks: ScoreTrackSummary[]) => void;
  getReaderState: (blockId: string) => BlockReaderState | undefined;
  updateReaderState: (blockId: string, patch: Partial<BlockReaderState>) => void;
}

interface PopOutPaneProps {
  song: Song;
  activeItemId?: string | null;
  block: SongBlock;
  paneRole: 'single' | 'paneA' | 'paneB';
  otherPaneBlockId: string | null;
  isDesktop: boolean;
  isWideDesktop: boolean;
  isFullscreen: boolean;
  isDual: boolean;
  isVerticalSplit: boolean;
  canSplit: boolean;
  readOnly: boolean;
  stageModeActive: boolean;
  autoScrollMultiplier: number;
  onAutoScrollMultiplierChange: (next: number) => void;
  pedalYieldToken: number;
  availableBlocks: SongBlock[];
  onSwitchBlock: (blockId: string) => void;
  onOpenDualWith: (blockId: string) => void;
  onOpenDualSameScoreTrack?: (blockId: string, secondaryTrackIndex: number) => void;
  onEnterFullscreen: () => void;
  onExitFullscreen: () => void;
  onSwap: () => void;
  onClosePaneB: () => void;
  onDockAll: () => void;
  onInteractBlock?: (blockId: string) => void;
  onInteractPane?: (pane: 'popout-primary' | 'popout-secondary') => void;
  onScoreTracksLoaded?: (tracks: ScoreTrackSummary[]) => void;
  audioRegistrationId?: string;
  isolatedPane?: boolean;
  scoreRole?: ScoreViewerRole;
  lockstepBridge?: ScoreLockstepBridge | null;
  initialReaderState?: BlockReaderState;
  onReaderStateChange: (patch: Partial<BlockReaderState>) => void;
  style?: React.CSSProperties;
}

function PopOutPane({
  song,
  activeItemId,
  block,
  paneRole,
  otherPaneBlockId,
  isDesktop,
  isWideDesktop,
  isFullscreen,
  isDual,
  isVerticalSplit,
  canSplit,
  readOnly,
  stageModeActive,
  autoScrollMultiplier,
  onAutoScrollMultiplierChange,
  pedalYieldToken,
  availableBlocks,
  onSwitchBlock,
  onOpenDualWith,
  onOpenDualSameScoreTrack,
  onEnterFullscreen,
  onExitFullscreen,
  onSwap,
  onClosePaneB,
  onDockAll,
  onInteractBlock,
  onInteractPane,
  onScoreTracksLoaded,
  audioRegistrationId,
  isolatedPane = false,
  scoreRole = 'standalone',
  lockstepBridge = null,
  initialReaderState,
  onReaderStateChange,
  style,
}: PopOutPaneProps) {
  const { textScale, scoreScale } = useMusicPrefs();
  const { fontSize: tabFontSize } = useTabFontSize(song.id);
  const [headerSlotEl, setHeaderSlotEl] = useState<HTMLDivElement | null>(null);
  const paneRootRef = useRef<HTMLDivElement>(null);
  const bodyScrollRef = useRef<HTMLDivElement>(null);
  const onReaderStateChangeRef = useRef(onReaderStateChange);
  onReaderStateChangeRef.current = onReaderStateChange;
  const restoredBodyScrollRef = useRef(false);

  const [livePdfZoomIndex, setLivePdfZoomIndex] = useState<number>(
    initialReaderState?.pdfZoomIndex ?? 1,
  );
  const [liveScoreScale, setLiveScoreScale] = useState<number>(
    initialReaderState?.scoreScale ?? scoreScale,
  );
  const [scoreTracks, setScoreTracks] = useState<ScoreTrackSummary[]>([]);
  const [liveScoreTrackIndex, setLiveScoreTrackIndex] = useState<number>(
    initialReaderState?.scoreTrackIndex ??
      (block.type === 'score' && !isUnknownSongBlock(block) ? block.defaultTrackIndex ?? 0 : 0),
  );

  useEffect(() => {
    setScoreTracks([]);
  }, [block.id]);

  const meta = getElementMeta(block);
  const Icon = meta.Icon;
  const title = getElementDisplayTitle(block);
  const isFullBleedCanvas = block.type === 'pdf' || block.type === 'score';
  const supportsAutoScroll =
    !isUnknownSongBlock(block) && AUTO_SCROLLABLE_BLOCK_TYPES.has(block.type);

  // Restore saved pane scrollTop for non-full-bleed charts on re-pop-out
  useEffect(() => {
    if (isFullBleedCanvas || restoredBodyScrollRef.current) return;
    const saved = initialReaderState?.scrollTop;
    const el = bodyScrollRef.current;
    if (el && typeof saved === 'number' && saved > 0) {
      el.scrollTop = saved;
    }
    restoredBodyScrollRef.current = true;
  }, [isFullBleedCanvas, initialReaderState?.scrollTop]);

  const handlePaneReaderStateChange = useCallback((patch: Partial<BlockReaderState>) => {
    if (typeof patch.pdfZoomIndex === 'number') {
      setLivePdfZoomIndex(patch.pdfZoomIndex);
    }
    if (typeof patch.scoreScale === 'number') {
      setLiveScoreScale(patch.scoreScale);
    }
    if (typeof patch.scoreTrackIndex === 'number') {
      setLiveScoreTrackIndex(patch.scoreTrackIndex);
    }
    onReaderStateChangeRef.current(patch);
  }, []);

  const contentScale =
    block.type === 'pdf'
      ? (PDF_ZOOM_STEPS[livePdfZoomIndex] ?? 1.0)
      : block.type === 'score'
        ? liveScoreScale
        : block.type === 'tab'
          ? tabFontSize / DEFAULT_TAB_FONT_SIZE
          : block.type === 'lyrics' || block.type === 'chords'
            ? getTextScaleAutoScrollFactor(textScale)
            : 1.0;

  const getPaneScrollElement = useCallback((): HTMLElement | null => {
    if (!isFullBleedCanvas) {
      return bodyScrollRef.current;
    }
    return (
      paneRootRef.current?.querySelector<HTMLElement>('[data-stage-scroll-surface="true"]') ?? null
    );
  }, [isFullBleedCanvas]);

  const getPaneObserveRoot = useCallback(() => paneRootRef.current, []);

  const autoScroll = useAutoScroll({
    enabled: supportsAutoScroll,
    duration: song.metadata.duration,
    getScrollElement: getPaneScrollElement,
    getObserveRoot: getPaneObserveRoot,
    multiplier: autoScrollMultiplier,
    onMultiplierChange: onAutoScrollMultiplierChange,
    contentScale,
    stageModeActive,
    resetKey: `${song.id}:${activeItemId ?? ''}:${block.id}`,
  });

  // Yield auto-scroll when a Stage Mode Bluetooth foot pedal fires
  const { yieldToManualInput } = autoScroll;
  const lastPedalYieldRef = useRef(pedalYieldToken);
  useEffect(() => {
    if (pedalYieldToken !== lastPedalYieldRef.current) {
      lastPedalYieldRef.current = pedalYieldToken;
      yieldToManualInput();
    }
  }, [pedalYieldToken, yieldToManualInput]);

  const splitCandidateItems: DropdownMenuItem[] = availableBlocks
    .filter((b) => b.id !== block.id)
    .map((b) => {
      const m = getElementMeta(b);
      const CandidateIcon = m.Icon;
      return {
        id: `split-${b.id}`,
        label: getElementDisplayTitle(b),
        description: m.label,
        icon: <CandidateIcon className="h-3.5 w-3.5 text-ink-secondary" />,
        onSelect: () => onOpenDualWith(b.id),
        testId: `split-pick-${b.id}`,
      };
    });

  const canSplitSameScoreTrack =
    isWideDesktop &&
    !isDual &&
    block.type === 'score' &&
    !isUnknownSongBlock(block) &&
    scoreTracks.length >= 2 &&
    Boolean(onOpenDualSameScoreTrack);

  const sameScoreTrackItems: DropdownMenuItem[] = canSplitSameScoreTrack
    ? scoreTracks
        .filter((t) => t.index !== liveScoreTrackIndex)
        .map((t, idx) => ({
          id: `split-same-score-${block.id}-${t.index}`,
          ...(idx === 0 ? { sectionLabel: 'Another track from this tab' } : {}),
          label: t.name,
          onSelect: () => onOpenDualSameScoreTrack!(block.id, t.index),
          testId: `split-pick-track-${t.index}`,
        }))
    : [];

  const splitDropdownItems: DropdownMenuItem[] =
    sameScoreTrackItems.length > 0
      ? [
          ...sameScoreTrackItems,
          ...splitCandidateItems.map((item, idx) =>
            idx === 0
              ? { ...item, separatorBefore: true, sectionLabel: 'Other elements' }
              : item,
          ),
        ]
      : splitCandidateItems;

  const switchCandidateItems: DropdownMenuItem[] = availableBlocks
    .filter((b) => b.id !== block.id && b.id !== otherPaneBlockId)
    .map((b) => {
      const m = getElementMeta(b);
      const CandidateIcon = m.Icon;
      return {
        id: `switch-${b.id}`,
        label: getElementDisplayTitle(b),
        description: m.label,
        icon: <CandidateIcon className="h-3.5 w-3.5 text-ink-secondary" />,
        onSelect: () => onSwitchBlock(b.id),
      };
    });

  const paneSurfaceKey = paneRole === 'paneB' ? 'popout-secondary' : 'popout-primary';

  return (
    <div
      ref={paneRootRef}
      data-testid={`popout-pane-${paneRole}`}
      data-popout-block-id={block.id}
      style={style}
      onPointerDownCapture={() => {
        onInteractBlock?.(block.id);
        onInteractPane?.(paneSurfaceKey);
      }}
      onFocusCapture={() => {
        onInteractBlock?.(block.id);
        onInteractPane?.(paneSurfaceKey);
      }}
      className="print-flow-root flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-canvas"
    >
      {/* Single Merged Pane Header (locked h-10 desktop bar so Dual Split seams align pixel-for-pixel) */}
      <div className="flex h-12 shrink-0 flex-nowrap items-center justify-between gap-1.5 border-b border-border-subtle bg-surface-1 px-2.5 fine-md:h-10 print:h-auto print:border-b print:border-black print:bg-white print:px-0">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          {isDual && (
            <span className="shrink-0 rounded-md bg-surface-2 px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-ink-secondary ring-1 ring-border-subtle">
              {paneRole === 'paneA' ? 'A' : 'B'}
            </span>
          )}

          {switchCandidateItems.length > 0 ? (
            <DropdownMenu
              align="left"
              menuLabel="Switch element in pane"
              containerClassName="relative inline-flex min-w-0 max-w-full"
              items={switchCandidateItems}
              trigger={({ toggle, ariaProps }) => (
                <button
                  type="button"
                  onClick={toggle}
                  {...ariaProps}
                  className="inline-flex min-h-[44px] min-w-0 max-w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs font-semibold text-ink-primary transition-colors hover:bg-surface-2 fine-md:min-h-[28px] fine-md:max-w-[200px] fine-md:px-1.5"
                >
                  <Icon className="h-3.5 w-3.5 shrink-0 text-ink-secondary" />
                  <span className="min-w-0 truncate">{title}</span>
                  <ChevronDown className="h-3 w-3 shrink-0 text-ink-muted" />
                </button>
              )}
            />
          ) : (
            <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 px-1 text-xs font-semibold text-ink-primary fine-md:max-w-[200px]">
              <Icon className="h-3.5 w-3.5 shrink-0 text-ink-secondary" />
              <span className="min-w-0 truncate">{title}</span>
            </span>
          )}
        </div>

        <div className="no-print flex shrink-0 flex-nowrap items-center gap-1">
          {/* Portaled Element Controls (PDF zoom/page/Night Paper, Edit/Read, Tab A-/A+, etc.) */}
          <div
            ref={setHeaderSlotEl}
            className="flex shrink-0 flex-nowrap items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          />

          {/* Unified Split 50/50 Picker (Single Pane Only) */}
          {!isDual && (canSplit || canSplitSameScoreTrack) && splitDropdownItems.length > 0 && (
            <DropdownMenu
              align="right"
              menuLabel="Split 50/50"
              menuTestId="popout-split-menu"
              items={splitDropdownItems}
              trigger={({ toggle, ariaProps }) => (
                <button
                  type="button"
                  data-testid="popout-split-btn"
                  onClick={toggle}
                  title="Split 50/50"
                  {...ariaProps}
                  className="inline-flex min-h-[44px] min-w-[44px] select-none items-center justify-center gap-1 rounded-md border border-border-subtle bg-surface-2 px-2.5 py-1 text-[11px] font-medium text-ink-primary transition-colors hover:bg-surface-hover fine-md:min-h-[28px] fine-md:min-w-0 fine-md:px-2"
                >
                  {!isDesktop && isVerticalSplit ? (
                    <Rows2 className="h-3.5 w-3.5 text-ink-secondary sm:hidden" />
                  ) : (
                    <Columns2 className="h-3.5 w-3.5 text-ink-secondary sm:hidden" />
                  )}
                  <span className="hidden sm:inline">Split 50/50</span>
                </button>
              )}
            />
          )}

          {/* Dual Split CSS Swap Button (on Pane A header) */}
          {isDual && paneRole === 'paneA' && (
            <button
              type="button"
              data-testid="popout-swap-btn"
              onClick={onSwap}
              title={isVerticalSplit ? 'Swap top & bottom panes' : 'Swap left & right panes'}
              aria-label={isVerticalSplit ? 'Swap top and bottom panes' : 'Swap left and right panes'}
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-md border border-border-subtle bg-surface-2 px-2.5 py-1 text-[11px] font-medium text-ink-primary transition-colors hover:bg-surface-hover fine-md:min-h-[28px] fine-md:min-w-0 fine-md:px-2"
            >
              <span>Swap</span>
            </button>
          )}

          {/* Desktop Fullscreen Toggle (Single Pane or Pane A) */}
          {isDesktop && paneRole !== 'paneB' && (
            <button
              type="button"
              data-testid="popout-fullscreen-btn"
              onClick={isFullscreen ? onExitFullscreen : onEnterFullscreen}
              title={isFullscreen ? 'Exit Fullscreen (Esc)' : 'Full Screen'}
              aria-label={isFullscreen ? 'Exit full screen' : 'Enter full screen'}
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-md border border-border-subtle bg-surface-2 px-2.5 py-1 text-[11px] font-medium text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink-primary fine-md:min-h-[28px] fine-md:min-w-0 fine-md:px-2"
            >
              <span>{isFullscreen ? 'Exit Full' : 'Full'}</span>
            </button>
          )}

          {/* Pane B Close Button (returns to single pane) */}
          {paneRole === 'paneB' ? (
            <button
              type="button"
              data-testid="popout-close-pane-b-btn"
              onClick={onClosePaneB}
              title="Close Split Pane B (Esc)"
              aria-label="Close second split pane"
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-md border border-border-subtle bg-surface-2 px-2.5 py-1 text-[11px] font-medium text-ink-secondary transition-colors hover:bg-surface-hover hover:text-ink-primary fine-md:min-h-[28px] fine-md:min-w-0 fine-md:px-2"
            >
              <span>Close</span>
            </button>
          ) : (
            <button
              type="button"
              data-testid="popout-dock-btn"
              onClick={onDockAll}
              title={isDesktop ? 'Dock back inline' : 'Close full screen'}
              aria-label={isDesktop ? 'Dock back inline' : 'Close full screen'}
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-md border border-border-subtle bg-surface-2 px-2.5 py-1 text-[11px] font-medium text-ink-primary transition-colors hover:bg-surface-hover fine-md:min-h-[28px] fine-md:min-w-0 fine-md:px-2"
            >
              <span>{isDesktop ? 'Dock' : 'Done'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Pane Body */}
      <div
        ref={isFullBleedCanvas ? undefined : bodyScrollRef}
        data-stage-scroll-surface={isFullBleedCanvas ? undefined : 'true'}
        onScroll={
          isFullBleedCanvas
            ? undefined
            : (e) => {
                onReaderStateChangeRef.current({ scrollTop: e.currentTarget.scrollTop });
              }
        }
        className={
          isFullBleedCanvas
            ? 'print-flow-root flex min-h-0 flex-1 flex-col overflow-hidden'
            : 'print-flow-root min-h-0 flex-1 overflow-y-auto p-3 sm:p-4 print:p-0 print:pt-2'
        }
      >
        <ElementRenderer
          song={song}
          block={block}
          mode="popout"
          readOnly={readOnly}
          headerSlotEl={headerSlotEl}
          audioRegistrationId={audioRegistrationId}
          isolatedPane={isolatedPane}
          scoreRole={scoreRole}
          lockstepBridge={lockstepBridge}
          onScoreTracksLoaded={
            block.type === 'score'
              ? (loadedTracks) => {
                  setScoreTracks(loadedTracks);
                  onScoreTracksLoaded?.(loadedTracks);
                }
              : undefined
          }
          initialReaderState={initialReaderState}
          onReaderStateChange={handlePaneReaderStateChange}
        />
      </div>

      {supportsAutoScroll && (
        <AutoScrollControls
          controller={autoScroll}
          variant="rail"
          testIdPrefix={`popout-${paneRole}-autoscroll`}
        />
      )}
    </div>
  );
}

/**
 * Single-Instance Universal Pop-Out supporting ALL 9 song element types:
 * - Desktop Side Reader (resizable left drag edge)
 * - Desktop & Mobile Fullscreen
 * - Orientation-Aware 50/50 Dual Split (Desktop & Mobile Landscape Horizontal;
 *   Mobile Portrait Vertical Top/Bottom)
 * - Pure CSS `order` Swap (ZERO React unmount/remount or media reset)
 * - Exact 1-layer-per-press Esc unwind registered with OverlayContext
 */
export function UniversalPopOut({
  song,
  availableBlocks,
  activeItemId = null,
  state,
  isDesktop,
  isWideDesktop,
  readOnly = false,
  stageModeActive = false,
  autoScrollMultiplier,
  onAutoScrollMultiplierChange,
  pedalYieldToken = 0,
  stageTopOffsetPx = 0,
  rootRef,
  splitRatio,
  onSplitRatioChange,
  sideWidthRatio,
  onSideWidthRatioChange,
  onEnterFullscreen,
  onExitFullscreen,
  onSelectPrimary,
  onSelectSecondary,
  onOpenDualSameScoreTrack,
  onClosePaneB,
  onSwap,
  onDockAll,
  onInteractBlock,
  onInteractPane,
  onScoreTracksLoaded,
  getReaderState,
  updateReaderState,
}: UniversalPopOutProps) {
  const isLandscape = useIsLandscape();
  const dualContainerRef = useRef<HTMLDivElement>(null);
  const lockstepBridgeRef = useRef<{ key: string; bridge: ScoreLockstepBridge } | null>(null);
  const [draggingDual, setDraggingDual] = useState(false);
  const [draggingSide, setDraggingSide] = useState(false);
  const sideDragStartRef = useRef<{ startX: number; startRatio: number } | null>(null);

  const primaryBlock = state.primaryId
    ? song.blocks.find((b) => b.id === state.primaryId) ?? null
    : null;
  const secondaryBlock =
    state.mode === 'dual' && state.secondaryId
      ? song.blocks.find((b) => b.id === state.secondaryId) ?? null
      : null;

  const isOpen = state.mode !== 'closed' && primaryBlock !== null;
  const isDual = state.mode === 'dual' && primaryBlock !== null && secondaryBlock !== null;
  const isSameBlockSplit = isSameBlockDualSplit(state);

  // Exact 7-Layer Esc Unwind registrations:
  // Desktop: Fullscreen (L3) -> Close Pane B (L4) -> Dock Side Reader (L5)
  // Mobile: Close Pane B when Dual (L4) -> Exit Fullscreen when single (L3)
  const layer3Active = isOpen && (isDesktop ? state.isFullscreen : !isDual);
  const layer4Active = isOpen && isDual;
  const layer5Active = isOpen && isDesktop;

  useRegisterPopOutFullscreen(layer3Active, isDesktop ? onExitFullscreen : onDockAll);
  useRegisterDualSplitPaneB(layer4Active, onClosePaneB);
  useRegisterSideReader(layer5Active, onDockAll);

  const resolvedAvailableBlocks = availableBlocks ?? song.blocks;

  // Mobile Portrait (< 768px & portrait) splits Vertically Top/Bottom for full 375px readability;
  // Side-by-side horizontal Dual Split is strictly gated to >= 1024px (isWideDesktop).
  const isVerticalSplit = !isDesktop && !isLandscape;
  const canSplit = resolvedAvailableBlocks.length >= 2 && (isWideDesktop || isVerticalSplit);

  // Dual Split Divider Dragging
  const updateDualFromPointer = useCallback(
    (clientX: number, clientY: number) => {
      const container = dualContainerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      if (isVerticalSplit) {
        if (rect.height <= 0) return;
        const ratio = (clientY - rect.top) / rect.height;
        onSplitRatioChange(ratio);
      } else {
        if (rect.width <= 0) return;
        const ratio = (clientX - rect.left) / rect.width;
        onSplitRatioChange(ratio);
      }
    },
    [isVerticalSplit, onSplitRatioChange],
  );

  const handleDualDividerPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDraggingDual(true);
    document.body.style.cursor = isVerticalSplit ? 'row-resize' : 'col-resize';
    document.body.style.userSelect = 'none';
  };

  const handleDualDividerPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!draggingDual) return;
    updateDualFromPointer(e.clientX, e.clientY);
  };

  const endDualDrag = () => {
    if (!draggingDual) return;
    setDraggingDual(false);
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
  };

  const handleDualDividerKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (isVerticalSplit) {
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        onSplitRatioChange(splitRatio - 0.05);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        onSplitRatioChange(splitRatio + 0.05);
      }
    } else {
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        onSplitRatioChange(splitRatio - 0.05);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        onSplitRatioChange(splitRatio + 0.05);
      }
    }
  };

  // Desktop Side Reader Left-Edge Drag Resizing
  const handleSideDividerPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    sideDragStartRef.current = { startX: e.clientX, startRatio: sideWidthRatio };
    setDraggingSide(true);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
  };

  const handleSideDividerPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!sideDragStartRef.current) return;
    const viewportW = Math.max(window.innerWidth, 640);
    // Dragging left increases Side Reader width; dragging right narrows it
    const deltaRatio = (sideDragStartRef.current.startX - e.clientX) / viewportW;
    const next = Math.min(0.7, Math.max(0.3, sideDragStartRef.current.startRatio + deltaRatio));
    onSideWidthRatioChange(Math.round(next * 1000) / 1000);
  };

  const endSideDrag = () => {
    if (!sideDragStartRef.current) return;
    sideDragStartRef.current = null;
    setDraggingSide(false);
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
  };

  if (!isOpen || !primaryBlock) {
    return null;
  }

  const paneAReaderKey = primaryBlock
    ? getPopOutPaneReaderKey(primaryBlock.id, isDual ? 'paneA' : 'single', isSameBlockSplit)
    : '';
  const paneBReaderKey = secondaryBlock
    ? getPopOutPaneReaderKey(secondaryBlock.id, 'paneB', isSameBlockSplit)
    : '';

  const lockstepKey = `${song.id}:${primaryBlock.id}`;
  if (lockstepBridgeRef.current?.key !== lockstepKey) {
    lockstepBridgeRef.current = {
      key: lockstepKey,
      bridge: new ScoreLockstepBridge(),
    };
  }
  const activeLockstepBridge =
    primaryBlock.type === 'score' ? lockstepBridgeRef.current.bridge : null;
  const paneAScoreRole: ScoreViewerRole =
    primaryBlock.type === 'score' ? 'lockstep-master' : 'standalone';
  const paneBScoreRole: ScoreViewerRole =
    isSameBlockSplit && secondaryBlock?.type === 'score'
      ? 'lockstep-follower'
      : 'standalone';

  // Render content inside a STABLE container so Single <-> Dual <-> Swap transitions
  // NEVER unmount/remount Pane A (preserves PDF canvases, audio, and scroll position)
  const content = (
    <div
      ref={dualContainerRef}
      data-testid={isDual ? 'popout-dual-container' : 'popout-single-container'}
      data-orientation={isVerticalSplit ? 'vertical' : 'horizontal'}
      data-swapped={String(isDual && state.swapped)}
      data-same-block-split={String(isSameBlockSplit)}
      className={`print-flow-root flex min-h-0 min-w-0 flex-1 overflow-hidden ${
        isDual && isVerticalSplit ? 'flex-col' : 'flex-row'
      }`}
    >
      {/* Pane A — fixed JSX position & key={primaryBlock.id}; zero remount across Single <-> Dual <-> Swap! */}
      <PopOutPane
        key={primaryBlock.id}
        song={song}
        activeItemId={activeItemId}
        block={primaryBlock}
        paneRole={isDual ? 'paneA' : 'single'}
        otherPaneBlockId={isDual && secondaryBlock ? secondaryBlock.id : null}
        isDesktop={isDesktop}
        isWideDesktop={isWideDesktop}
        isFullscreen={state.isFullscreen}
        isDual={isDual}
        isVerticalSplit={isVerticalSplit}
        canSplit={canSplit}
        readOnly={readOnly}
        stageModeActive={stageModeActive}
        autoScrollMultiplier={autoScrollMultiplier}
        onAutoScrollMultiplierChange={onAutoScrollMultiplierChange}
        pedalYieldToken={pedalYieldToken}
        availableBlocks={resolvedAvailableBlocks}
        onSwitchBlock={onSelectPrimary}
        onOpenDualWith={onSelectSecondary}
        onOpenDualSameScoreTrack={onOpenDualSameScoreTrack}
        onEnterFullscreen={onEnterFullscreen}
        onExitFullscreen={onExitFullscreen}
        onSwap={onSwap}
        onClosePaneB={onClosePaneB}
        onDockAll={onDockAll}
        onInteractBlock={onInteractBlock}
        onInteractPane={onInteractPane}
        onScoreTracksLoaded={
          primaryBlock.type === 'score' && onScoreTracksLoaded
            ? (tracks) => onScoreTracksLoaded(primaryBlock.id, tracks)
            : undefined
        }
        audioRegistrationId={primaryBlock.id}
        isolatedPane={false}
        scoreRole={paneAScoreRole}
        lockstepBridge={activeLockstepBridge}
        initialReaderState={getReaderState(paneAReaderKey)}
        onReaderStateChange={(patch) => updateReaderState(paneAReaderKey, patch)}
        style={
          isDual
            ? {
                order: state.swapped ? 3 : 1,
                flex: `${state.swapped ? 1 - splitRatio : splitRatio} 1 0%`,
              }
            : undefined
        }
      />

      {isDual && secondaryBlock && (
        <>
          {/* Draggable Orientation-Aware Split Divider (order: 2) */}
          <div
            role="separator"
            tabIndex={0}
            aria-label={isVerticalSplit ? 'Resize top and bottom panes' : 'Resize left and right panes'}
            aria-orientation={isVerticalSplit ? 'horizontal' : 'vertical'}
            aria-valuemin={25}
            aria-valuemax={75}
            aria-valuenow={Math.round(splitRatio * 100)}
            data-testid="popout-dual-divider"
            style={{ order: 2 }}
            onPointerDown={handleDualDividerPointerDown}
            onPointerMove={handleDualDividerPointerMove}
            onPointerUp={endDualDrag}
            onPointerCancel={endDualDrag}
            onKeyDown={handleDualDividerKeyDown}
            className={`no-print group flex shrink-0 items-center justify-center touch-none focus:outline-none ${
              isVerticalSplit
                ? 'h-3 w-full cursor-row-resize border-y border-border-subtle bg-surface-1'
                : 'h-full w-2.5 cursor-col-resize border-x border-border-subtle bg-surface-1'
            } ${draggingDual ? 'bg-accent-soft' : ''}`}
          >
            <span
              className={`rounded-full transition-colors ${
                isVerticalSplit ? 'h-1 w-10' : 'h-10 w-1'
              } ${
                draggingDual
                  ? 'bg-accent'
                  : 'bg-border-strong group-hover:bg-accent group-focus-visible:bg-accent'
              }`}
            />
          </div>

          {/* Pane B — fixed JSX position & distinct paneB key; pure CSS order swap! */}
          <PopOutPane
            key={`paneB-${secondaryBlock.id}`}
            song={song}
            activeItemId={activeItemId}
            block={secondaryBlock}
            paneRole="paneB"
            otherPaneBlockId={primaryBlock.id}
            isDesktop={isDesktop}
            isWideDesktop={isWideDesktop}
            isFullscreen={state.isFullscreen}
            isDual
            isVerticalSplit={isVerticalSplit}
            canSplit={canSplit}
            readOnly={readOnly}
            stageModeActive={stageModeActive}
            autoScrollMultiplier={autoScrollMultiplier}
            onAutoScrollMultiplierChange={onAutoScrollMultiplierChange}
            pedalYieldToken={pedalYieldToken}
            availableBlocks={resolvedAvailableBlocks}
            onSwitchBlock={onSelectSecondary}
            onOpenDualWith={onSelectSecondary}
            onEnterFullscreen={onEnterFullscreen}
            onExitFullscreen={onExitFullscreen}
            onSwap={onSwap}
            onClosePaneB={onClosePaneB}
            onDockAll={onDockAll}
            onInteractBlock={onInteractBlock}
            onInteractPane={onInteractPane}
            audioRegistrationId={isSameBlockSplit ? undefined : secondaryBlock.id}
            isolatedPane={isSameBlockSplit}
            scoreRole={paneBScoreRole}
            lockstepBridge={isSameBlockSplit ? activeLockstepBridge : null}
            initialReaderState={getReaderState(paneBReaderKey)}
            onReaderStateChange={(patch) => updateReaderState(paneBReaderKey, patch)}
            style={{
              order: state.swapped ? 1 : 3,
              flex: `${state.swapped ? splitRatio : 1 - splitRatio} 1 0%`,
            }}
          />
        </>
      )}
    </div>
  );

  const isFullscreenOverlay = state.isFullscreen || !isDesktop;
  const isSideDesktop = !isFullscreenOverlay && !isDual;

  // Render one stable <div> root across Side Reader, Desktop Dual, and Fullscreen
  // so PDF canvases and alphaTab scores never unmount/remount on mode transitions.
  // Keep {content} as child 0 and place the absolute-positioned left drag handle
  // as child 1 so React preserves subtree identity unconditionally.
  return (
    <div
      ref={rootRef}
      role={isFullscreenOverlay ? 'dialog' : isDual ? 'region' : 'complementary'}
      aria-modal={isFullscreenOverlay ? true : undefined}
      aria-label={
        isFullscreenOverlay
          ? `Universal Pop-Out: ${getElementDisplayTitle(primaryBlock)}`
          : isDual
            ? 'Dual Split Element Reader'
            : 'Universal Side Reader'
      }
      data-testid={
        isFullscreenOverlay
          ? 'universal-popout-fullscreen'
          : isDual
            ? 'universal-popout-dual-desktop'
            : 'universal-popout-side-desktop'
      }
      className={
        isFullscreenOverlay
          ? 'print-flow-root fixed inset-0 z-40 flex w-full flex-col overflow-hidden bg-canvas text-ink-primary'
          : isDual
            ? 'print-flow-root flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-canvas'
            : 'print-flow-root relative flex h-full min-h-0 min-w-[300px] shrink-0 flex-col border-l border-border-subtle bg-canvas print:border-0'
      }
      style={
        isFullscreenOverlay
          ? stageTopOffsetPx > 0
            ? {
                top: `calc(${stageTopOffsetPx}px + env(safe-area-inset-top))`,
                paddingBottom: 'env(safe-area-inset-bottom)',
                paddingLeft: 'env(safe-area-inset-left)',
                paddingRight: 'env(safe-area-inset-right)',
              }
            : {
                paddingTop: 'env(safe-area-inset-top)',
                paddingBottom: 'env(safe-area-inset-bottom)',
                paddingLeft: 'env(safe-area-inset-left)',
                paddingRight: 'env(safe-area-inset-right)',
              }
          : isSideDesktop
            ? { width: `${Math.round(sideWidthRatio * 100)}%` }
            : undefined
      }
    >
      {content}

      {isSideDesktop && (
        <div
          role="separator"
          tabIndex={0}
          aria-label="Resize Side Reader panel"
          aria-orientation="vertical"
          aria-valuemin={30}
          aria-valuemax={70}
          aria-valuenow={Math.round(sideWidthRatio * 100)}
          onPointerDown={handleSideDividerPointerDown}
          onPointerMove={handleSideDividerPointerMove}
          onPointerUp={endSideDrag}
          onPointerCancel={endSideDrag}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft') {
              e.preventDefault();
              onSideWidthRatioChange(Math.min(0.7, sideWidthRatio + 0.04));
            } else if (e.key === 'ArrowRight') {
              e.preventDefault();
              onSideWidthRatioChange(Math.max(0.3, sideWidthRatio - 0.04));
            }
          }}
          className={`no-print group absolute inset-y-0 -left-1.5 z-20 w-3 cursor-col-resize touch-none focus:outline-none ${
            draggingSide ? 'bg-accent-soft' : ''
          }`}
        >
          <div
            className={`touch-resize-handle mx-auto h-full w-0.5 transition-colors ${
              draggingSide
                ? 'bg-accent'
                : 'bg-transparent group-hover:bg-accent group-focus-visible:bg-accent'
            }`}
          />
        </div>
      )}
    </div>
  );
}
