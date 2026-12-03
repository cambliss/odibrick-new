/**
 * Shared photograph upload validation & lightweight browser-side compression
 * (Phase 8G.3A.1 — FINDING-2).
 *
 * - Partner onboarding mode (`PARTNER_ONBOARDING`): 4 MiB (4,194,304 bytes) max per
 *   photograph, staying safely below Netlify Functions' 6 MiB base64 event payload limit.
 * - FULL mode: preserves the existing 10 MiB (10,485,760 bytes) limit unchanged.
 */

export const PARTNER_MAX_PHOTO_BYTES = 4 * 1024 * 1024; // 4 MiB
export const FULL_MAX_PHOTO_BYTES = 10 * 1024 * 1024; // 10 MiB
export const MAX_RAW_COMPRESS_INPUT_BYTES = 25 * 1024 * 1024; // 25 MiB browser memory guard
export const MAX_DECODED_DIMENSION_PX = 8192;
export const MAX_DECODED_PIXELS = 40_000_000; // 40 MP decompression-bomb guard

export const ALLOWED_PHOTO_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.jfif',
  '.jfi',
  '.jpe',
  '.png',
  '.webp',
  '.heic',
  '.heif',
  '.avif',
]);

export const ALLOWED_PHOTO_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
  'image/avif',
]);

const COMPRESSIBLE_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

export function getPhotoUploadLimitBytes(partnerMode: boolean): number {
  return partnerMode ? PARTNER_MAX_PHOTO_BYTES : FULL_MAX_PHOTO_BYTES;
}

export function getPhotoUploadLimitLabel(partnerMode: boolean): string {
  return partnerMode ? '4 MB' : '10 MB';
}

export function validatePhotoFileFormat(file: { name: string; type?: string }): string | null {
  const parts = file.name.split('.');
  const ext = parts.length > 1 ? '.' + parts[parts.length - 1].toLowerCase() : '';
  if (!ALLOWED_PHOTO_EXTENSIONS.has(ext) || (file.type && !ALLOWED_PHOTO_MIME_TYPES.has(file.type))) {
    return `${file.name} cannot be uploaded. Supported formats are JPG, JPEG, JFIF, PNG, WebP, HEIC, HEIF and AVIF.`;
  }
  return null;
}

export function computeScaledDimensions(
  width: number,
  height: number,
  maxEdge: number,
): { width: number; height: number } {
  if (width <= 0 || height <= 0) return { width: 1, height: 1 };
  const longest = Math.max(width, height);
  if (longest <= maxEdge) return { width, height };
  const scale = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

function replaceExtension(fileName: string, newExt: string): string {
  const idx = fileName.lastIndexOf('.');
  const stem = idx > 0 ? fileName.slice(0, idx) : fileName;
  return `${stem}${newExt}`;
}

async function decodeImageDimensionsAndSource(
  file: File,
): Promise<{ width: number; height: number; draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void; cleanup: () => void }> {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(file);
    return {
      width: bitmap.width,
      height: bitmap.height,
      draw: (ctx, w, h) => ctx.drawImage(bitmap, 0, 0, w, h),
      cleanup: () => bitmap.close(),
    };
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode image.'));
      el.src = url;
    });
    return {
      width: img.naturalWidth,
      height: img.naturalHeight,
      draw: (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h),
      cleanup: () => URL.revokeObjectURL(url),
    };
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }
}

function canvasToBlob(canvas: HTMLCanvasElement, mimeType: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), mimeType, quality);
  });
}

export type PreparePhotoResult =
  | { ok: true; file: File; compressed: boolean }
  | { ok: false; error: string };

/**
 * Validates and (in partner mode, when > 4 MiB) compresses supported raster photographs
 * client-side while preserving aspect ratio, valid MIME/extension, and browser memory safety.
 */
