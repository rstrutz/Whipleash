import * as alphaTab from '@coderline/alphatab';
import { describe, expect, it } from 'vitest';
import { applyTranscribeEngraverTheme } from './engraverTheme';
import {
  getTranscribeDownloadSizeLabel,
  getTranscribeDownloadingMessage,
  getTranscribeOfflineMessage,
} from './messages';

describe('tier-aware Audio to Tab download copy', () => {
  const desktopChromeEnv = {
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    platform: 'Win32',
    maxTouchPoints: 0,
    viewportWidth: 1440,
    coarsePointer: false,
  };

  const safariIosEnv = {
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
    platform: 'iPhone',
    maxTouchPoints: 5,
    viewportWidth: 375,
    coarsePointer: true,
    hasWebGpu: true,
  };

  it('reports about 8 MB on Desktop WebGPU tier', () => {
    const env = { ...desktopChromeEnv, hasWebGpu: true };
    expect(getTranscribeDownloadSizeLabel(env)).toBe('about 8 MB');
    expect(getTranscribeDownloadingMessage(env)).toBe(
      'Downloading transcription files (about 8 MB, one time only)...',
    );
    expect(getTranscribeOfflineMessage(env)).toContain('(about 8 MB)');
    expect(getTranscribeDownloadingMessage('webgpu')).toContain('(about 8 MB, one time only)...');
  });

  it('reports about 5 MB on Mobile, Safari, and Desktop WASM tiers', () => {
    expect(getTranscribeDownloadSizeLabel(safariIosEnv)).toBe('about 5 MB');
    expect(getTranscribeDownloadSizeLabel({ ...desktopChromeEnv, hasWebGpu: false })).toBe(
      'about 5 MB',
    );
    expect(getTranscribeDownloadingMessage(safariIosEnv)).toBe(
      'Downloading transcription files (about 5 MB, one time only)...',
    );
    expect(getTranscribeOfflineMessage('wasm')).toContain('(about 5 MB)');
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
