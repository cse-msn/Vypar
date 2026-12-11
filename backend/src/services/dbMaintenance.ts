import mongoose from 'mongoose';
import { logger } from '../utils/logger';
// Import every model so each schema (and its indexes) is registered before we build them.
import '../models/Collection';
import '../models/Color';
import { Counter } from '../models/Counter';
import '../models/Customer';
import '../models/Discount';
import '../models/Draft';
import { Fabric, DEFAULT_FABRICS } from '../models/Fabric';
import '../models/Invoice';
import '../models/Order';
import '../models/Payment';
import '../models/Purchase';
import '../models/ShippingZone';
import '../models/ShopProfile';
import '../models/SizeGroup';
import '../models/StoreEvent';
import '../models/Supplier';
import '../models/User';
import { Product } from '../models/Product';

/**
 * Production keeps Mongoose `autoIndex` off (config/db.ts), so declared indexes (including the unique
 * SKU/barcode index, the unique order/invoice numbers and the StoreEvent TTL) are never built by
 * themselves. This builds any MISSING index for every model. It uses `createIndexes()`, which only
 * creates indexes and never drops one, so indexes added by hand in Atlas are left alone.
 *
 * Idempotent and cheap once the indexes exist, so it runs on every production boot (in the background,
 * after the server is listening) and can also be run on demand: `npm run db:maintain -w backend`.
 */
export async function ensureIndexes(): Promise<void> {
  for (const name of mongoose.modelNames()) {
    try {
      await mongoose.model(name).createIndexes();
    } catch (err) {
      // e.g. a unique index can't build because duplicate data already exists — log it loudly, keep going.
      logger.error(`Index build failed for ${name}: ${err instanceof Error ? err.message : err}`);
    }
  }
}

/** Old category name, before it was shortened in the product form. */
export const LEGACY_KIDS_UNISEX_CATEGORY = 'Kids ( Boys & Girls - Common - Unisex )';

/** One-off data fixes. Each must be idempotent (safe to run on every boot). */
export async function runDataMigrations(): Promise<void> {
  // Older soft-deletes set only `active:false` while leaving status 'active'. The Product pre-validate
  // hook derives `active` from `status`, so the next edit would silently re-publish those products.
  // Archive them so status and active agree.
  const res = await Product.updateMany({ active: false, status: 'active' }, { $set: { status: 'archived' } });
  if (res.modifiedCount) logger.info(`Migration: archived ${res.modifiedCount} soft-deleted product(s)`);

  // Category renamed in the product form; move existing products to the new name (invoices keep their
  // snapshot). Raw updateMany: no document middleware needed for a plain string change.
  const renamed = await Product.updateMany(
    { category: LEGACY_KIDS_UNISEX_CATEGORY },
    { $set: { category: 'Kids Unisex' } },
  );
  if (renamed.modifiedCount) logger.info(`Migration: renamed category on ${renamed.modifiedCount} product(s) to "Kids Unisex"`);

  // Starter fabric list — seeded exactly once (a marker in Counter), so fabrics the owner later deletes
  // don't come back on the next boot.
  const marker = await Counter.findOneAndUpdate({ _id: 'seed:fabrics' }, { $setOnInsert: { seq: 1 } }, { upsert: true });
  if (!marker) {
    for (const name of DEFAULT_FABRICS) await Fabric.updateOne({ name }, { $setOnInsert: { name } }, { upsert: true });
    logger.info(`Migration: seeded ${DEFAULT_FABRICS.length} fabrics`);
  }
}

/**
 * Design numbers shared by more than one product. Saved before the unique index existed in production;
 * while any remain, that index can't be built. Logged so they can be renamed by hand (never auto-fixed:
 * printed tags and bills carry the design number).
 */
export async function findDuplicateDesignNumbers(): Promise<{ designNumber: string; products: string[] }[]> {
  const rows = await Product.aggregate<{ _id: string; names: string[]; count: number }>([
    { $group: { _id: { $toUpper: { $trim: { input: '$designNumber' } } }, names: { $push: '$name' }, count: { $sum: 1 } } },
    { $match: { count: { $gt: 1 } } },
    { $sort: { _id: 1 } },
  ]);
  return rows.map((r) => ({ designNumber: r._id, products: r.names }));
}

export async function runDbMaintenance(): Promise<void> {
  const started = Date.now();
  const dupes = await findDuplicateDesignNumbers().catch(() => []);
  for (const d of dupes) {
    logger.warn(`Duplicate design number ${d.designNumber} used by ${d.products.length} products: ${d.products.join(' | ')}`);
  }
  await ensureIndexes();
  await runDataMigrations();
  logger.info(`DB maintenance finished in ${Date.now() - started} ms`);
}
