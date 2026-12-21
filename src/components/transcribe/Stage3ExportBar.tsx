import { useEffect, useId, useRef, useState } from 'react';
import { Check, ChevronDown, Loader2 } from 'lucide-react';
import { useRegisterDismissibleDropdown } from '../../context/OverlayContext';
import { useIsDesktop } from '../../hooks/useMediaQuery';
import {
  buildDraftExportBaseName,
  copyPlainTextToClipboard,
  exportNotationToGp7Binary,
  triggerBrowserDownload,
} from '../../transcribe/exportDraft';
import type { TranscribeInstrument } from '../../transcribe/tunings';
import {
  getInstrumentExportSuffix,
  getTrackDisplayLabel,
} from '../../transcribe/workbenchLogic';
import { Modal } from '../ui/Modal';

interface Stage3ExportBarProps {
  disabled: boolean;
  saveDisabled?: boolean;
  isSongHandoff: boolean;
  isMultiTrack?: boolean;
  activeTrackInstrument?: TranscribeInstrument;
  sourceFileName: string;
  scoreNotation: string;
  asciiTab: string;
  chordsText?: string;
  onPrint?: () => void;
  onOpenSaveModal: () => void;
  onExportCompleted?: (kind: 'gp' | 'copy' | 'txt' | 'chords' | 'print') => void;
}

/**
 * Static Bottom Export Bar:
 * - Sits statically below `LiveTabPreviewCard` (zero sticky bottom dock)
 * - Compact 2-button layout: neutral `Export ▾` (Desktop upward popover / Mobile bottom sheet)
 *   + viewport's single solid amber CTA (`Add to Whipleash` / `Add to song`)
 * - Strictly zero Dexie opens and zero soundfont fetches across all 3 export actions
 */
