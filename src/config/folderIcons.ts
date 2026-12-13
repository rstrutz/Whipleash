import { createElement } from 'react';
import type { LucideIcon, LucideProps } from 'lucide-react';
import {
  Archive,
  Bookmark,
  Disc,
  Disc3,
  Drum,
  Flame,
  Folder,
  Guitar,
  Headphones,
  Heart,
  ListMusic,
  Mic,
  Mic2,
  Music,
  Piano,
  Radio,
  Sparkles,
  Speaker,
  Star,
  Volume2,
} from 'lucide-react';
import { ALLOWED_FOLDER_ICONS, type AllowedFolderIcon, type FolderColorId } from '../db/schema';

export interface FolderIconOption {
  id: AllowedFolderIcon;
  label: string;
  Icon: LucideIcon;
}

export const FOLDER_ICON_MAP: Record<AllowedFolderIcon, FolderIconOption> = {
  folder: { id: 'folder', label: 'Folder', Icon: Folder },
  music: { id: 'music', label: 'Music', Icon: Music },
  guitar: { id: 'guitar', label: 'Guitar', Icon: Guitar },
  mic: { id: 'mic', label: 'Vocals', Icon: Mic },
  'mic-2': { id: 'mic-2', label: 'Stage Mic', Icon: Mic2 },
  drum: { id: 'drum', label: 'Drums', Icon: Drum },
  piano: { id: 'piano', label: 'Keys', Icon: Piano },
  disc: { id: 'disc', label: 'Disc', Icon: Disc },
  'disc-3': { id: 'disc-3', label: 'Vinyl', Icon: Disc3 },
  headphones: { id: 'headphones', label: 'Studio', Icon: Headphones },
  radio: { id: 'radio', label: 'Radio', Icon: Radio },
  speaker: { id: 'speaker', label: 'Amp', Icon: Speaker },
  'volume-2': { id: 'volume-2', label: 'Live', Icon: Volume2 },
  'list-music': { id: 'list-music', label: 'Charts', Icon: ListMusic },
  star: { id: 'star', label: 'Favorites', Icon: Star },
  flame: { id: 'flame', label: 'Hot', Icon: Flame },
  sparkles: { id: 'sparkles', label: 'Ideas', Icon: Sparkles },
  heart: { id: 'heart', label: 'Loved', Icon: Heart },
  bookmark: { id: 'bookmark', label: 'Saved', Icon: Bookmark },
  archive: { id: 'archive', label: 'Archive', Icon: Archive },
};

export const FOLDER_ICON_LIST: FolderIconOption[] = ALLOWED_FOLDER_ICONS.map(
  (id) => FOLDER_ICON_MAP[id],
);

export function getFolderIconComponent(icon?: string): LucideIcon {
  if (icon && icon in FOLDER_ICON_MAP) {
    return FOLDER_ICON_MAP[icon as AllowedFolderIcon].Icon;
  }
  return Folder;
}

interface FolderIconGlyphProps {
  icon?: string;
  color?: FolderColorId;
  className?: string;
}

export function FolderIconGlyph({
  icon,
  color,
  className = 'h-3.5 w-3.5',
}: FolderIconGlyphProps) {
  const Icon = getFolderIconComponent(icon);
  const props: LucideProps & { 'data-folder-color'?: FolderColorId } = {
    className: color ? `${className} folder-icon-tint` : className,
    'aria-hidden': true,
    ...(color ? { 'data-folder-color': color } : {}),
  };
  return createElement(Icon, props);
}
