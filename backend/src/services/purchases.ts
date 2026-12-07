import { Purchase, type PurchaseDoc } from '../models/Purchase';
import { Product } from '../models/Product';
import { Supplier } from '../models/Supplier';
import { nextSequence, formatNumber } from '../models/Counter';
import { addStock, removeStockSafe, type StockInLine, type StockLine } from './stock';
import { ApiError } from '../utils/ApiError';
import { round2, clamp } from '../utils/money';
import { logger } from '../utils/logger';

export interface PurchaseLineInput {
  productId: string;
  variantId: string;
  quantity: number;
  costPrice: number;
}

export interface CreatePurchaseInput {
  supplierId: string;
  supplierBillNo?: string;
  date?: Date;
  items: PurchaseLineInput[];
  discount?: number;
  tax?: number;
  amountPaid?: number;
  notes?: string;
}

export async function createPurchase(
  input: CreatePurchaseInput,
  user?: { id: string },
): Promise<PurchaseDoc> {
  if (!input.items?.length) throw ApiError.badRequest('A purchase needs at least one item');

  const supplier = await Supplier.findById(input.supplierId);
  if (!supplier) throw ApiError.notFound('Supplier not found');

  const productIds = [...new Set(input.items.map((i) => i.productId))];
  const products = await Product.find({ _id: { $in: productIds } });
  const byId = new Map(products.map((p) => [String(p._id), p]));

  const items: PurchaseDoc['items'] = [];
  const stockIn: StockInLine[] = [];
  for (const line of input.items) {
    if (!line.quantity || line.quantity < 1) throw ApiError.badRequest('Quantity must be at least 1');
    const product = byId.get(line.productId);
    if (!product) throw ApiError.badRequest(`Product not found: ${line.productId}`);
    const variant = product.variants.id(line.variantId);
    if (!variant) throw ApiError.badRequest(`Variant not found in design ${product.designNumber}`);
    const costPrice = round2(line.costPrice);
    items.push({
      product: product._id,
      variantId: variant._id,
      designNumber: product.designNumber,
      productName: product.name,
      color: variant.color,
      size: variant.size,
      quantity: line.quantity,
      costPrice,
      amount: round2(costPrice * line.quantity),
    });
    stockIn.push({ productId: String(product._id), variantId: String(variant._id), quantity: line.quantity, costPrice });
  }

  const subtotal = round2(items.reduce((s, i) => s + i.amount, 0));
  const discount = clamp(round2(input.discount ?? 0), 0, subtotal);
  const tax = round2(input.tax ?? 0);
  const total = round2(subtotal - discount + tax);
  const amountPaid = clamp(round2(input.amountPaid ?? 0), 0, total);
  const balance = round2(total - amountPaid);

  // Receiving goods increases stock and refreshes each variant's latest cost.
  await addStock(stockIn);

  let purchase: PurchaseDoc | undefined;
  try {
    const seq = await nextSequence('purchase');
    purchase = await Purchase.create({
      purchaseNumber: formatNumber('PUR', seq),
      supplier: supplier._id,
      supplierBillNo: input.supplierBillNo,
      date: input.date ?? new Date(),
      items,
      subtotal,
      discount,
      tax,
      total,
      amountPaid,
      balance,
      status: 'received',
      notes: input.notes,
      createdBy: user?.id,
    });
    // Atomic $inc — a read-modify-save here could lose a concurrent change to the same supplier.
    await Supplier.updateOne({ _id: supplier._id }, { $inc: { balance } });
    return purchase;
  } catch (err) {
    // Compensate everything applied so far, so a failed save leaves no half-recorded purchase.
    await removeStockSafe(stockIn).catch((e) => logger.error(`Purchase rollback: stock removal failed: ${e}`));
    if (purchase) await Purchase.deleteOne({ _id: purchase._id }).catch(() => undefined);
    throw err;
  }
}

/**
 * Edit an existing (non-cancelled) purchase. Stock is reconciled by the NET change per
 * variant — increases add stock, decreases remove it safely (refused if the reduction
 * would push a variant negative, e.g. those goods were already sold). The supplier's
 * payable balance is adjusted by the difference, moving it between suppliers if changed.
 * The purchaseNumber and status are preserved.
 */
