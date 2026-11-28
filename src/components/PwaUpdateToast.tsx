import { RefreshCw, X } from 'lucide-react';
import { useRegisterSW } from 'virtual:pwa-register/react';

export function PwaUpdateToast() {
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisteredSW(_swUrl, registration) {
      if (registration) {
        // Periodically check for updates in the background without ever forcing reload
        window.setInterval(() => {
          void registration.update();
        }, 60 * 60 * 1000);
      }
    },
  });

  if (!needRefresh) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed right-4 z-50 flex items-center gap-3 rounded-lg border border-zinc-700/90 bg-[#18181b]/95 px-3.5 py-2.5 text-sm text-zinc-100 shadow-2xl backdrop-blur-md"
      style={{ bottom: 'calc(1rem + env(safe-area-inset-bottom))' }}
    >
      <RefreshCw className="h-4 w-4 shrink-0 text-amber-400" />
      <span className="text-[13px] font-medium text-zinc-100">Update available</span>
      <button
        type="button"
        onClick={() => void updateServiceWorker(true)}
        className="rounded-md bg-amber-500 px-2.5 py-1 text-xs font-semibold text-zinc-950 transition-colors hover:bg-amber-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400"
      >
        Reload
      </button>
      <button
        type="button"
        onClick={() => setNeedRefresh(false)}
        aria-label="Dismiss update notification"
        className="rounded p-1 text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
