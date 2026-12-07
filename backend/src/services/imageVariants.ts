import sharp from 'sharp';
import { getStorage } from './storage';
import { logger } from '../utils/logger';

/**
 * Resized WebP variants of product photos, generated on first request and then cached in object
 * storage next to the original (`media/w<width>/<name>.webp`). Storefront grids ask for `?w=480`
 * instead of downloading the ~2 MB original; existing photos benefit without any backfill.
 *
 * Widths are whitelisted so the endpoint can't be abused to generate unbounded variants, and work is
 * serialised (one resize at a time) to keep memory flat on a small instance.
 */
export const VARIANT_WIDTHS = [320, 480, 800, 1200] as const;
export type VariantWidth = (typeof VARIANT_WIDTHS)[number];

const RESIZABLE_EXT = /\.(jpe?g|png|webp|avif|tiff?)$/i;

sharp.cache(false);
sharp.concurrency(1);

export function parseVariantWidth(raw: unknown): VariantWidth | undefined {
  const n = Number(raw);
  return (VARIANT_WIDTHS as readonly number[]).includes(n) ? (n as VariantWidth) : undefined;
}

export function isResizable(file: string): boolean {
  return RESIZABLE_EXT.test(file);
}

export const variantKey = (file: string, width: VariantWidth) =>
  `media/w${width}/${file.replace(/\.[^.]+$/, '')}.webp`;

// Serialise resizes and collapse concurrent requests for the same variant into one job.
let queue: Promise<unknown> = Promise.resolve();
const inFlight = new Map<string, Promise<string>>();

/** Ensure the variant exists in storage and return its key. */
export function ensureVariant(file: string, width: VariantWidth): Promise<string> {
  const key = variantKey(file, width);
  const existing = inFlight.get(key);
  if (existing) return existing;

  const job = (async () => {
    const storage = getStorage();
    if (await storage.exists(key)) return key;
    const run = queue.then(async () => {
      const original = await storage.getBuffer(`media/${file}`);
      const out = await sharp(original, { failOn: 'none' })
        .rotate() // honour EXIF orientation
        .resize({ width, withoutEnlargement: true })
        .webp({ quality: 78 })
        .toBuffer();
      await storage.put(key, out, 'image/webp');
      logger.info(`Generated ${key} (${Math.round(original.length / 1024)} KB → ${Math.round(out.length / 1024)} KB)`);
    });
    queue = run.catch(() => undefined);
    await run;
    return key;
  })().finally(() => inFlight.delete(key));

  inFlight.set(key, job);
  return job;
}