export async function updatePurchase(
  purchaseId: string,
  input: CreatePurchaseInput,
  _user?: { id: string },
): Promise<PurchaseDoc> {
  if (!input.items?.length) throw ApiError.badRequest('A purchase needs at least one item');

  const purchase = await Purchase.findById(purchaseId);
  if (!purchase) throw ApiError.notFound('Purchase not found');
  if (purchase.status === 'cancelled') throw ApiError.badRequest('A cancelled purchase cannot be edited');

  const newSupplier = await Supplier.findById(input.supplierId);
  if (!newSupplier) throw ApiError.notFound('Supplier not found');

  // Build + validate the new line items (same rules as createPurchase).
  const productIds = [...new Set(input.items.map((i) => i.productId))];
  const products = await Product.find({ _id: { $in: productIds } });
  const byId = new Map(products.map((p) => [String(p._id), p]));

  const keyOf = (productId: string, variantId: string) => `${productId}:${variantId}`;
  // Saved lines, so a line whose product/variant was deleted after receiving can still be carried over.
  const oldLines = new Map<string, PurchaseDoc['items'][number]>();
  for (const i of purchase.items) oldLines.set(keyOf(String(i.product), String(i.variantId)), i);
  // Keys of lines whose variant no longer exists — they have no stock to adjust.
  const orphanKeys = new Set<string>();

  const items: PurchaseDoc['items'] = [];
  for (const line of input.items) {
    if (!line.quantity || line.quantity < 1) throw ApiError.badRequest('Quantity must be at least 1');
    const costPrice = round2(line.costPrice);
    const product = byId.get(line.productId);
    const variant = product?.variants.id(line.variantId);
    if (!product || !variant) {
      const key = keyOf(line.productId, line.variantId);
      const old = oldLines.get(key);
      if (!old) throw ApiError.badRequest(product ? `Variant not found in design ${product.designNumber}` : `Product not found: ${line.productId}`);
      // The item was deleted from the catalogue after it was received: keep the saved snapshot.
      // Its quantity can't change (there is no stock left to adjust), but cost can be corrected.
      if (line.quantity !== old.quantity) {
        throw ApiError.badRequest(
          `${old.designNumber} · ${old.color}/${old.size} has been deleted from the product, so its quantity can't be changed. Keep the quantity at ${old.quantity} or remove the line.`,
        );
      }
      orphanKeys.add(key);
      items.push({
        product: old.product,
        variantId: old.variantId,
        designNumber: old.designNumber,
        productName: old.productName,
        color: old.color,
        size: old.size,
        quantity: old.quantity,
        costPrice,
        amount: round2(costPrice * old.quantity),
      });
      continue;
    }
    items.push({
      product: product._id,
      variantId: variant._id,
      designNumber: product.designNumber,
      productName: product.name,
      color: variant.color,
      size: variant.size,
      quantity: line.quantity,
      costPrice,
      amount: round2(costPrice * line.quantity),
    });
  }

  // Net stock delta per product+variant (old purchase vs. new lines).
  const oldQty = new Map<string, number>();
  for (const i of purchase.items) {
    const k = keyOf(String(i.product), String(i.variantId));
    oldQty.set(k, (oldQty.get(k) ?? 0) + i.quantity);
  }
  const newQty = new Map<string, number>();
  for (const i of items) {
    const k = keyOf(String(i.product), String(i.variantId));
    newQty.set(k, (newQty.get(k) ?? 0) + i.quantity);
  }
  const increases: StockLine[] = [];
  const decreases: StockLine[] = [];
  for (const k of new Set([...oldQty.keys(), ...newQty.keys()])) {
    const [productId, variantId] = k.split(':');
    // A deleted variant has no stock: skip it (unchanged, or its line simply dropped from the purchase).
    if (orphanKeys.has(k)) continue;
    if (!newQty.has(k)) {
      const p = await Product.findOne({ _id: productId, 'variants._id': variantId }, { _id: 1 }).lean();
      if (!p) continue;
    }
    const delta = (newQty.get(k) ?? 0) - (oldQty.get(k) ?? 0);
    if (delta > 0) increases.push({ productId, variantId, quantity: delta });
    else if (delta < 0) decreases.push({ productId, variantId, quantity: -delta });
  }

  // Totals.
  const subtotal = round2(items.reduce((s, i) => s + i.amount, 0));
  const discount = clamp(round2(input.discount ?? 0), 0, subtotal);
  const tax = round2(input.tax ?? 0);
  const total = round2(subtotal - discount + tax);
  const amountPaid = clamp(round2(input.amountPaid ?? 0), 0, total);
  const balance = round2(total - amountPaid);

  // Risky op first: all-or-nothing, so if a decrease can't be satisfied nothing is applied.
  try {
    await removeStockSafe(decreases);
  } catch (err) {
    if (err instanceof ApiError && err.statusCode === 409) {
      throw ApiError.conflict(
        'Cannot reduce the quantity (or remove an item): some of these received pieces have already been sold, so stock would go below zero.',
      );
    }
    throw err;
  }
  try {
    await addStock(increases);
  } catch (err) {
    await addStock(decreases).catch(() => undefined); // restore what we removed
    throw err;
  }

  // Supplier payable moves by the difference (atomic $inc, never read-modify-save).
  const oldSupplierId = String(purchase.supplier);
  const oldBalance = purchase.balance;
  const supplierMoves: { id: string; inc: number }[] =
    oldSupplierId === String(newSupplier._id)
      ? [{ id: oldSupplierId, inc: round2(balance - oldBalance) }]
      : [
          { id: oldSupplierId, inc: -oldBalance },
          { id: String(newSupplier._id), inc: balance },
        ];

  try {
    purchase.supplier = newSupplier._id;
    purchase.supplierBillNo = input.supplierBillNo;
    if (input.date) purchase.date = input.date;
    purchase.items = items;
    purchase.subtotal = subtotal;
    purchase.discount = discount;
    purchase.tax = tax;
    purchase.total = total;
    purchase.amountPaid = amountPaid;
    purchase.balance = balance;
    purchase.notes = input.notes;
    // Optimistic concurrency: throws if someone else edited/cancelled this purchase meanwhile.
    await purchase.save();
  } catch (err) {
    // Undo our stock deltas so the losing edit leaves inventory exactly as the winner set it.
    await removeStockSafe(increases).catch((e) => logger.error(`Purchase edit rollback (increases) failed: ${e}`));
    await addStock(decreases).catch((e) => logger.error(`Purchase edit rollback (decreases) failed: ${e}`));
    if ((err as { name?: string }).name === 'VersionError') {
      throw ApiError.conflict('This purchase was changed by someone else. Reload it and try again.');
    }
    throw err;
  }

  for (const m of supplierMoves) {
    if (m.inc !== 0) await Supplier.updateOne({ _id: m.id }, { $inc: { balance: m.inc } });
  }
  // Refresh each line's variant to this purchase's latest cost (quantity 0 = cost only).
  await addStock(items.map((i) => ({ productId: String(i.product), variantId: String(i.variantId), quantity: 0, costPrice: i.costPrice })));
  return purchase;
}

