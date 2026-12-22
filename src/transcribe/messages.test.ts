import * as alphaTab from '@coderline/alphatab';
import { describe, expect, it } from 'vitest';
import { applyTranscribeEngraverTheme } from './engraverTheme';
import {
  FULL_MIX_DESKTOP_ONLY_NOTE,
  formatRoundedDownloadMb,
  getStemSeparatingMessage,
  getTranscribeDownloadingMessage,
  getTranscribeOfflineMessage,
  getTranscribeStorageSpaceMessage,
} from './messages';

describe('dynamic Audio to Tab download, offline, and storage copy', () => {
  it('computes honest rounded MB download & offline copy for guitar and bass models', () => {
    expect(formatRoundedDownloadMb(78_400_000)).toBe(78);
    expect(formatRoundedDownloadMb(31_200_000)).toBe(31);
    expect(formatRoundedDownloadMb(100_000)).toBe(1);

    expect(
      getTranscribeDownloadingMessage({ instrument: 'guitar-6', missingBytes: 78_200_000 }),
    ).toBe('Downloading guitar model (about 78 MB, one time only)...');

    expect(
      getTranscribeDownloadingMessage({ instrument: 'bass-4', missingBytes: 30_800_000 }),
    ).toBe('Downloading bass model (about 31 MB, one time only)...');

    expect(
      getTranscribeOfflineMessage({ instrument: 'guitar-6', missingBytes: 33_400_000 }),
    ).toContain('one-time guitar download (about 33 MB)');

    expect(
      getTranscribeOfflineMessage({ instrument: 'bass-4', missingBytes: 20_400_000 }),
    ).toContain('one-time bass download (about 20 MB)');

    expect(getTranscribeStorageSpaceMessage(87_000_000)).toBe(
      'Not enough free storage space on this device to download the audio models (about 87 MB needed). Free up a little space and try again.',
    );

    expect(
      getTranscribeDownloadingMessage({
        instrument: 'guitar-6',
        missingBytes: 136_400_000,
        hasUncachedStem: true,
      }),
    ).toBe('Downloading track separator (about 136 MB, one time only)...');

    expect(getStemSeparatingMessage('guitar-6')).toBe('Isolating guitar track...');
    expect(getStemSeparatingMessage('bass-4')).toBe('Isolating bass track...');
    expect(getStemSeparatingMessage('guitar-6', ['guitar-6', 'bass-4'])).toBe(
      'Isolating guitar and bass tracks...',
    );
    expect(getStemSeparatingMessage('drums')).toBe('Isolating drum track...');
    expect(getStemSeparatingMessage('vocals')).toBe('Isolating vocal track...');
    expect(getStemSeparatingMessage('drums', ['bass-4', 'drums', 'vocals'])).toBe(
      'Isolating bass, drum, and vocal tracks...',
    );
    expect(
      getTranscribeDownloadingMessage({ instrument: 'drums', missingBytes: 2_200_000 }),
    ).toBe('Downloading drum model (about 2 MB, one time only)...');
    expect(
      getTranscribeDownloadingMessage({ instrument: 'vocals', missingBytes: 51_100_000 }),
    ).toBe('Downloading vocal model (about 51 MB, one time only)...');
    expect(
      getTranscribeDownloadingMessage({
        instrument: 'guitar-6',
        targets: ['guitar-6', 'bass-4'],
        missingBytes: 31_000_000,
      }),
    ).toBe('Downloading guitar and bass models (about 31 MB, one time only)...');
    expect(
      getTranscribeOfflineMessage({
        instrument: 'guitar-6',
        missingBytes: 136_400_000,
        hasUncachedStem: true,
      }),
    ).toContain('one-time track separator download (about 136 MB)');
    expect(FULL_MIX_DESKTOP_ONLY_NOTE).toBe(
      'Full-mix separation works on desktop browsers. Use a solo recording here or open on desktop.',
    );
  });
});

describe('applyTranscribeEngraverTheme', () => {
  it('sets high-contrast Dark Studio & Outdoor Light colors and removes Georgia serif fonts', () => {
    const darkSettings = new alphaTab.Settings();
    applyTranscribeEngraverTheme(alphaTab, darkSettings, 'dark');
    expect(darkSettings.display.resources.barSeparatorColor.rgba.toUpperCase()).toBe('#A1A1AA');
    expect(darkSettings.display.resources.barNumberColor.rgba.toUpperCase()).toBe('#F59E0B');

    const lightSettings = new alphaTab.Settings();
    applyTranscribeEngraverTheme(alphaTab, lightSettings, 'light');
    expect(lightSettings.display.resources.barNumberColor.rgba.toUpperCase()).toBe('#92400E');
    expect(lightSettings.display.resources.barSeparatorColor.rgba.toUpperCase()).toBe('#52525B');

    for (const settings of [darkSettings, lightSettings]) {
      const res = settings.display.resources;
      expect(res.titleFont.toCssString().toLowerCase()).not.toContain('georgia');
      expect(res.effectFont.toCssString().toLowerCase()).not.toContain('georgia');
      for (const font of res.elementFonts.values()) {
        expect(font.toCssString().toLowerCase()).not.toContain('georgia');
        expect(font.families.some((f) => /^serif$/i.test(f.trim()))).toBe(false);
      }
    }
  });
});
