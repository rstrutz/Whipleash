import { extractLowerExtension } from '../db/media';

export const COVER_MAX_BYTES = 30 * 1024; // 30,720 bytes

export const ACCEPTED_COVER_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
]);

export const ACCEPTED_COVER_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif']);

export const COVER_PASS_1_SIZE = 192;
export const COVER_PASS_1_QUALITIES = [0.8, 0.65, 0.5, 0.35] as const;
export const COVER_PASS_2_SIZE = 144;
export const COVER_PASS_2_QUALITIES = [0.65, 0.5, 0.35] as const;

export interface ProcessedCoverImage {
  data: ArrayBuffer;
  mimeType: 'image/webp' | 'image/jpeg';
  size: number;
  fileName: string;
}

export interface DecodedCoverSource {
  width: number;
  height: number;
  source: CanvasImageSource;
  cleanup: () => void;
}

export interface CoverImagePipelineDeps {
  decodeImage?: (file: File) => Promise<DecodedCoverSource>;
  encodeAtSize?: (
    decoded: DecodedCoverSource,
    targetSize: number,
    mimeType: 'image/webp' | 'image/jpeg',
    quality: number,
  ) => Promise<Blob | null>;
}

export function isAcceptedCoverFile(file: File): boolean {
  const mime = (file.type || '').trim().toLowerCase();
  if (mime) {
    return ACCEPTED_COVER_MIMES.has(mime);
  }
  const ext = extractLowerExtension(file.name);
  return ACCEPTED_COVER_EXTENSIONS.has(ext);
}

async function defaultDecodeImage(file: File): Promise<DecodedCoverSource> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, {
        imageOrientation: 'from-image',
      });
      return {
        width: bitmap.width,
        height: bitmap.height,
        source: bitmap,
        cleanup: () => {
          try {
            bitmap.close();
          } catch {
            // Ignore close errors
          }
        },
      };
    } catch {
      // Fallback to HTMLImageElement below
    }
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode image file.'));
      el.src = objectUrl;
    });
    return {
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      source: img,
      cleanup: () => {
        URL.revokeObjectURL(objectUrl);
      },
    };
  } catch (err) {
    URL.revokeObjectURL(objectUrl);
    throw err;
  }
}

async function defaultEncodeAtSize(
  decoded: DecodedCoverSource,
  targetSize: number,
  mimeType: 'image/webp' | 'image/jpeg',
  quality: number,
): Promise<Blob | null> {
  if (typeof document === 'undefined') {
    throw new Error('Canvas image processing is unavailable in this environment.');
  }

  const canvas = document.createElement('canvas');
  canvas.width = targetSize;
  canvas.height = targetSize;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not initialize 2D canvas context for cover art.');
  }

  const side = Math.min(decoded.width, decoded.height);
  const sx = Math.floor((decoded.width - side) / 2);
  const sy = Math.floor((decoded.height - side) / 2);

  // Fill dark neutral backdrop for transparent PNGs when falling back to JPEG
  if (mimeType === 'image/jpeg') {
    ctx.fillStyle = '#09090b';
    ctx.fillRect(0, 0, targetSize, targetSize);
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(decoded.source, sx, sy, side, side, 0, 0, targetSize, targetSize);

  return await new Promise<Blob | null>((resolve) => {
    canvas.toBlob((blob) => resolve(blob), mimeType, quality);
  });
}

async function blobToArrayBuffer(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === 'function') {
    return await blob.arrayBuffer();
  }
  return await new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read cover blob.'));
    reader.readAsArrayBuffer(blob);
  });
}

/**
 * Mandatory <= 30 KB Safari-safe Cover Art pipeline:
 * 1. Validates accepted image types (JPEG, PNG, WebP, GIF) — rejects unsupported formats (e.g. HEIC).
 * 2. Decodes upright via createImageBitmap({ imageOrientation: 'from-image' }) with HTMLImageElement fallback.
 * 3. Center-crops 1:1 square at 192×192 (step-down [0.80, 0.65, 0.50, 0.35]), then 144×144 ([0.65, 0.50, 0.35]).
 * 4. Safari-safe adaptive encoding: uses WebP ONLY if blob.type === 'image/webp'; otherwise encodes JPEG.
 */
export async function processSongCoverImage(
  file: File,
  deps: CoverImagePipelineDeps = {},
): Promise<ProcessedCoverImage> {
  if (!isAcceptedCoverFile(file)) {
    throw new Error(
      'Unsupported cover image format. Please choose a JPG, PNG, WebP, or GIF image.',
    );
  }

  const decodeImage = deps.decodeImage ?? defaultDecodeImage;
  const encodeAtSize = deps.encodeAtSize ?? defaultEncodeAtSize;

  const decoded = await decodeImage(file);
  try {
    if (!Number.isFinite(decoded.width) || !Number.isFinite(decoded.height) || decoded.width <= 0 || decoded.height <= 0) {
      throw new Error('Cover image has invalid dimensions.');
    }

    let preferWebp = true;

    const tryPass = async (
      targetSize: number,
      qualities: readonly number[],
    ): Promise<ProcessedCoverImage | null> => {
      if (preferWebp) {
        for (let i = 0; i < qualities.length; i += 1) {
          const q = qualities[i];
          const blob = await encodeAtSize(decoded, targetSize, 'image/webp', q);
          // Detect Safari's silent PNG fallback when canvas.toBlob('image/webp') is unsupported
          if (!blob || blob.type.toLowerCase() !== 'image/webp') {
            preferWebp = false;
            break;
          }
          if (blob.size <= COVER_MAX_BYTES) {
            const data = await blobToArrayBuffer(blob);
            return {
              data,
              mimeType: 'image/webp',
              size: data.byteLength,
              fileName: 'cover.webp',
            };
          }
        }
      }

      if (!preferWebp) {
        for (const q of qualities) {
          const blob = await encodeAtSize(decoded, targetSize, 'image/jpeg', q);
          if (!blob) continue;
          if (blob.size <= COVER_MAX_BYTES) {
            const data = await blobToArrayBuffer(blob);
            return {
              data,
              mimeType: 'image/jpeg',
              size: data.byteLength,
              fileName: 'cover.jpg',
            };
          }
        }
      }

      return null;
    };

    const pass1 = await tryPass(COVER_PASS_1_SIZE, COVER_PASS_1_QUALITIES);
    if (pass1) return pass1;

    const pass2 = await tryPass(COVER_PASS_2_SIZE, COVER_PASS_2_QUALITIES);
    if (pass2) return pass2;

    throw new Error(
      'Cover image could not be compressed under 30 KB. Please choose a simpler or smaller image.',
    );
  } finally {
    decoded.cleanup();
  }
}
