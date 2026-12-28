import { describe, expect, it } from 'vitest';
import {
  MOBILE_SAFARI_MAX_SELECTION_SEC,
  buildAudioToTabSongUrl,
  computeInitialSelection,
  detectDeviceTier,
  formatSelectionSummary,
  formatShortDuration,
  formatTrimmerTime,
  parseAudioToTabQuery,
  parseTrimmerTimeInput,
  resetSelectionWindow,
  slideSelectionWindow,
  updateSelectionEnd,
  updateSelectionStart,
} from './trimmerLogic';

describe('trimmerLogic: time formatting & forgiving parsing', () => {
  it('formats seconds in m:ss.d and compact m:ss cleanly', () => {
    expect(formatTrimmerTime(0)).toBe('0:00.0');
    expect(formatTrimmerTime(12)).toBe('0:12.0');
    expect(formatTrimmerTime(65.54)).toBe('1:05.5');
    expect(formatTrimmerTime(180)).toBe('3:00.0');
    expect(formatTrimmerTime(-5)).toBe('0:00.0');

    expect(formatShortDuration(0)).toBe('0:00');
    expect(formatShortDuration(8.9)).toBe('0:09');
    expect(formatShortDuration(252)).toBe('4:12');
    expect(formatShortDuration(180)).toBe('3:00');
  });

  it('parses bare seconds, decimals, mm:ss, mm:ss.d, and hh:mm:ss forgivingly', () => {
    expect(parseTrimmerTimeInput('12')).toBe(12);
    expect(parseTrimmerTimeInput('0:12')).toBe(12);
    expect(parseTrimmerTimeInput('1:05.5')).toBe(65.5);
    expect(parseTrimmerTimeInput('75')).toBe(75);
    expect(parseTrimmerTimeInput('75.24')).toBe(75.2);
    expect(parseTrimmerTimeInput(' 1:05,5 ')).toBe(65.5);
    expect(parseTrimmerTimeInput('0:00.0')).toBe(0);
    expect(parseTrimmerTimeInput('1:02:03.5')).toBe(3723.5);
  });

  it('rejects empty, negative, and malformed time strings', () => {
    expect(parseTrimmerTimeInput('')).toBeNull();
    expect(parseTrimmerTimeInput('   ')).toBeNull();
    expect(parseTrimmerTimeInput('-5')).toBeNull();
    expect(parseTrimmerTimeInput('abc')).toBeNull();
    expect(parseTrimmerTimeInput('1:65')).toBeNull();
    expect(parseTrimmerTimeInput('1:2:3:4')).toBeNull();
  });

  it('formats selection summary for capped vs uncapped tiers', () => {
    expect(formatSelectionSummary(30, 252, 180)).toBe('30.0s / 3:00 max');
    expect(formatSelectionSummary(30, 252, null)).toBe('30.0s of 4:12.0');
    expect(formatSelectionSummary(9.5, 9.5, null)).toBe('9.5s of 0:09.5');
    expect(formatSelectionSummary(125.5, 252, 180)).toBe('2:05.5 / 3:00 max');
    expect(formatSelectionSummary(125.5, 252, null)).toBe('2:05.5 of 4:12.0');
  });
});

describe('trimmerLogic: device tier & Safari/WebKit detection', () => {
  it('caps iOS Safari, iPadOS desktop-class UA, desktop Safari, and mobile Android at 3:00 (180s)', () => {
    const ios = detectDeviceTier({
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
      platform: 'iPhone',
      maxTouchPoints: 5,
      viewportWidth: 375,
      coarsePointer: true,
    });
    expect(ios.isSafariOrWebKit).toBe(true);
    expect(ios.isMobileOrTouch).toBe(true);
    expect(ios.maxSelectionSec).toBe(MOBILE_SAFARI_MAX_SELECTION_SEC);

    const ipadDesktopUa = detectDeviceTier({
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15',
      platform: 'MacIntel',
      maxTouchPoints: 5,
      viewportWidth: 1024,
      coarsePointer: true,
    });
    expect(ipadDesktopUa.isSafariOrWebKit).toBe(true);
    expect(ipadDesktopUa.maxSelectionSec).toBe(180);

    const macSafari = detectDeviceTier({
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_4) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15',
      platform: 'MacIntel',
      maxTouchPoints: 0,
      viewportWidth: 1440,
      coarsePointer: false,
    });
    expect(macSafari.isSafariOrWebKit).toBe(true);
    expect(macSafari.isMobileOrTouch).toBe(false);
    expect(macSafari.maxSelectionSec).toBe(180);

    const androidChrome = detectDeviceTier({
      userAgent:
        'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
      platform: 'Linux armv8l',
      maxTouchPoints: 5,
      viewportWidth: 412,
      coarsePointer: true,
    });
    expect(androidChrome.isSafariOrWebKit).toBe(false);
    expect(androidChrome.isMobileOrTouch).toBe(true);
    expect(androidChrome.maxSelectionSec).toBe(180);
  });

  it('leaves capable desktop Chrome/Edge/Firefox uncapped (null)', () => {
    const winChrome = detectDeviceTier({
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
      platform: 'Win32',
      maxTouchPoints: 0,
      viewportWidth: 1440,
      coarsePointer: false,
    });
    expect(winChrome.isSafariOrWebKit).toBe(false);
    expect(winChrome.isMobileOrTouch).toBe(false);
    expect(winChrome.maxSelectionSec).toBeNull();

    const macFirefox = detectDeviceTier({
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 14.4; rv:128.0) Gecko/20100101 Firefox/128.0',
      platform: 'MacIntel',
      maxTouchPoints: 0,
      viewportWidth: 1440,
      coarsePointer: false,
    });
    expect(macFirefox.isSafariOrWebKit).toBe(false);
    expect(macFirefox.maxSelectionSec).toBeNull();
  });
});

