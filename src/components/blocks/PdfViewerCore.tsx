import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Document, Page } from 'react-pdf';
import { FileWarning, Moon, WifiOff, ZoomIn, ZoomOut } from 'lucide-react';
import '../../utils/pdfWorker';
import { useTheme } from '../../context/ThemeContext';
import { useIsDesktop } from '../../hooks/useMediaQuery';
import { useMediaObjectUrl } from '../../hooks/useMediaObjectUrl';
import type { BlockReaderState } from '../../types/readerState';
import { readPdfNightPaper, writePdfNightPaper } from '../../utils/libraryState';
import { PDF_ZOOM_STEPS } from '../../utils/musicPreferences';
import { isDemoMediaId } from '../../db/demoPack';
import { DemoMediaOfflineCard } from './DemoMediaOfflineCard';
import { LargeMediaDownloadCard } from './LargeMediaDownloadCard';

interface PdfViewerCoreProps {
  mediaId: string;
  title: string;
  mode: 'inline' | 'popout';
  stageExpanded?: boolean;
  customHeightActive?: boolean;
  headerSlotEl?: HTMLElement | null;
  initialReaderState?: BlockReaderState;
  onReaderStateChange?: (patch: Partial<BlockReaderState>) => void;
}

const ZOOM_STEPS = PDF_ZOOM_STEPS;
const DEFAULT_ASPECT_RATIO = 1.414;
const RESIZE_DEBOUNCE_MS = 180;

interface PdfPageSlotProps {
  pageNumber: number;
  width: number;
  aspectRatio: number;
  devicePixelRatio: number;
  shouldRender: boolean;
  registerPageNode: (pageNumber: number, node: HTMLDivElement | null) => void;
  onRatioMeasured: (pageNumber: number, ratio: number) => void;
}

function PdfPageSlot({
  pageNumber,
  width,
  aspectRatio,
  devicePixelRatio,
  shouldRender,
  registerPageNode,
  onRatioMeasured,
}: PdfPageSlotProps) {
  const placeholderHeight = Math.max(120, Math.round(width * aspectRatio));

  return (
    <div
      ref={(el) => registerPageNode(pageNumber, el)}
      data-pdf-page={pageNumber}
      style={{
        width: `${width}px`,
        minHeight: `${placeholderHeight}px`,
      }}
      className="relative mx-auto flex shrink-0 items-center justify-center overflow-hidden rounded-md border border-border-subtle bg-white shadow-md"
    >
      {shouldRender ? (
        <Page
          pageNumber={pageNumber}
          width={width}
          devicePixelRatio={devicePixelRatio}
          suspense={false}
          renderTextLayer={false}
          renderAnnotationLayer={false}
          loading={
            <div
              style={{ width: `${width}px`, height: `${placeholderHeight}px` }}
              className="flex items-center justify-center bg-surface-1 text-xs text-ink-secondary"
            >
              Rendering page {pageNumber}…
            </div>
          }
          onLoadSuccess={(page) => {
            if (page.originalWidth > 0 && page.originalHeight > 0) {
              onRatioMeasured(pageNumber, page.originalHeight / page.originalWidth);
            }
          }}
        />
      ) : (
        <div
          style={{ width: `${width}px`, height: `${placeholderHeight}px` }}
          className="flex items-center justify-center bg-surface-1 text-xs text-ink-muted tabular-nums"
        >
          Page {pageNumber}
        </div>
      )}
    </div>
  );
}

/**
 * PDF viewer:
 * - 2 shared IntersectionObserver instances across all pages (mount + active page)
 * - iOS/mobile canvas zoom pressure guard capping DPR at high zoom
 * - Preserves page, zoom, and scrollTop across Inline <-> Pop-Out via SongPage ReaderState map
 * - Dark Studio opt-in "Night Paper" toggle (native crisp white in Outdoor Light)
 */
