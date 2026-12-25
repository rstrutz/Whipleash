import type { DefaultInstrument } from '../musicPreferences';

export interface FindOnlineLink {
  id: 'ultimate-guitar' | 'songsterr' | 'youtube' | 'pisnicky-akordy';
  label: string;
  href: string;
}

/**
 * Returns true strictly when a Czech locale (`cs` or `cs-*`) is present in
 * `navigator.languages` (with `navigator.language` fallback).
 */
export function isCzechBrowserLocale(
  languages?: readonly string[] | null,
  language?: string | null,
): boolean {
  const list =
    languages && languages.length > 0
      ? Array.from(languages)
      : language
        ? [language]
        : typeof navigator !== 'undefined'
          ? navigator.languages && navigator.languages.length > 0
            ? Array.from(navigator.languages)
            : navigator.language
              ? [navigator.language]
              : []
          : [];

  return list.some((entry) => /^cs(?:[-_]|$)/i.test(entry.trim()));
}

function instrumentSearchHint(
  site: 'ug' | 'youtube',
  instrument: DefaultInstrument,
): string {
  if (site === 'youtube') {
    switch (instrument) {
      case 'guitar':
        return 'guitar lesson';
      case 'bass':
        return 'bass cover tab';
      case 'drums':
        return 'drum cover';
      case 'vocals':
        return 'karaoke vocals';
      case 'piano':
        return 'piano tutorial';
      case 'none':
        return '';
    }
  }
  switch (instrument) {
    case 'bass':
      return 'bass';
    case 'drums':
      return 'drums';
    case 'piano':
      return 'chords';
    case 'vocals':
      return 'chords';
    case 'guitar':
    case 'none':
      return '';
  }
}

/**
 * Builds pre-filled external chart/video search links for empty songs while online,
 * tailored to `whipleash:defaultInstrument`, with Písničky-Akordy strictly gated
 * to Czech-locale browsers.
 */
export function buildFindOnlineLinks(options: {
  title: string;
  artist?: string;
  defaultInstrument: DefaultInstrument;
  isCzechLocale?: boolean;
}): FindOnlineLink[] {
  const baseQuery = [options.title.trim(), options.artist?.trim() ?? '']
    .filter(Boolean)
    .join(' ')
    .trim();
  if (!baseQuery) return [];

  const ugHint = instrumentSearchHint('ug', options.defaultInstrument);
  const ugQuery = [baseQuery, ugHint].filter(Boolean).join(' ');

  const ytHint = instrumentSearchHint('youtube', options.defaultInstrument);
  const ytQuery = [baseQuery, ytHint].filter(Boolean).join(' ');

  const links: FindOnlineLink[] = [
    {
      id: 'ultimate-guitar',
      label: 'Ultimate Guitar',
      href: `https://www.ultimate-guitar.com/search.php?search_type=title&value=${encodeURIComponent(ugQuery)}`,
    },
    {
      id: 'songsterr',
      label: 'Songsterr',
      href: `https://www.songsterr.com/?pattern=${encodeURIComponent(baseQuery)}`,
    },
    {
      id: 'youtube',
      label: 'YouTube',
      href: `https://www.youtube.com/results?search_query=${encodeURIComponent(ytQuery)}`,
    },
  ];

  const includeCzech = options.isCzechLocale ?? isCzechBrowserLocale();
  if (includeCzech) {
    links.push({
      id: 'pisnicky-akordy',
      label: 'Písničky-Akordy',
      href: `https://www.google.com/search?q=${encodeURIComponent(`site:pisnicky-akordy.cz ${baseQuery}`)}`,
    });
  }

  return links;
}

export type TemplateTabLookupSiteId =
  | 'ultimate-guitar'
  | 'songsterr'
  | 'musescore'
  | 'pisnicky-akordy'
  | 'youtube';

export interface TemplateTabLookupLink {
  id: TemplateTabLookupSiteId;
  label: string;
  href: string;
}

/**
 * Builds the 5 pre-filled external tab lookup links (`Artist + Title`, with clean
 * blank-artist fallback) rendered on the template-only dismissable bottom bar on SongPage.
 */
export function buildTemplateTabLookupLinks(options: {
  title: string;
  artist?: string;
}): TemplateTabLookupLink[] {
  const query = [options.artist?.trim() ?? '', options.title.trim()]
    .filter(Boolean)
    .join(' ')
    .trim();
  if (!query) return [];

  const encoded = encodeURIComponent(query);

  return [
    {
      id: 'ultimate-guitar',
      label: 'Ultimate Guitar',
      href: `https://www.ultimate-guitar.com/search.php?search_type=title&value=${encoded}`,
    },
    {
      id: 'songsterr',
      label: 'Songsterr',
      href: `https://www.songsterr.com/?pattern=${encoded}`,
    },
    {
      id: 'musescore',
      label: 'MuseScore',
      href: `https://musescore.com/sheetmusic?text=${encoded}`,
    },
    {
      id: 'pisnicky-akordy',
      label: 'Písničky-Akordy',
      href: `https://www.google.com/search?q=${encodeURIComponent(`site:pisnicky-akordy.cz ${query}`)}`,
    },
    {
      id: 'youtube',
      label: 'YouTube',
      href: `https://www.youtube.com/results?search_query=${encoded}`,
    },
  ];
}
