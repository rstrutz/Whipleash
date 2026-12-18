import type * as AlphaTabTypes from '@coderline/alphatab/core';
import type { AlphaTabModule } from '../utils/alphaTabLoader';

const SANS_FONT_FAMILIES = [
  'Inter',
  '-apple-system',
  'BlinkMacSystemFont',
  'Segoe UI',
  'Roboto',
  'sans-serif',
];

function isSerifFont(font: AlphaTabTypes.model.Font | undefined): boolean {
  if (!font || !Array.isArray(font.families)) return false;
  return font.families.some((family) => /georgia|^serif$/i.test(family.trim()));
}

/**
 * Applies high-contrast Dark Studio / Outdoor Light colors and clean sans-serif
 * typography across alphaTab's rendering resources for Audio to Tab previews.
 */
export function applyTranscribeEngraverTheme(
  engine: AlphaTabModule,
  settings: AlphaTabTypes.Settings,
  theme: 'dark' | 'light',
): void {
  const Color = engine.model.Color;
  const Font = engine.model.Font;
  const res = settings.display.resources;

  if (theme === 'dark') {
    res.mainGlyphColor = Color.fromJson('#F4F4F5') ?? res.mainGlyphColor;
    res.secondaryGlyphColor = Color.fromJson('#A1A1AA') ?? res.secondaryGlyphColor;
    res.staffLineColor = Color.fromJson('#52525B') ?? res.staffLineColor;
    res.barSeparatorColor = Color.fromJson('#A1A1AA') ?? res.barSeparatorColor;
    res.scoreInfoColor = Color.fromJson('#F4F4F5') ?? res.scoreInfoColor;
    res.barNumberColor = Color.fromJson('#F59E0B') ?? res.barNumberColor;
  } else {
    res.mainGlyphColor = Color.fromJson('#09090B') ?? res.mainGlyphColor;
    res.secondaryGlyphColor = Color.fromJson('#3F3F46') ?? res.secondaryGlyphColor;
    res.staffLineColor = Color.fromJson('#A1A1AA') ?? res.staffLineColor;
    res.barSeparatorColor = Color.fromJson('#52525B') ?? res.barSeparatorColor;
    res.scoreInfoColor = Color.fromJson('#09090B') ?? res.scoreInfoColor;
    res.barNumberColor = Color.fromJson('#92400E') ?? res.barNumberColor;
  }

  if (typeof Font?.withFamilyList === 'function') {
    if (res.elementFonts && typeof res.elementFonts.entries === 'function') {
      for (const [elementKey, font] of res.elementFonts.entries()) {
        if (isSerifFont(font)) {
          res.elementFonts.set(
            elementKey,
            Font.withFamilyList(SANS_FONT_FAMILIES, font.size, font.style, font.weight),
          );
        }
      }
    }

    if (res.titleFont) {
      res.titleFont = Font.withFamilyList(
        SANS_FONT_FAMILIES,
        Math.min(res.titleFont.size, 20),
        res.titleFont.style,
        res.titleFont.weight,
      );
    }

    if (isSerifFont(res.effectFont)) {
      res.effectFont = Font.withFamilyList(
        SANS_FONT_FAMILIES,
        res.effectFont.size,
        res.effectFont.style,
        res.effectFont.weight,
      );
    }
  }
}
