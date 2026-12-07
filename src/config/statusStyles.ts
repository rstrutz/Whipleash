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
    badgeClass: 'bg-success-soft text-success ring-success-border',
    dotClass: 'bg-success',
    activeFilterClass:
      'bg-success-soft text-success ring-success-border light:bg-success-bg light:text-success-fg light:ring-success-border',
  },
  learning: {
    label: 'Learning',
    badgeClass: 'bg-accent-soft text-accent ring-accent-border',
    dotClass: 'bg-accent-bg',
    activeFilterClass:
      'bg-accent-soft text-accent ring-accent-border light:bg-accent-bg light:text-accent-fg light:ring-accent-border',
  },
  idea: {
    label: 'Idea',
    badgeClass:
      'bg-surface-2 text-ink-secondary ring-border-subtle light:ring-border-strong',
    dotClass: 'bg-ink-muted',
    activeFilterClass:
      'bg-surface-hover text-ink-primary ring-border-strong light:bg-ink-primary light:text-canvas light:ring-ink-primary',
  },
};
