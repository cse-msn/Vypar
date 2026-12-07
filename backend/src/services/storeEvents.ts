import { Types } from 'mongoose';
import { StoreEvent } from '../models/StoreEvent';

const STITCH_WINDOW_DAYS = 30;

/**
 * Link a visitor's earlier anonymous journey to their customer record once they
 * sign up / log in. Only events not already tied to a customer are backfilled.
 */
export async function stitchAnonymousEvents(anonymousId: string | undefined, customerId: string): Promise<void> {
  if (!anonymousId) return;
  // Only recent, still-anonymous events are claimed. The anonymousId is client-supplied, so bounding
  // the window limits how much history a guessed/replayed id could attach to someone else's account.
  const since = new Date(Date.now() - STITCH_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  await StoreEvent.updateMany(
    { anonymousId, customer: { $exists: false }, createdAt: { $gte: since } },
    { $set: { customer: new Types.ObjectId(customerId) } },
  );
}
