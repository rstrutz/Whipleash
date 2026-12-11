import { describe, expect, it } from 'vitest';
import { buildFindOnlineLinks, isCzechBrowserLocale } from './findOnlineLinks';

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
