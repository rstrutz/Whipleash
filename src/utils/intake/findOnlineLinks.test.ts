import { describe, expect, it } from 'vitest';
import {
  buildFindOnlineLinks,
  buildTemplateTabLookupLinks,
  isCzechBrowserLocale,
} from './findOnlineLinks';

describe('findOnlineLinks', () => {
  it('gates Czech locale detection strictly to cs / cs-* languages', () => {
    expect(isCzechBrowserLocale(['cs-CZ', 'en-US'])).toBe(true);
    expect(isCzechBrowserLocale(['en-US', 'cs'])).toBe(true);
    expect(isCzechBrowserLocale([], 'cs-CZ')).toBe(true);
    expect(isCzechBrowserLocale(['en-US', 'de-DE'])).toBe(false);
    expect(isCzechBrowserLocale(['sk-SK'])).toBe(false);
  });

  it('tailors search links to whipleash:defaultInstrument and includes Písničky-Akordy strictly for Czech locales', () => {
    const globalBass = buildFindOnlineLinks({
      title: 'Schism',
      artist: 'Tool',
      defaultInstrument: 'bass',
      isCzechLocale: false,
    });

    expect(globalBass.map((l) => l.id)).toEqual(['ultimate-guitar', 'songsterr', 'youtube']);
    expect(decodeURIComponent(globalBass[0].href)).toContain('Schism Tool bass');
    expect(decodeURIComponent(globalBass[1].href)).toContain('Schism Tool');
    expect(decodeURIComponent(globalBass[2].href)).toContain('Schism Tool bass cover tab');

    const czechGuitar = buildFindOnlineLinks({
      title: 'Červená řeka',
      artist: 'Helena Vondráčková',
      defaultInstrument: 'guitar',
      isCzechLocale: true,
    });

    expect(czechGuitar.map((l) => l.id)).toEqual([
      'ultimate-guitar',
      'songsterr',
      'youtube',
      'pisnicky-akordy',
    ]);
    expect(decodeURIComponent(czechGuitar[3].href)).toContain('site:pisnicky-akordy.cz');
    expect(decodeURIComponent(czechGuitar[3].href)).toContain('Červená řeka');
  });
});

describe('buildTemplateTabLookupLinks', () => {
  it('builds all 5 pre-filled sites in exact order encoding Artist + Title', () => {
    const links = buildTemplateTabLookupLinks({
      artist: 'Nirvana',
      title: 'Smells Like Teen Spirit',
    });

    expect(links.map((l) => l.id)).toEqual([
      'ultimate-guitar',
      'songsterr',
      'musescore',
      'pisnicky-akordy',
      'youtube',
    ]);
    expect(links.map((l) => l.label)).toEqual([
      'Ultimate Guitar',
      'Songsterr',
      'MuseScore',
      'Písničky-Akordy',
      'YouTube',
    ]);

    const expectedEncoded = encodeURIComponent('Nirvana Smells Like Teen Spirit');
    expect(links[0].href).toBe(
      `https://www.ultimate-guitar.com/search.php?search_type=title&value=${expectedEncoded}`,
    );
    expect(links[1].href).toBe(`https://www.songsterr.com/?pattern=${expectedEncoded}`);
    expect(links[2].href).toBe(`https://musescore.com/sheetmusic?text=${expectedEncoded}`);
    expect(links[3].href).toBe(
      `https://www.google.com/search?q=${encodeURIComponent('site:pisnicky-akordy.cz Nirvana Smells Like Teen Spirit')}`,
    );
    expect(links[4].href).toBe(`https://www.youtube.com/results?search_query=${expectedEncoded}`);
  });

  it('encodes diacritics and special characters safely across all 5 sites', () => {
    const links = buildTemplateTabLookupLinks({
      artist: 'Jaromír Nohavica & Band',
      title: 'Těšínská (Live + Acoustic? / #1)',
    });

    expect(links).toHaveLength(5);
    const expectedQuery = 'Jaromír Nohavica & Band Těšínská (Live + Acoustic? / #1)';
    const expectedEncoded = encodeURIComponent(expectedQuery);

    expect(links[0].href).toContain(expectedEncoded);
    expect(links[1].href).toContain(expectedEncoded);
    expect(links[2].href).toContain(expectedEncoded);
    expect(decodeURIComponent(links[3].href)).toContain(`site:pisnicky-akordy.cz ${expectedQuery}`);
    expect(links[4].href).toContain(expectedEncoded);
    // Ampersand & question mark must remain percent-encoded inside query values
    expect(links[0].href).not.toContain('& Band');
    expect(links[2].href).toContain('%3F');
  });

  it('falls back cleanly to Title alone when Artist is blank and returns [] when both are blank', () => {
    const titleOnly = buildTemplateTabLookupLinks({ title: '  Blackbird  ', artist: '   ' });
    expect(titleOnly).toHaveLength(5);
    expect(titleOnly[0].href).toBe(
      'https://www.ultimate-guitar.com/search.php?search_type=title&value=Blackbird',
    );
    expect(titleOnly[2].href).toBe('https://musescore.com/sheetmusic?text=Blackbird');

    expect(buildTemplateTabLookupLinks({ title: '   ', artist: '' })).toEqual([]);
  });
});
