import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Document, Page } from 'react-pdf';
import {
  FileWarning,
  Maximize2,
  Minimize2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import '../../utils/pdfWorker';
import { getMediaObjectUrl, type MediaObjectUrlHandle } from '../../db/media';

interface PdfViewerCoreProps {
  mediaId: string;
  title: string;
  mode: 'inline' | 'side' | 'mobile';
  onPopOut?: () => void;
  onDockInline?: () => void;
}

const ZOOM_STEPS = [0.75, 1, 1.25, 1.5, 1.75, 2] as const;
const DEFAULT_ASPECT_RATIO = 1.414; // Standard A4 / sheet music fallback
const RESIZE_DEBOUNCE_MS = 180;

interface PdfPageSlotProps {
  pageNumber: number;
  width: number;
  aspectRatio: number;
  devicePixelRatio: number;
  scrollRoot: HTMLDivElement | null;
  onRatioMeasured: (pageNumber: number, ratio: number) => void;
  onVisibilityChange: (pageNumber: number, ratio: number) => void;
}

function PdfPageSlot({
  pageNumber,
  width,
  aspectRatio,
  devicePixelRatio,
  scrollRoot,
  onRatioMeasured,
  onVisibilityChange,
}: PdfPageSlotProps) {
  const slotRef = useRef<HTMLDivElement>(null);
  // Mount page 1 immediately for instant first paint; virtualize others via IntersectionObserver
  const [shouldRender, setShouldRender] = useState(pageNumber === 1);

  useEffect(() => {
    const el = slotRef.current;
    if (!el || !scrollRoot) return;

    // 1) Virtualization observer: mount canvases only within 400px of viewport
    const mountObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          setShouldRender(entry.isIntersecting);
        }
      },
      {
        root: scrollRoot,
        rootMargin: '400px 0px',
        threshold: 0,
      },
    );
    mountObserver.observe(el);

    // 2) Active page counter observer: track which page occupies the viewport
    const pageObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          onVisibilityChange(
            pageNumber,
            entry.isIntersecting ? entry.intersectionRatio : 0,
          );
        }
      },
      {
        root: scrollRoot,
        threshold: [0, 0.25, 0.5, 0.75, 1],
      },
    );
    pageObserver.observe(el);

    return () => {
      mountObserver.disconnect();
      pageObserver.disconnect();
    };
  }, [pageNumber, scrollRoot, onVisibilityChange]);

  const placeholderHeight = Math.max(120, Math.round(width * aspectRatio));

  return (
    <div
      ref={slotRef}
      data-pdf-page={pageNumber}
      style={{
        width: `${width}px`,
        minHeight: `${placeholderHeight}px`,
      }}
      className="relative mx-auto flex shrink-0 items-center justify-center overflow-hidden rounded border border-zinc-800/80 bg-[#141418] shadow-md"
    >
      {shouldRender ? (
        <Page
          pageNumber={pageNumber}
          width={width}
          devicePixelRatio={devicePixelRatio}
          renderTextLayer={false}
          renderAnnotationLayer={false}
          loading={
            <div
              style={{ width: `${width}px`, height: `${placeholderHeight}px` }}
              className="flex items-center justify-center text-xs text-zinc-500"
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
          className="flex items-center justify-center text-xs text-zinc-600 tabular-nums"
        >
          Page {pageNumber}
        </div>
      )}
    </div>
  );
}

