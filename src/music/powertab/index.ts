import { parsePowerTabV17 } from './reader';
import { convertPowerTabDocumentToMusicXml } from './toMusicXml';
import type { PowerTabConvertResult } from './types';

export type {
  PowerTabConvertResult,
  PowerTabDocument,
  PowerTabHeader,
  PowerTabParseResult,
} from './types';
export { PTB_MAGIC, PTB_VERSION_1_7 } from './types';
export { hasPowerTabMagic, parsePowerTabV17 } from './reader';
export { convertPowerTabDocumentToMusicXml } from './toMusicXml';

export function isPowerTabFileName(fileName: string): boolean {
  return fileName.trim().toLowerCase().endsWith('.ptb');
}

/**
 * Lazily converts a PowerTab v1.7 (.ptb) binary payload into multi-track MusicXML
 * ready for the interactive score engine and headless score harvester.
 */
export function convertPowerTabToMusicXml(data: Uint8Array): PowerTabConvertResult {
  const parsed = parsePowerTabV17(data);
  if (!parsed.ok) {
    return parsed;
  }

  const musicXml = convertPowerTabDocumentToMusicXml(parsed.document);
  const musicXmlBytes = new TextEncoder().encode(musicXml);
  return {
    ok: true,
    musicXml,
    musicXmlBytes,
    header: parsed.document.header,
  };
}
