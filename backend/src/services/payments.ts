import { Types } from 'mongoose';
import { Invoice } from '../models/Invoice';
import { Customer } from '../models/Customer';
import { Payment, type PaymentDoc } from '../models/Payment';
import { nextSequence, formatNumber } from '../models/Counter';
import { ApiError } from '../utils/ApiError';
import { round2 } from '../utils/money';
import { logger } from '../utils/logger';
import type { PaymentMethod } from '../constants';

export interface RecordPaymentInput {
  customerId: string | Types.ObjectId;
  amount: number;
  method?: PaymentMethod;
  date?: Date;
  notes?: string;
  /** Apply to this invoice first; remaining amount spills over to oldest open invoices. */
  invoiceId?: string | Types.ObjectId;
  createdBy?: string;
}

/** Aggregation-pipeline stages that recompute balance + paymentStatus from total/amountPaid. */
const RECOMPUTE_STAGES = [
  { $set: { balance: { $round: [{ $subtract: ['$total', '$amountPaid'] }, 2] } } },
  {
    $set: {
      paymentStatus: {
        $cond: [{ $lte: ['$balance', 0] }, 'paid', { $cond: [{ $gt: ['$amountPaid', 0] }, 'partial', 'unpaid'] }],
      },
    },
  },
];

/**
 * Apply up to `want` to one invoice atomically (compare-and-set on amountPaid, so two concurrent
 * receipts can never both settle the same balance). Returns the amount actually applied.
 */
async function applyToInvoice(invoiceId: Types.ObjectId, want: number): Promise<number> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const inv = await Invoice.findOne({ _id: invoiceId, status: 'confirmed' }, { amountPaid: 1, balance: 1 }).lean();
    if (!inv || inv.balance <= 0) return 0;
    const applied = round2(Math.min(want, inv.balance));
    const res = await Invoice.updateOne({ _id: invoiceId, status: 'confirmed', amountPaid: inv.amountPaid }, [
      { $set: { amountPaid: { $round: [{ $add: ['$amountPaid', applied] }, 2] } } },
      ...RECOMPUTE_STAGES,
    ]);
    if (res.modifiedCount === 1) return applied;
  }
  throw ApiError.conflict('This invoice is being updated by another request. Please try again.');
}

/** Undo an allocation made by applyToInvoice (used for compensation). */
async function unapplyFromInvoice(invoiceId: Types.ObjectId, amount: number): Promise<void> {
  await Invoice.updateOne({ _id: invoiceId }, [
    { $set: { amountPaid: { $max: [0, { $round: [{ $subtract: ['$amountPaid', amount] }, 2] }] } } },
    ...RECOMPUTE_STAGES,
  ]);
}

/**
 * Record a customer receipt and allocate it across their open invoices (the given one
 * first, then oldest-first). Keeps Σ(invoice.balance) == customer.balance so reports
 * stay internally consistent. Any excess becomes customer credit (negative balance).
 *
 * No transactions: each invoice allocation is an atomic compare-and-set, balances move with $inc,
 * and if any later step fails every allocation already made is reversed.
 */
export async function recordPayment(input: RecordPaymentInput): Promise<PaymentDoc> {
  const amount = round2(input.amount);
  if (amount <= 0) throw ApiError.badRequest('Payment amount must be greater than zero');

  const customer = await Customer.findById(input.customerId, { _id: 1 }).lean();
  if (!customer) throw ApiError.notFound('Customer not found');

  // Build the ordered list of invoices to settle.
  const open = await Invoice.find({ customer: customer._id, status: 'confirmed', balance: { $gt: 0 } }, { _id: 1 })
    .sort({ date: 1, createdAt: 1 })
    .lean();
  let ordered = open.map((i) => i._id as Types.ObjectId);
  if (input.invoiceId) {
    const target = await Invoice.findOne({ _id: input.invoiceId, customer: customer._id }, { _id: 1 }).lean();
    if (!target) throw ApiError.notFound('Invoice not found for this customer');
    const targetId = target._id as Types.ObjectId;
    ordered = [targetId, ...ordered.filter((id) => String(id) !== String(targetId))];
  }

  const allocations: { id: Types.ObjectId; applied: number }[] = [];
  let customerMoved = false;
  try {
    let remaining = amount;
    for (const id of ordered) {
      if (remaining <= 0) break;
      const applied = await applyToInvoice(id, remaining);
      if (applied > 0) {
        allocations.push({ id, applied });
        remaining = round2(remaining - applied);
      }
    }
    const firstApplied: Types.ObjectId | undefined = input.invoiceId
      ? new Types.ObjectId(String(input.invoiceId))
      : allocations[0]?.id;

    await Customer.updateOne({ _id: customer._id }, { $inc: { balance: -amount } });
    customerMoved = true;

    const seq = await nextSequence('payment');
    return await Payment.create({
      paymentNumber: formatNumber('PAY', seq),
      customer: customer._id,
      invoice: firstApplied,
      amount,
      method: input.method ?? 'cash',
      date: input.date ?? new Date(),
      notes: input.notes,
      createdBy: input.createdBy ? new Types.ObjectId(input.createdBy) : undefined,
    });
  } catch (err) {
    // Compensate so a failed receipt leaves no partial allocation or balance change behind.
    for (const a of allocations) {
      await unapplyFromInvoice(a.id, a.applied).catch((e) =>
        logger.error(`Payment rollback (invoice ${a.id}) failed: ${e}`),
      );
    }
    if (customerMoved) {
      await Customer.updateOne({ _id: customer._id }, { $inc: { balance: amount } }).catch((e) =>
        logger.error(`Payment rollback (customer ${customer._id}) failed: ${e}`),
      );
    }
    throw err;
  }
}