export function PdfViewerCore({
  mediaId,
  title,
  mode,
  onPopOut,
  onDockInline,
}: PdfViewerCoreProps) {
  const [mediaHandle, setMediaHandle] = useState<MediaObjectUrlHandle | null>(null);
  const [loadingBlob, setLoadingBlob] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [numPages, setNumPages] = useState<number>(0);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [zoomIndex, setZoomIndex] = useState<number>(1); // 100%
  const [baseWidth, setBaseWidth] = useState<number>(480);
  const [defaultRatio, setDefaultRatio] = useState<number>(DEFAULT_ASPECT_RATIO);
  const [pageRatios, setPageRatios] = useState<Record<number, number>>({});
  const [scrollRoot, setScrollRoot] = useState<HTMLDivElement | null>(null);

  const visibilityMapRef = useRef<Map<number, number>>(new Map());
  const resizeTimerRef = useRef<number | null>(null);

  const zoom = ZOOM_STEPS[zoomIndex];
  const cappedDpr = useMemo(
    () => (typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1),
    [],
  );

  // Load PDF Blob Object URL from Dexie and revoke strictly on mediaId change or unmount
  useEffect(() => {
    let active = true;
    let currentHandle: MediaObjectUrlHandle | null = null;

    setLoadingBlob(true);
    setLoadError(null);
    setNumPages(0);
    setCurrentPage(1);
    setPageRatios({});
    visibilityMapRef.current.clear();

    void getMediaObjectUrl(mediaId).then((handle) => {
      if (!active) {
        handle?.revoke();
        return;
      }
      if (!handle) {
        setMediaHandle(null);
        setLoadError('PDF data was not found in local IndexedDB storage.');
        setLoadingBlob(false);
        return;
      }
      currentHandle = handle;
      setMediaHandle(handle);
      setLoadingBlob(false);
    });

    return () => {
      active = false;
      currentHandle?.revoke();
    };
  }, [mediaId]);

  // 180ms debounced ResizeObserver for container width
  useEffect(() => {
    if (!scrollRoot) return;

    const measure = () => {
      const inner = Math.max(200, Math.floor(scrollRoot.clientWidth - 24));
      return inner;
    };

    // Set initial width immediately for crisp first paint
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

  const handleVisibilityChange = useCallback((pageNumber: number, ratio: number) => {
    if (ratio <= 0) {
      visibilityMapRef.current.delete(pageNumber);
    } else {
      visibilityMapRef.current.set(pageNumber, ratio);
    }

    let bestPage = 0;
    let bestRatio = -1;
    for (const [page, r] of visibilityMapRef.current.entries()) {
      if (r > bestRatio || (r === bestRatio && page < bestPage)) {
        bestRatio = r;
        bestPage = page;
      }
    }
    if (bestPage > 0) {
      setCurrentPage(bestPage);
    }
  }, []);

  const pageWidth = Math.max(160, Math.floor(baseWidth * zoom));

  const pageNumbers = useMemo(
    () => Array.from({ length: numPages }, (_, i) => i + 1),
    [numPages],
  );

  return (
    <div
      className={
        mode === 'inline'
          ? 'flex min-w-0 flex-col overflow-hidden rounded-lg border border-zinc-800/90 bg-[#09090b]'
          : 'flex h-full min-h-0 min-w-0 flex-col bg-[#09090b]'
      }
    >
      {/* PDF Controls Toolbar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-zinc-800/80 bg-[#111113] px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          {mode !== 'inline' && (
            <span className="max-w-[160px] truncate text-xs font-semibold text-zinc-100 sm:max-w-[240px]">
              {title}
            </span>
          )}
          <span
            data-testid="pdf-page-counter"
            className="rounded bg-[#18181b] px-2 py-0.5 text-[11px] font-medium text-zinc-300 tabular-nums ring-1 ring-zinc-800"
          >
            {numPages > 0 ? `Page ${currentPage} / ${numPages}` : 'Loading…'}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {/* Zoom 75% – 200% */}
          <div
            role="group"
            aria-label="PDF zoom controls"
            className="inline-flex items-center rounded-md border border-zinc-800 bg-[#18181b]"
          >
            <button
              type="button"
              onClick={() => setZoomIndex((i) => Math.max(0, i - 1))}
              disabled={zoomIndex === 0}
              aria-label="Zoom out PDF"
              className="p-1.5 text-zinc-300 transition-colors hover:bg-zinc-800 hover:text-zinc-100 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ZoomOut className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setZoomIndex(1)}
              title="Reset zoom to 100%"
              className="border-x border-zinc-800 px-2 py-1 text-[11px] font-medium text-zinc-300 tabular-nums hover:bg-zinc-800 hover:text-zinc-100"
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              type="button"
              onClick={() => setZoomIndex((i) => Math.min(ZOOM_STEPS.length - 1, i + 1))}
              disabled={zoomIndex === ZOOM_STEPS.length - 1}
              aria-label="Zoom in PDF"
              className="p-1.5 text-zinc-300 transition-colors hover:bg-zinc-800 hover:text-zinc-100 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ZoomIn className="h-3.5 w-3.5" />
            </button>
          </div>

          {mode === 'inline' && onPopOut && (
            <button
              type="button"
              onClick={onPopOut}
              className="inline-flex items-center gap-1.5 rounded-md bg-amber-500/15 px-2.5 py-1 text-xs font-medium text-amber-300 ring-1 ring-amber-500/40 transition-colors hover:bg-amber-500/25"
            >
              <Maximize2 className="h-3.5 w-3.5" />
              <span>Pop Out to Side</span>
            </button>
          )}

          {mode !== 'inline' && onDockInline && (
            <>
              <button
                type="button"
                onClick={onDockInline}
                className="inline-flex items-center gap-1.5 rounded-md bg-[#18181b] px-2.5 py-1 text-xs font-medium text-zinc-200 ring-1 ring-zinc-700/80 transition-colors hover:bg-zinc-800"
              >
                <Minimize2 className="h-3.5 w-3.5 text-amber-400" />
                <span>Dock Inline</span>
              </button>
              <button
                type="button"
                onClick={onDockInline}
                aria-label="Close PDF Side Reader"
                className="rounded-md p-1.5 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
              >
                <X className="h-4 w-4" />
              </button>
            </>
          )}
        </div>
      </div>

      {/* Scrollable Multi-Page Canvas Area (supports horizontal scrolling when zoomed > 100%) */}
      <div
        ref={setScrollRoot}
        className={
          mode === 'inline'
            ? 'max-h-[70dvh] min-h-[260px] w-full overflow-x-auto overflow-y-auto bg-[#09090b] p-3'
            : 'min-h-0 flex-1 overflow-x-auto overflow-y-auto bg-[#09090b] p-3'
        }
      >
        {loadingBlob ? (
          <div className="flex h-48 items-center justify-center text-xs text-zinc-500">
            Loading PDF from IndexedDB…
          </div>
        ) : loadError || !mediaHandle ? (
          <div className="flex flex-col items-center justify-center gap-2 py-12 text-center">
            <FileWarning className="h-6 w-6 text-rose-400" />
            <p className="text-xs text-zinc-400">
              {loadError ?? 'Unable to open PDF.'}
            </p>
          </div>
        ) : (
          <Document
            file={mediaHandle.url}
            onLoadSuccess={(pdf) => {
              setNumPages(pdf.numPages);
              setCurrentPage(1);
              setLoadError(null);
              void pdf
                .getPage(1)
                .then((firstPage) => {
                  const vp = firstPage.getViewport({ scale: 1 });
                  if (vp.width > 0 && vp.height > 0) {
                    setDefaultRatio(vp.height / vp.width);
                  }
                })
                .catch(() => {
                  // Fallback to default aspect ratio
                });
            }}
            onLoadError={(err) => {
              setLoadError(err?.message || 'Failed to parse PDF document.');
            }}
            loading={
              <div className="flex h-48 items-center justify-center text-xs text-zinc-500">
                Opening PDF document…
              </div>
            }
            error={
              <div className="flex flex-col items-center justify-center gap-2 py-12 text-center">
                <FileWarning className="h-6 w-6 text-rose-400" />
                <p className="text-xs text-zinc-400">
                  {loadError ?? 'Failed to render PDF document.'}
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
                devicePixelRatio={cappedDpr}
                scrollRoot={scrollRoot}
                onRatioMeasured={handleRatioMeasured}
                onVisibilityChange={handleVisibilityChange}
              />
            ))}
          </Document>
        )}
      </div>
    </div>
  );
}
