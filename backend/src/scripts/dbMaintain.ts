/**
 * Build any missing MongoDB indexes and run idempotent data migrations against MONGODB_URI.
 * Production also does this automatically on boot (see src/index.ts). Usage:
 *   npm run db:maintain -w backend
 */
import { connectDB, disconnectDB } from '../config/db';
import { runDbMaintenance } from '../services/dbMaintenance';
import { logger } from '../utils/logger';

connectDB()
  .then(runDbMaintenance)
  .then(disconnectDB)
  .then(() => process.exit(0))
  .catch((err) => {
    logger.error('db:maintain failed', err);
    process.exit(1);
  });