export function Stage3ExportBar({
  disabled,
  saveDisabled,
  isSongHandoff,
  isMultiTrack = false,
  activeTrackInstrument = 'guitar-6',
  sourceFileName,
  scoreNotation,
  asciiTab,
  chordsText = '',
  onPrint,
  onOpenSaveModal,
  onExportCompleted,
}: Stage3ExportBarProps) {
  const isDesktop = useIsDesktop();
  const reactId = useId();
  const menuId = `export-draft-menu-${reactId}`;

  const [menuOpen, setMenuOpen] = useState(false);
  const [exportingGp, setExportingGp] = useState(false);
  const [copiedKind, setCopiedKind] = useState<'tab' | 'chords' | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  const activeTrackLabel = getTrackDisplayLabel(activeTrackInstrument);
  const supportsTextExport =
    activeTrackInstrument !== 'vocals' &&
    activeTrackInstrument !== 'piano' &&
    asciiTab.trim().length > 0;
  const supportsChordsCopy =
    activeTrackInstrument !== 'drums' && chordsText.trim().length > 0;
  const copiedFeedback = copiedKind !== null;
  const instrumentSuffix =
    isMultiTrack ||
    activeTrackInstrument === 'piano' ||
    activeTrackInstrument === 'vocals' ||
    activeTrackInstrument === 'drums'
      ? getInstrumentExportSuffix(activeTrackInstrument)
      : undefined;
  const effectiveSaveDisabled = saveDisabled !== undefined ? saveDisabled : disabled;

  // Register Desktop popover on OverlayContext Layer 1 (Mobile uses <Modal mobileSheet>)
  useRegisterDismissibleDropdown(menuId, isDesktop && menuOpen, () => setMenuOpen(false));

  useEffect(() => {
    if (!isDesktop || !menuOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    return () => document.removeEventListener('mousedown', onMouseDown);
  }, [isDesktop, menuOpen]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleDownloadGp = async () => {
    if (disabled || exportingGp) return;
    setMenuOpen(false);
    setExportError(null);
    setExportingGp(true);

    try {
      const { buffer } = await exportNotationToGp7Binary(scoreNotation);
      const baseName = buildDraftExportBaseName(
        sourceFileName,
        instrumentSuffix ? { instrumentSuffix } : undefined,
      );
      const file = new Blob([buffer], { type: 'application/x-guitar-pro' });
      triggerBrowserDownload(file, `${baseName}.gp`);
      onExportCompleted?.('gp');
    } catch {
      setExportError(
        supportsTextExport
          ? 'Could not generate the .gp file. Try downloading the .txt tab instead.'
          : 'Could not generate the .gp file. Please try again.',
      );
    } finally {
      setExportingGp(false);
    }
  };

  const showCopiedNotice = (kind: 'tab' | 'chords') => {
    setCopiedKind(kind);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null;
      setCopiedKind(null);
    }, 2200);
  };

  const handleCopyTextTab = async () => {
    if (disabled) return;
    setMenuOpen(false);
    setExportError(null);

    const ok = await copyPlainTextToClipboard(asciiTab);
    if (!ok) {
      setExportError('Could not copy to clipboard on this browser.');
      return;
    }

    showCopiedNotice('tab');
    onExportCompleted?.('copy');
  };

  const handleCopyChords = async () => {
    if (disabled || !supportsChordsCopy) return;
    setMenuOpen(false);
    setExportError(null);

    const ok = await copyPlainTextToClipboard(chordsText);
    if (!ok) {
      setExportError('Could not copy to clipboard on this browser.');
      return;
    }

    showCopiedNotice('chords');
    onExportCompleted?.('chords');
  };

  const handlePrintPdf = () => {
    if (disabled) return;
    setMenuOpen(false);
    setExportError(null);
    if (onPrint) {
      onPrint();
    } else if (typeof window !== 'undefined' && typeof window.print === 'function') {
      window.setTimeout(() => window.print(), 60);
    }
    onExportCompleted?.('print');
  };

  const handleDownloadTxt = () => {
    if (disabled) return;
    setMenuOpen(false);
    setExportError(null);

    const baseName = buildDraftExportBaseName(
      sourceFileName,
      instrumentSuffix ? { instrumentSuffix } : undefined,
    );
    const file = new Blob([asciiTab], { type: 'text/plain;charset=utf-8' });
    triggerBrowserDownload(file, `${baseName}.txt`);
    onExportCompleted?.('txt');
  };

  const primaryCtaLabel = isSongHandoff ? 'Add to song' : 'Add to Whipleash';

  const gpDescription =
    activeTrackInstrument === 'piano' ||
    activeTrackInstrument === 'vocals' ||
    activeTrackInstrument === 'drums'
      ? 'Guitar Pro interactive score file'
      : 'Guitar Pro interactive tab file';

  const exportMenuItems = [
    {
      id: 'download-gp',
      label: 'Download .gp',
      description: gpDescription,
      trailing: null,
      testId: 'export-download-gp-btn',
      onClick: () => void handleDownloadGp(),
    },
    ...(supportsTextExport
      ? [
          {
            id: 'copy-text',
            label: copiedKind === 'tab' ? 'Copied' : 'Copy text tab',
            description: 'Plain-text tab to clipboard',
            trailing:
              copiedKind === 'tab' ? (
                <Check className="h-4 w-4 text-success" aria-hidden="true" />
              ) : null,
            testId: 'export-copy-text-btn',
            onClick: () => void handleCopyTextTab(),
          },
          {
            id: 'download-txt',
            label: 'Download .txt',
            description: 'Plain-text tab document',
            trailing: null,
            testId: 'export-download-txt-btn',
            onClick: handleDownloadTxt,
          },
        ]
      : []),
    ...(supportsChordsCopy
      ? [
          {
            id: 'copy-chords',
            label: copiedKind === 'chords' ? 'Copied' : 'Copy chords',
            description: 'Bar-grouped chord progression',
            trailing:
              copiedKind === 'chords' ? (
                <Check className="h-4 w-4 text-success" aria-hidden="true" />
              ) : null,
            testId: 'export-copy-chords-btn',
            onClick: () => void handleCopyChords(),
          },
        ]
      : []),
    {
      id: 'print-pdf',
      label: 'Print / Save PDF',
      description: 'Clean white-paper sheet print',
      trailing: null,
      testId: 'export-print-pdf-btn',
      onClick: handlePrintPdf,
    },
  ];

  return (
    <>
    <section
      aria-label="Export and save draft tab"
      data-testid="stage3-export-bar"
      className="no-print rounded-xl border border-border-subtle bg-surface-1 px-3 py-2.5 sm:px-4"
    >
      <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
        {/* Quiet inline status readout (Desktop left / Mobile above buttons when active) */}
        {(copiedFeedback || exportError) && (
          <div
            role={exportError ? 'alert' : 'status'}
            data-testid={exportError ? 'export-error-notice' : 'export-copied-status'}
            className={`text-xs ${exportError ? 'text-danger' : 'text-ink-secondary'}`}
          >
            {exportError ?? 'Copied'}
          </div>
        )}

        {/* Compact 2-Button Action Row: Mobile even 2-col 44px | Desktop right-aligned 36px */}
        <div className="grid grid-cols-2 gap-2 md:ml-auto md:flex md:items-center md:gap-2">
          {/* Neutral Export ▾ Trigger + Desktop Popover */}
          <div ref={containerRef} className="relative flex w-full md:w-auto">
            <button
              type="button"
              data-testid="stage3-export-btn"
              disabled={disabled || exportingGp}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              aria-controls={menuOpen && isDesktop ? menuId : undefined}
              onClick={() => setMenuOpen((v) => !v)}
              className="inline-flex min-h-[44px] w-full select-none items-center justify-center gap-1.5 rounded-lg border border-border-strong bg-surface-2 px-3.5 text-xs font-medium text-ink-primary transition-colors hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-45 fine-md:min-h-[36px] md:w-auto"
            >
              {exportingGp ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" aria-hidden="true" />
              ) : null}
              <span>{copiedFeedback ? 'Copied' : 'Export'}</span>
              <ChevronDown
                className={`h-3.5 w-3.5 shrink-0 text-ink-secondary transition-transform ${
                  menuOpen ? 'rotate-180' : ''
                }`}
                aria-hidden="true"
              />
            </button>

            {/* Desktop Upward Dropdown Popover (never clips off viewport bottom) */}
            {isDesktop && menuOpen && (
              <div
                id={menuId}
                role="menu"
                aria-label="Export options"
                data-testid="stage3-export-menu"
                className="absolute bottom-full right-0 z-50 mb-1.5 w-56 overflow-hidden rounded-xl border border-border-subtle bg-surface-1 py-1.5 shadow-2xl"
              >
                {isMultiTrack && (
                  <div
                    data-testid="export-menu-track-header"
                    className="border-b border-border-subtle px-3 pb-1.5 pt-0.5 text-[11px] font-medium text-ink-secondary"
                  >
                    Exporting {activeTrackLabel}
                  </div>
                )}
                {exportMenuItems.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    role="menuitem"
                    data-testid={item.testId}
                    onClick={item.onClick}
                    className="flex min-h-[44px] w-full select-none items-center justify-between gap-2.5 px-3 py-1.5 text-left text-xs font-medium text-ink-primary transition-colors hover:bg-surface-2 focus-visible:bg-surface-2 focus-visible:outline-none fine-md:min-h-[36px]"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{item.label}</span>
                      <span className="block truncate text-[11px] font-normal text-ink-secondary">
                        {item.description}
                      </span>
                    </span>
                    {item.trailing && <span className="shrink-0">{item.trailing}</span>}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Viewport's Single Solid Amber Primary CTA */}
          <button
            type="button"
            data-testid="stage3-add-to-whipleash-btn"
            disabled={effectiveSaveDisabled}
            onClick={() => {
              setMenuOpen(false);
              onOpenSaveModal();
            }}
            className="inline-flex min-h-[44px] w-full select-none items-center justify-center rounded-lg bg-accent-bg px-4 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-surface-1 disabled:cursor-not-allowed disabled:opacity-45 fine-md:min-h-[36px] md:w-auto"
          >
            {primaryCtaLabel}
          </button>
        </div>
      </div>
    </section>

      {/* Mobile (< 768px) Bottom Sheet for Export Options */}
      {!isDesktop && menuOpen && (
        <Modal
          open
          onClose={() => setMenuOpen(false)}
          title={isMultiTrack ? `Export ${activeTrackLabel}` : 'Export'}
          size="sm"
          mobileSheet
          modalId="stage3-export-mobile-sheet"
          testId="stage3-export-mobile-sheet"
        >
          <div className="divide-y divide-border-subtle overflow-hidden rounded-lg border border-border-subtle bg-canvas">
            {exportMenuItems.map((item) => (
              <button
                key={item.id}
                type="button"
                data-testid={item.testId}
                onClick={item.onClick}
                className="flex min-h-[48px] w-full select-none items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-surface-2"
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-xs font-semibold text-ink-primary">{item.label}</span>
                  <span className="block text-[11px] text-ink-secondary">{item.description}</span>
                </span>
                {item.trailing && <span className="shrink-0">{item.trailing}</span>}
              </button>
            ))}
          </div>
        </Modal>
      )}
    </>
  );
}