describe('trimmerLogic: whole-song defaults, clamping, sliding, and A-B precedence', () => {
  it('defaults short files to full duration', () => {
    const res = computeInitialSelection({ durationSec: 32.4, maxCapSec: 180 });
    expect(res).toEqual({
      startSec: 0,
      endSec: 32.4,
      wasAutoFramed: false,
      usedPresetLoop: false,
    });
  });

  it('defaults > 60s files to whole song on Desktop and 3:00 cap on Mobile/Safari', () => {
    const desktop = computeInitialSelection({ durationSec: 252, maxCapSec: null });
    expect(desktop).toEqual({
      startSec: 0,
      endSec: 252,
      wasAutoFramed: false,
      usedPresetLoop: false,
    });

    const mobile = computeInitialSelection({ durationSec: 252, maxCapSec: 180 });
    expect(mobile).toEqual({
      startSec: 0,
      endSec: 180,
      wasAutoFramed: false,
      usedPresetLoop: false,
    });

    const mobileUnderCap = computeInitialSelection({ durationSec: 95.4, maxCapSec: 180 });
    expect(mobileUnderCap).toEqual({
      startSec: 0,
      endSec: 95.4,
      wasAutoFramed: false,
      usedPresetLoop: false,
    });
  });

  it('preserves active A-B loop handoff bounds and clamps against device cap', () => {
    const exact = computeInitialSelection({
      durationSec: 252,
      maxCapSec: null,
      initialStartSec: 42.5,
      initialEndSec: 88.2,
    });
    expect(exact).toEqual({
      startSec: 42.5,
      endSec: 88.2,
      wasAutoFramed: false,
      usedPresetLoop: true,
    });

    const capped = computeInitialSelection({
      durationSec: 300,
      maxCapSec: 180,
      initialStartSec: 10,
      initialEndSec: 250,
    });
    expect(capped).toEqual({
      startSec: 10,
      endSec: 190,
      wasAutoFramed: false,
      usedPresetLoop: true,
    });
  });

  it('enforces drag limits and commit clamping on Start / End updates', () => {
    // Dragging end past mobile 180s cap stops cleanly at start + 180
    expect(updateSelectionEnd({ startSec: 20, endSec: 50 }, 240, 300, 180, 'drag')).toEqual({
      startSec: 20,
      endSec: 200,
    });

    // Committing numeric End=240 shifts start forward to respect 180s cap
    expect(updateSelectionEnd({ startSec: 20, endSec: 50 }, 240, 300, 180, 'commit')).toEqual({
      startSec: 60,
      endSec: 240,
    });

    // Dragging start past end stops at end - 1.0s min span
    expect(updateSelectionStart({ startSec: 10, endSec: 25 }, 40, 100, null, 'drag')).toEqual({
      startSec: 24,
      endSec: 25,
    });

    // Committing numeric Start=40 when End=25 slides end forward preserving previous span (15s)
    expect(updateSelectionStart({ startSec: 10, endSec: 25 }, 40, 100, null, 'commit')).toEqual({
      startSec: 40,
      endSec: 55,
    });
  });

  it('slides window while preserving exact length and resets respecting cap', () => {
    expect(slideSelectionWindow({ startSec: 10, endSec: 40 }, 15, 100)).toEqual({
      startSec: 25,
      endSec: 55,
    });
    expect(slideSelectionWindow({ startSec: 80, endSec: 100 }, 25, 100)).toEqual({
      startSec: 80,
      endSec: 100,
    });
    expect(slideSelectionWindow({ startSec: 5, endSec: 25 }, -20, 100)).toEqual({
      startSec: 0,
      endSec: 20,
    });

    expect(resetSelectionWindow(252, null)).toEqual({ startSec: 0, endSec: 252 });
    expect(resetSelectionWindow(252, 180)).toEqual({ startSec: 0, endSec: 180 });
  });
});

describe('trimmerLogic: query parsing & URL builder', () => {
  it('parses fromSong, block, start, and end cleanly', () => {
    expect(
      parseAudioToTabQuery('?fromSong=song-123&block=blk-9&start=12.4&end=45.6'),
    ).toEqual({
      fromSongId: 'song-123',
      blockId: 'blk-9',
      startSec: 12.4,
      endSec: 45.6,
    });
  });

  it('ignores malformed or inverted start/end params while preserving song handoff', () => {
    expect(parseAudioToTabQuery('?fromSong=song-1&block=blk-2&start=30&end=10')).toEqual({
      fromSongId: 'song-1',
      blockId: 'blk-2',
      startSec: null,
      endSec: null,
    });
    expect(parseAudioToTabQuery('?fromSong=song-1&block=blk-2&start=abc&end=10')).toEqual({
      fromSongId: 'song-1',
      blockId: 'blk-2',
      startSec: null,
      endSec: null,
    });
    expect(parseAudioToTabQuery('')).toEqual({
      fromSongId: null,
      blockId: null,
      startSec: null,
      endSec: null,
    });
  });

  it('builds canonical song handoff URLs with optional active A-B loop', () => {
    expect(
      buildAudioToTabSongUrl({ songId: 'song-1', blockId: 'blk-2' }),
    ).toBe('/audio-to-tab?fromSong=song-1&block=blk-2');

    expect(
      buildAudioToTabSongUrl({
        songId: 'song-1',
        blockId: 'blk-2',
        startSec: 4.26,
        endSec: 18.94,
      }),
    ).toBe('/audio-to-tab?fromSong=song-1&block=blk-2&start=4.3&end=18.9');
  });
});