export async function preparePhotoForUpload(
  file: File,
  options: { partnerMode: boolean },
): Promise<PreparePhotoResult> {
  const formatErr = validatePhotoFileFormat(file);
  if (formatErr) return { ok: false, error: formatErr };

  const limitBytes = getPhotoUploadLimitBytes(options.partnerMode);
  const limitLabel = getPhotoUploadLimitLabel(options.partnerMode);

  if (file.size <= limitBytes) {
    return { ok: true, file, compressed: false };
  }

  if (!options.partnerMode) {
    return { ok: false, error: `${file.name} exceeds the ${limitLabel} limit.` };
  }

  if (file.size > MAX_RAW_COMPRESS_INPUT_BYTES) {
    return {
      ok: false,
      error: `${file.name} is too large to process in the browser (max 25 MB before compression). Please resize it below ${limitLabel} and try again.`,
    };
  }

  const effectiveMime = file.type || (file.name.toLowerCase().endsWith('.png') ? 'image/png' : file.name.toLowerCase().endsWith('.webp') ? 'image/webp' : 'image/jpeg');
  if (!COMPRESSIBLE_MIME_TYPES.has(effectiveMime) || typeof document === 'undefined') {
    return {
      ok: false,
      error: `${file.name} exceeds the ${limitLabel} limit and cannot be compressed automatically in this browser. Please resize or convert it to a JPG under ${limitLabel}.`,
    };
  }

  let decoded: Awaited<ReturnType<typeof decodeImageDimensionsAndSource>> | null = null;
  try {
    decoded = await decodeImageDimensionsAndSource(file);
    if (
      decoded.width > MAX_DECODED_DIMENSION_PX ||
      decoded.height > MAX_DECODED_DIMENSION_PX ||
      decoded.width * decoded.height > MAX_DECODED_PIXELS
    ) {
      return {
        ok: false,
        error: `${file.name} dimensions (${decoded.width}×${decoded.height}) exceed the maximum supported resolution. Please resize it below ${limitLabel}.`,
      };
    }

    const outMime = effectiveMime === 'image/webp' ? 'image/webp' : 'image/jpeg';
    const outExt = outMime === 'image/webp' ? '.webp' : '.jpg';
    const attempts: Array<{ maxEdge: number; quality: number }> = [
      { maxEdge: 2400, quality: 0.86 },
      { maxEdge: 2000, quality: 0.78 },
      { maxEdge: 1600, quality: 0.68 },
    ];

    for (const attempt of attempts) {
      const dims = computeScaledDimensions(decoded.width, decoded.height, attempt.maxEdge);
      const canvas = document.createElement('canvas');
      canvas.width = dims.width;
      canvas.height = dims.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) break;
      decoded.draw(ctx, dims.width, dims.height);
      const blob = await canvasToBlob(canvas, outMime, attempt.quality);
      canvas.width = 0;
      canvas.height = 0;
      if (blob && blob.size > 0 && blob.size <= limitBytes) {
        const compressedFile = new File([blob], replaceExtension(file.name, outExt), {
          type: outMime,
          lastModified: file.lastModified,
        });
        return { ok: true, file: compressedFile, compressed: true };
      }
    }

    return {
      ok: false,
      error: `${file.name} could not be compressed under ${limitLabel}. Please resize the photograph and try again.`,
    };
  } catch {
    return {
      ok: false,
      error: `Could not optimize ${file.name} in the browser. Please upload a valid photograph under ${limitLabel}.`,
    };
  } finally {
    decoded?.cleanup();
  }
}

export function formatUploadErrorMessage(
  err: unknown,
  fileName: string,
  partnerMode: boolean,
): string {
  const status = typeof (err as any)?.status === 'number' ? (err as any).status : null;
  const limitLabel = getPhotoUploadLimitLabel(partnerMode);
  if (status === 413) {
    return `${fileName} is too large for upload (maximum ${limitLabel}). Please resize or compress the photograph and try again.`;
  }
  if (status === 503 || status === 504) {
    return `Upload service is temporarily waking up or busy while uploading ${fileName}. Please wait a moment and try again.`;
  }
  if (err && typeof (err as any).message === 'string' && (err as any).message.trim()) {
    return (err as any).message;
  }
  return `Failed to upload ${fileName}. Please check your connection and try again.`;
}
