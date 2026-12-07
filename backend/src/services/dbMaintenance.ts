import mongoose from 'mongoose';
import { logger } from '../utils/logger';
// Import every model so each schema (and its indexes) is registered before we build them.
import '../models/Collection';
import '../models/Color';
import '../models/Counter';
import '../models/Customer';
import '../models/Discount';
import '../models/Draft';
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

/** One-off data fixes. Each must be idempotent (safe to run on every boot). */
export async function runDataMigrations(): Promise<void> {
  // Older soft-deletes set only `active:false` while leaving status 'active'. The Product pre-validate
  // hook derives `active` from `status`, so the next edit would silently re-publish those products.
  // Archive them so status and active agree.
  const res = await Product.updateMany({ active: false, status: 'active' }, { $set: { status: 'archived' } });
  if (res.modifiedCount) logger.info(`Migration: archived ${res.modifiedCount} soft-deleted product(s)`);
}

export async function runDbMaintenance(): Promise<void> {
  const started = Date.now();
  await ensureIndexes();
  await runDataMigrations();
  logger.info(`DB maintenance finished in ${Date.now() - started} ms`);
}
