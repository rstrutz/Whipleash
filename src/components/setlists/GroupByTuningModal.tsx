import type { SetlistItem, Song } from '../../db/schema';
import {
  classifySongRecordStatus,
  type TuningReorderPlan,
} from '../../utils/setlistIntelligence';
import { Modal } from '../ui/Modal';

interface GroupByTuningModalProps {
  open: boolean;
  plan: TuningReorderPlan;
  songLookup: Map<string, Song>;
  applying: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

function resolvePreviewItemLabel(
  item: SetlistItem,
  songLookup: Map<string, Song>,
): { title: string; tuning: string | null; isDeleted: boolean } {
  if (item.type !== 'song') {
    return { title: item.label, tuning: null, isDeleted: false };
  }
  const song = songLookup.get(item.songId);
  const status = classifySongRecordStatus(song);
  if (status !== 'playable' || !song) {
    const label =
      (status === 'binned' && song?.title) || item.titleSnapshot || '[Deleted Song]';
    return { title: label, tuning: status === 'binned' ? 'In Bin' : 'Deleted', isDeleted: true };
  }
  return {
    title: song.title,
    tuning: song.metadata.tuning?.trim() || null,
    isDeleted: false,
  };
}

/**
 * Concise before/after preview modal for within-set auto-tuning grouping.
 * Conditionally mounted only when open (Layer 1 Esc stack via Modal).
 */
export function GroupByTuningModal({
  open,
  plan,
  songLookup,
  applying,
  onConfirm,
  onClose,
}: GroupByTuningModalProps) {
  if (!open) return null;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Group by tuning"
      description="Songs stay inside their current sets."
      size="md"
      mobileSheet
      modalId="group-by-tuning-modal"
      testId="group-by-tuning-modal"
      footer={
        <div className="flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={applying}
            className="min-h-[44px] rounded-md px-3 py-1.5 text-xs font-medium text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary disabled:opacity-50 md:min-h-[32px]"
          >
            Cancel
          </button>
          <button
            type="button"
            data-testid="group-by-tuning-apply-btn"
            onClick={onConfirm}
            disabled={applying || !plan.canOptimize}
            className="min-h-[44px] select-none rounded-md bg-accent-bg px-4 py-1.5 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover disabled:cursor-not-allowed disabled:opacity-50 md:min-h-[32px]"
          >
            {applying ? 'Applying…' : 'Apply order'}
          </button>
        </div>
      }
    >
      <div className="space-y-3">
        {/* Summary delta strip */}
        <div
          data-testid="group-by-tuning-summary"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border-subtle bg-canvas px-3 py-2 text-xs tabular-nums"
        >
          <span className="font-medium text-ink-secondary">
            Tuning changes:{' '}
            <strong className="font-mono font-semibold text-ink-primary">
              {plan.beforeSwitchCount} → {plan.afterSwitchCount}
            </strong>
          </span>
          <span className="font-semibold text-accent">
            Saves {plan.switchesSaved} {plan.switchesSaved === 1 ? 'switch' : 'switches'}
          </span>
        </div>

        {/* Per-set proposed order preview */}
        <div className="divide-y divide-border-subtle overflow-hidden rounded-lg border border-border-subtle bg-canvas">
          {plan.sections.map((section, secIdx) => {
            const beforePositionById = new Map<string, number>();
            section.beforeItems.forEach((item, idx) => {
              beforePositionById.set(item.id, idx + 1);
            });

            return (
              <div key={section.dividerItemId ?? `section-${secIdx}`}>
                <div className="flex items-center justify-between gap-2 bg-surface-2/70 px-3 py-1.5">
                  <span className="min-w-0 truncate text-[11px] font-semibold uppercase tracking-wider text-ink-primary">
                    {section.label}
                  </span>
                  <span
                    className={`shrink-0 font-mono text-[11px] font-medium tabular-nums ${
                      section.changed ? 'text-accent' : 'text-ink-muted'
                    }`}
                  >
                    {section.changed
                      ? `${section.beforeSwitches} → ${section.afterSwitches}`
                      : 'Unchanged'}
                  </span>
                </div>

                {section.changed && (
                  <ol className="divide-y divide-border-subtle/70">
                    {section.afterItems.map((item, idx) => {
                      const info = resolvePreviewItemLabel(item, songLookup);
                      const prevPos = beforePositionById.get(item.id);
                      const nextPos = idx + 1;
                      const moved = prevPos !== undefined && prevPos !== nextPos;

                      return (
                        <li
                          key={item.id}
                          className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                        >
                          <div className="flex min-w-0 flex-1 items-center gap-2">
                            <span className="w-5 shrink-0 text-right font-mono text-[11px] text-ink-muted tabular-nums">
                              {nextPos}
                            </span>
                            <span
                              className={`min-w-0 truncate ${
                                info.isDeleted
                                  ? 'italic text-ink-muted'
                                  : 'font-medium text-ink-primary'
                              }`}
                            >
                              {info.title}
                            </span>
                            {moved && (
                              <span className="shrink-0 font-mono text-[11px] text-ink-muted tabular-nums">
                                (#{prevPos})
                              </span>
                            )}
                          </div>
                          <span className="shrink-0 text-[11px] text-ink-secondary">
                            {info.tuning ?? 'No tuning'}
                          </span>
                        </li>
                      );
                    })}
                  </ol>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </Modal>
  );
}