export function PdfViewerCore({
  mediaId,
  title,
  mode,
  stageExpanded = false,
  customHeightActive = false,
  headerSlotEl,
  initialReaderState,
  onReaderStateChange,
}: PdfViewerCoreProps) {
  const { theme } = useTheme();
  const isDesktop = useIsDesktop();
  const {
    url,
    mediaMeta,
    blobExists,
    loading: loadingBlob,
    error: blobError,
  } = useMediaObjectUrl(mediaId);

  const [parseError, setParseError] = useState<string | null>(null);
  const [offlineWorkerError, setOfflineWorkerError] = useState(false);

  const [numPages, setNumPages] = useState<number>(0);
  const [currentPage, setCurrentPage] = useState<number>(initialReaderState?.pdfPage ?? 1);
  const [zoomIndex, setZoomIndex] = useState<number>(() => {
    const idx = initialReaderState?.pdfZoomIndex;
    return typeof idx === 'number' && idx >= 0 && idx < ZOOM_STEPS.length ? idx : 1;
  });
  const [nightPaper, setNightPaper] = useState<boolean>(readPdfNightPaper);
  const [baseWidth, setBaseWidth] = useState<number>(480);
  const [defaultRatio, setDefaultRatio] = useState<number>(DEFAULT_ASPECT_RATIO);
  const [pageRatios, setPageRatios] = useState<Record<number, number>>({});
  const [scrollRoot, setScrollRoot] = useState<HTMLDivElement | null>(null);
  const [mountedPages, setMountedPages] = useState<Set<number>>(
    () => new Set([initialReaderState?.pdfPage ?? 1]),
  );

  const pageNodesRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const mountObserverRef = useRef<IntersectionObserver | null>(null);
  const pageObserverRef = useRef<IntersectionObserver | null>(null);
  const visibilityMapRef = useRef<Map<number, number>>(new Map());
  const resizeTimerRef = useRef<number | null>(null);
  const restoredScrollRef = useRef(false);
  const initialStateRef = useRef(initialReaderState);
  const onReaderStateChangeRef = useRef(onReaderStateChange);
  onReaderStateChangeRef.current = onReaderStateChange;

  const zoom = ZOOM_STEPS[zoomIndex];

  // Reset when mediaId changes
  useEffect(() => {
    setParseError(null);
    setOfflineWorkerError(false);
    setNumPages(0);
    setPageRatios({});
    visibilityMapRef.current.clear();
    restoredScrollRef.current = false;
  }, [mediaId]);

  // Persist zoom changes to SongPage ReaderState map
  useEffect(() => {
    onReaderStateChangeRef.current?.({ pdfZoomIndex: zoomIndex });
  }, [zoomIndex]);

  // Persist currentPage changes to SongPage ReaderState map
  useEffect(() => {
    if (numPages > 0) {
      onReaderStateChangeRef.current?.({ pdfPage: currentPage });
    }
  }, [currentPage, numPages]);

  // 2 shared IntersectionObservers across all pages (viewport root in Stage Mode Auto-Expand)
  useEffect(() => {
    if (!scrollRoot) return;
    const observerRoot = stageExpanded ? null : scrollRoot;

    const mountObserver = new IntersectionObserver(
      (entries) => {
        setMountedPages((prev) => {
          let changed = false;
          const next = new Set(prev);
          for (const entry of entries) {
            const pageAttr = Number((entry.target as HTMLElement).dataset.pdfPage);
            if (!Number.isFinite(pageAttr) || pageAttr <= 0) continue;
            if (entry.isIntersecting) {
              if (!next.has(pageAttr)) {
                next.add(pageAttr);
                changed = true;
              }
            } else if (next.has(pageAttr)) {
              next.delete(pageAttr);
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      },
      {
        root: observerRoot,
        rootMargin: '400px 0px',
        threshold: 0,
      },
    );

    const pageObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const pageAttr = Number((entry.target as HTMLElement).dataset.pdfPage);
          if (!Number.isFinite(pageAttr) || pageAttr <= 0) continue;
          if (entry.isIntersecting && entry.intersectionRatio > 0) {
            visibilityMapRef.current.set(pageAttr, entry.intersectionRatio);
          } else {
            visibilityMapRef.current.delete(pageAttr);
          }
        }

        let bestPage = 0;
        let bestRatio = -1;
        for (const [page, ratio] of visibilityMapRef.current.entries()) {
          if (ratio > bestRatio || (ratio === bestRatio && page < bestPage)) {
            bestRatio = ratio;
            bestPage = page;
          }
        }
        if (bestPage > 0) {
          setCurrentPage(bestPage);
        }
      },
      {
        root: observerRoot,
        threshold: [0, 0.25, 0.5, 0.75, 1],
      },
    );

    mountObserverRef.current = mountObserver;
    pageObserverRef.current = pageObserver;

    for (const node of pageNodesRef.current.values()) {
      mountObserver.observe(node);
      pageObserver.observe(node);
    }

    return () => {
      mountObserver.disconnect();
      pageObserver.disconnect();
      mountObserverRef.current = null;
      pageObserverRef.current = null;
    };
  }, [scrollRoot, stageExpanded]);

  const registerPageNode = useCallback((pageNumber: number, node: HTMLDivElement | null) => {
    const prev = pageNodesRef.current.get(pageNumber);
    if (prev && prev !== node) {
      mountObserverRef.current?.unobserve(prev);
      pageObserverRef.current?.unobserve(prev);
      pageNodesRef.current.delete(pageNumber);
    }
    if (node) {
      pageNodesRef.current.set(pageNumber, node);
      mountObserverRef.current?.observe(node);
      pageObserverRef.current?.observe(node);
    }
  }, []);

  // 180ms debounced ResizeObserver for container width
  useEffect(() => {
    if (!scrollRoot) return;

    const measure = () => Math.max(200, Math.floor(scrollRoot.clientWidth - 24));
    setBaseWidth(measure());

    const observer = new ResizeObserver(() => {
      if (resizeTimerRef.current !== null) {
        window.clearTimeout(resizeTimerRef.current);
      }
      resizeTimerRef.current = window.setTimeout(() => {
        resizeTimerRef.current = null;
        setBaseWidth(measure());
      }, RESIZE_DEBOUNCE_MS);
    });

    observer.observe(scrollRoot);

    return () => {
      observer.disconnect();
      if (resizeTimerRef.current !== null) {
        window.clearTimeout(resizeTimerRef.current);
        resizeTimerRef.current = null;
      }
    };
  }, [scrollRoot]);

  // Restore saved scrollTop or target page once PDF pages mount
  useEffect(() => {
    if (!scrollRoot || numPages <= 0 || restoredScrollRef.current) return;
    restoredScrollRef.current = true;
    const saved = initialStateRef.current;
    if (!saved) return;

    const raf = window.requestAnimationFrame(() => {
      if (typeof saved.scrollTop === 'number' && saved.scrollTop > 0) {
        scrollRoot.scrollTop = saved.scrollTop;
      } else if (typeof saved.pdfPage === 'number' && saved.pdfPage > 1) {
        const node = pageNodesRef.current.get(Math.min(saved.pdfPage, numPages));
        if (node) {
          scrollRoot.scrollTop = node.offsetTop - 12;
        }
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [scrollRoot, numPages]);

  const handleRatioMeasured = useCallback((pageNumber: number, ratio: number) => {
    if (!Number.isFinite(ratio) || ratio <= 0) return;
    setPageRatios((prev) => {
      if (prev[pageNumber] && Math.abs(prev[pageNumber] - ratio) < 0.005) {
        return prev;
      }
      return { ...prev, [pageNumber]: ratio };
    });
    if (pageNumber === 1) {
      setDefaultRatio(ratio);
    }
  }, []);

  const pageWidth = Math.max(160, Math.floor(baseWidth * zoom));

  // iOS / Mobile canvas GPU backing-store pressure guard
  const effectiveDpr = useMemo(() => {
    const rawDpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const maxCanvasPx = isDesktop ? 2600 : 1600;
    const widthSafeDpr = maxCanvasPx / Math.max(1, pageWidth);
    const mobileZoomCap = !isDesktop && zoom >= 1.5 ? (zoom >= 1.75 ? 1 : 1.25) : 2;
    return Math.max(1, Math.min(rawDpr, 2, mobileZoomCap, widthSafeDpr));
  }, [isDesktop, pageWidth, zoom]);

  const pageNumbers = useMemo(
    () => Array.from({ length: numPages }, (_, i) => i + 1),
    [numPages],
  );

  const toggleNightPaper = () => {
    setNightPaper((prev) => {
      const next = !prev;
      writePdfNightPaper(next);
      return next;
    });
  };

  const loadError = blobError ?? parseError;
  const applyNightPaper = theme === 'dark' && nightPaper;

  const controls = (
    <div className="flex items-center gap-1">
      <span
        data-testid="pdf-page-counter"
        className="rounded-md bg-surface-2 px-1.5 py-0.5 text-[11px] font-medium text-ink-secondary tabular-nums ring-1 ring-border-subtle"
      >
        {numPages > 0 ? `${currentPage}/${numPages}` : '…'}
      </span>

      <div
        role="group"
        aria-label="PDF zoom controls"
        className="inline-flex items-center rounded-md border border-border-subtle bg-canvas"
      >
        <button
          type="button"
          onClick={() => setZoomIndex((i) => Math.max(0, i - 1))}
          disabled={zoomIndex === 0}
          aria-label="Zoom out PDF"
          className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center p-1 text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary disabled:cursor-not-allowed disabled:opacity-40 md:min-h-[28px] md:min-w-[28px]"
        >
          <ZoomOut className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => setZoomIndex(1)}
          title="Reset zoom to 100%"
          className="inline-flex min-h-[44px] items-center justify-center border-x border-border-subtle px-2 py-0.5 text-[11px] font-medium text-ink-primary tabular-nums hover:bg-surface-2 md:min-h-[28px] md:px-1.5"
        >
          {Math.round(zoom * 100)}%
        </button>
        <button
          type="button"
          onClick={() => setZoomIndex((i) => Math.min(ZOOM_STEPS.length - 1, i + 1))}
          disabled={zoomIndex === ZOOM_STEPS.length - 1}
          aria-label="Zoom in PDF"
          className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center p-1 text-ink-secondary transition-colors hover:bg-surface-2 hover:text-ink-primary disabled:cursor-not-allowed disabled:opacity-40 md:min-h-[28px] md:min-w-[28px]"
        >
          <ZoomIn className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Dark Studio opt-in Night Paper toggle (hidden in Outdoor Light — always crisp white) */}
      {theme === 'dark' && (
        <button
          type="button"
          data-testid="pdf-night-paper-toggle"
          onClick={toggleNightPaper}
          aria-pressed={nightPaper}
          title="Toggle Dark Mode Night Paper"
          className={`inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium ring-1 transition-colors md:min-h-[28px] md:min-w-0 md:px-2 ${
            nightPaper
              ? 'bg-accent-soft text-accent ring-accent-border'
              : 'bg-surface-2 text-ink-secondary ring-border-subtle hover:bg-surface-hover hover:text-ink-primary'
          }`}
        >
          <Moon className="h-3 w-3 sm:hidden" />
          <span className="hidden sm:inline">Night Paper</span>
        </button>
      )}
    </div>
  );

  if (blobExists === false && isDemoMediaId(mediaId)) {
    return <DemoMediaOfflineCard fileName={mediaMeta?.name || title || 'Demo PDF'} />;
  }

  if (
    blobExists === false &&
    mediaMeta &&
    (mediaMeta.syncStatus === 'remote-only' || mediaMeta.syncStatus === 'error')
  ) {
    return <LargeMediaDownloadCard mediaMeta={mediaMeta} />;
  }

  return (
    <div
      className={
        mode === 'inline'
          ? customHeightActive
            ? 'flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-border-subtle bg-canvas print:h-auto print:border-0 print:bg-white'
            : 'flex min-w-0 flex-col overflow-hidden rounded-lg border border-border-subtle bg-canvas print:border-0 print:bg-white'
          : 'flex h-full min-h-0 min-w-0 flex-col bg-canvas print:bg-white'
      }
    >
      {headerSlotEl ? createPortal(controls, headerSlotEl) : null}

      {/* Clean 1-line attached-file note for @media print (virtualized canvases excluded) */}
      <p
        data-testid="pdf-print-note"
        className="hidden py-1 text-xs text-black print:block"
      >
        Attached PDF: {mediaMeta?.name || title}
        {numPages > 0 ? ` (${numPages} ${numPages === 1 ? 'page' : 'pages'})` : ''}. Open in
        Whipleash to view or print full PDF.
      </p>

      <div
        ref={setScrollRoot}
        data-stage-scroll-surface={stageExpanded ? undefined : 'true'}
        onScroll={(e) => {
          onReaderStateChangeRef.current?.({ scrollTop: e.currentTarget.scrollTop });
        }}
        data-night-paper={String(applyNightPaper)}
        className={`print:hidden ${applyNightPaper ? 'pdf-night-paper ' : ''}${
          mode === 'inline'
            ? stageExpanded
              ? 'w-full overflow-x-auto bg-inset p-3'
              : customHeightActive
                ? 'min-h-0 w-full flex-1 overflow-x-auto overflow-y-auto bg-inset p-3'
                : 'max-h-[70dvh] min-h-[260px] w-full overflow-x-auto overflow-y-auto bg-inset p-3'
            : 'min-h-0 flex-1 overflow-x-auto overflow-y-auto bg-inset p-3'
        }`}
      >
        {loadingBlob ? (
          <div className="flex h-48 items-center justify-center text-xs text-ink-secondary">
            Loading PDF from local storage…
          </div>
        ) : offlineWorkerError ? (
          <div className="flex flex-col items-center justify-center gap-2 py-12 text-center">
            <WifiOff className="h-6 w-6 text-accent" />
            <p className="text-sm font-medium text-ink-primary">
              Needs a quick online load once to cache the viewer offline
            </p>
            <p className="max-w-xs text-xs text-ink-secondary">
              Open a PDF once while online so Whipleash can cache the PDF engine locally.
            </p>
          </div>
        ) : loadError || !url ? (
          <div className="flex flex-col items-center justify-center gap-2 py-12 text-center">
            <FileWarning className="h-6 w-6 text-danger" />
            <p className="text-xs text-ink-secondary">
              {loadError ?? 'PDF file was not found in local storage.'}
            </p>
          </div>
        ) : (
          <Document
            file={url}
            suspense={false}
            onLoadSuccess={(pdf) => {
              setNumPages(pdf.numPages);
              const savedPage = initialStateRef.current?.pdfPage ?? 1;
              const clampedInitial = Math.min(Math.max(1, savedPage), pdf.numPages);
              setCurrentPage(clampedInitial);
              setMountedPages(new Set([clampedInitial, Math.min(pdf.numPages, clampedInitial + 1)]));
              setParseError(null);
              setOfflineWorkerError(false);
              void pdf
                .getPage(1)
                .then((firstPage) => {
                  const vp = firstPage.getViewport({ scale: 1 });
                  if (vp.width > 0 && vp.height > 0) {
                    setDefaultRatio(vp.height / vp.width);
                  }
                })
                .catch(() => {});
            }}
            onLoadError={(err) => {
              const msg = err?.message || 'Failed to parse PDF document.';
              const isOffline =
                (typeof navigator !== 'undefined' && !navigator.onLine) ||
                /worker|fetch|network|import/i.test(msg);
              if (isOffline && typeof navigator !== 'undefined' && !navigator.onLine) {
                setOfflineWorkerError(true);
              } else {
                setParseError(msg);
              }
            }}
            loading={
              <div className="flex h-48 items-center justify-center text-xs text-ink-secondary">
                Opening PDF document…
              </div>
            }
            error={
              <div className="flex flex-col items-center justify-center gap-2 py-12 text-center">
                <FileWarning className="h-6 w-6 text-danger" />
                <p className="text-xs text-ink-secondary">
                  {parseError ?? 'Failed to render PDF document.'}
                </p>
              </div>
            }
            className="flex w-fit min-w-full flex-col gap-3"
          >
            {pageNumbers.map((pageNumber) => (
              <PdfPageSlot
                key={pageNumber}
                pageNumber={pageNumber}
                width={pageWidth}
                aspectRatio={pageRatios[pageNumber] ?? defaultRatio}
                devicePixelRatio={effectiveDpr}
                shouldRender={mountedPages.has(pageNumber)}
                registerPageNode={registerPageNode}
                onRatioMeasured={handleRatioMeasured}
              />
            ))}
          </Document>
        )}
      </div>
    </div>
  );
}

export default PdfViewerCore;
