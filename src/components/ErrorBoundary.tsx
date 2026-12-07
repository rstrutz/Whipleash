import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RefreshCw, WifiOff } from 'lucide-react';

interface ErrorBoundaryProps {
  children: ReactNode;
  variant?: 'app' | 'block';
  blockLabel?: string;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

function isLikelyOfflineChunkOrWorkerError(err: Error | null): boolean {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return true;
  if (!err) return false;
  const msg = `${err.name} ${err.message}`;
  return /ChunkLoadError|Loading chunk|Failed to fetch dynamically imported module|Importing a module script failed|worker/i.test(
    msg,
  );
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[Whipleash ErrorBoundary]', error, info.componentStack);
  }

  private handleReset = () => {
    this.setState({ hasError: false, error: null });
  };

  render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    if (this.props.variant === 'block') {
      const isOfflineViewerIssue = isLikelyOfflineChunkOrWorkerError(this.state.error);
      const label = this.props.blockLabel ?? 'viewer';

      return (
        <div
          role="alert"
          className="flex flex-col items-center justify-center gap-2.5 rounded-lg border border-border-subtle bg-canvas px-5 py-8 text-center"
        >
          <span className="flex h-10 w-10 items-center justify-center rounded-full border border-border-subtle bg-surface-2 text-accent">
            {isOfflineViewerIssue ? (
              <WifiOff className="h-5 w-5" />
            ) : (
              <AlertTriangle className="h-5 w-5 text-danger" />
            )}
          </span>
          <p className="text-sm font-medium text-ink-primary">
            {isOfflineViewerIssue
              ? 'Needs a quick online load once to cache the viewer offline'
              : `Unable to display ${label}`}
          </p>
          <p className="max-w-sm text-xs leading-relaxed text-ink-secondary">
            {isOfflineViewerIssue
              ? 'Reconnect briefly and tap Retry so Whipleash can cache this viewer for future offline rehearsals.'
              : this.state.error?.message || 'An unexpected rendering error occurred in this element.'}
          </p>
          <button
            type="button"
            onClick={this.handleReset}
            className="mt-1 inline-flex items-center gap-1.5 rounded-md bg-surface-2 px-3 py-1.5 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover"
          >
            <RefreshCw className="h-3.5 w-3.5 text-accent" />
            <span>Retry</span>
          </button>
        </div>
      );
    }

    return (
      <div className="flex h-dvh w-full flex-col items-center justify-center overflow-y-auto bg-canvas px-6 py-12 text-center text-ink-primary">
        <div className="w-full max-w-md rounded-xl border border-border-subtle bg-surface-1 p-6 shadow-2xl">
          <span className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-xl bg-danger-soft text-danger">
            <AlertTriangle className="h-5 w-5" />
          </span>
          <h1 className="text-base font-semibold text-ink-primary">Something went wrong</h1>
          <p className="mt-2 text-xs leading-relaxed text-ink-secondary">
            Your local songbook data on this device is safe. Reload Whipleash or open Settings to
            export a local backup.
          </p>
          {this.state.error?.message && (
            <p className="mt-3 break-words rounded-md border border-border-subtle bg-canvas px-3 py-2 font-mono text-[11px] text-ink-secondary">
              {this.state.error.message}
            </p>
          )}
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center gap-1.5 rounded-md bg-accent-bg px-3.5 py-2 text-xs font-semibold text-accent-fg transition-colors hover:bg-accent-bg-hover"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Reload App</span>
            </button>
            <a
              href="/settings"
              className="inline-flex items-center gap-1.5 rounded-md bg-surface-2 px-3.5 py-2 text-xs font-medium text-ink-primary ring-1 ring-border-subtle transition-colors hover:bg-surface-hover"
            >
              Open Settings &amp; Backup
            </a>
          </div>
        </div>
      </div>
    );
  }
}
