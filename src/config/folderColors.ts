import { ALLOWED_FOLDER_COLORS, type FolderColorId } from '../db/schema';

export interface FolderColorOption {
  id: FolderColorId;
  label: string;
}

export interface FolderColorPickerSlot {
  id: FolderColorId | null;
  label: string;
}

export const FOLDER_COLOR_MAP: Record<FolderColorId, FolderColorOption> = {
  amber: { id: 'amber', label: 'Amber' },
  crimson: { id: 'crimson', label: 'Crimson' },
  rose: { id: 'rose', label: 'Rose' },
  violet: { id: 'violet', label: 'Violet' },
  cobalt: { id: 'cobalt', label: 'Cobalt' },
  teal: { id: 'teal', label: 'Teal' },
  emerald: { id: 'emerald', label: 'Green' },
};

export const FOLDER_COLOR_OPTIONS: readonly FolderColorOption[] = ALLOWED_FOLDER_COLORS.map(
  (id) => FOLDER_COLOR_MAP[id],
);

/** 8-slot 4x2 picker: Default + 7 studio-calibrated colors (zero orphan cells). */
export const FOLDER_COLOR_PICKER_SLOTS: readonly FolderColorPickerSlot[] = [
  { id: null, label: 'Default' },
  ...FOLDER_COLOR_OPTIONS,
];

const FOLDER_COLOR_SET = new Set<string>(ALLOWED_FOLDER_COLORS);

export function isValidFolderColor(value: unknown): value is FolderColorId {
  return typeof value === 'string' && FOLDER_COLOR_SET.has(value);
}