export async function cancelPurchase(purchaseId: string, user?: { id: string }): Promise<PurchaseDoc> {
  // Flip the status atomically first so two concurrent cancels can't both remove the stock.
  const purchase = await Purchase.findOneAndUpdate(
    { _id: purchaseId, status: { $ne: 'cancelled' } },
    {
      $set: { status: 'cancelled', cancelledAt: new Date(), ...(user?.id ? { cancelledBy: user.id } : {}) },
      $inc: { __v: 1 }, // invalidate any in-flight edit (optimistic concurrency)
    },
    { new: true },
  );
  if (!purchase) {
    if (!(await Purchase.exists({ _id: purchaseId }))) throw ApiError.notFound('Purchase not found');
    throw ApiError.badRequest('Purchase is already cancelled');
  }

  // Remove the received stock; refuses if items were already sold — then the cancel is undone.
  try {
    await removeStockSafe(
      purchase.items.map((i) => ({
        productId: String(i.product),
        variantId: String(i.variantId),
        quantity: i.quantity,
      })),
    );
  } catch (err) {
    await Purchase.updateOne(
      { _id: purchase._id },
      { $set: { status: 'received' }, $unset: { cancelledAt: 1, cancelledBy: 1 }, $inc: { __v: 1 } },
    );
    throw err;
  }

  if (purchase.balance > 0) {
    await Supplier.updateOne({ _id: purchase.supplier }, { $inc: { balance: -purchase.balance } });
  }
  return purchase;
}
