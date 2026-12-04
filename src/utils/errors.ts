export function isQuotaExceededError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const candidate = err as { name?: unknown; code?: unknown; message?: unknown };
  if (candidate.name === 'QuotaExceededError') return true;
  if (candidate.code === 22 || candidate.code === 1014) return true;
  if (
    typeof candidate.message === 'string' &&
    /quota|storage.*full|disk.*full/i.test(candidate.message)
  ) {
    return true;
  }
  return false;
}

export function formatUserError(err: unknown, fallback: string): string {
  if (isQuotaExceededError(err)) {
    if (err instanceof Error && err.message && !/^QuotaExceededError$/i.test(err.message.trim())) {
      return err.message;
    }
    return 'Device storage is full. Free up space or clean up unused media in Settings, then try again.';
  }
  if (err instanceof Error && err.message.trim()) {
    return err.message;
  }
  return fallback;
}
