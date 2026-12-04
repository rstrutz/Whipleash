import type { SongStatus } from '../db/schema';

export interface StatusStyleToken {
  label: string;
  badgeClass: string;
  dotClass: string;
  activeFilterClass: string;
}

/**
 * Single unified semantic status badge token map used across Home, Library,
 * Sidebar, Setlist rows, and Song Info — verified >= 4.5:1 WCAG AA contrast
 * in both Dark Studio (#0E0E11) and Outdoor Light (#FFFFFF / #F4F4F5).
 */
export const STATUS_STYLE: Record<SongStatus, StatusStyleToken> = {
  ready: {
    label: 'Ready',
    badgeClass:
      'bg-emerald-500/15 text-emerald-300 ring-emerald-500/35 light:bg-emerald-700/12 light:text-emerald-800 light:ring-emerald-700/35',
    dotClass: 'bg-emerald-400 light:bg-emerald-700',
    activeFilterClass:
      'bg-emerald-500/20 text-emerald-200 ring-emerald-500/50 light:bg-emerald-700 light:text-white light:ring-emerald-800',
  },
  learning: {
    label: 'Learning',
    badgeClass:
      'bg-amber-500/15 text-amber-300 ring-amber-500/35 light:bg-amber-700/12 light:text-amber-900 light:ring-amber-700/35',
    dotClass: 'bg-amber-400 light:bg-amber-700',
    activeFilterClass:
      'bg-amber-500/20 text-amber-200 ring-amber-500/50 light:bg-amber-700 light:text-white light:ring-amber-800',
  },
  idea: {
    label: 'Idea',
    badgeClass:
      'bg-surface-2 text-ink-secondary ring-border-subtle light:bg-surface-2 light:text-ink-secondary light:ring-border-strong',
    dotClass: 'bg-zinc-400 light:bg-zinc-600',
    activeFilterClass:
      'bg-surface-hover text-ink-primary ring-border-strong light:bg-zinc-800 light:text-white light:ring-zinc-900',
  },
};
