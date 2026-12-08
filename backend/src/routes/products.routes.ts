import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../utils/asyncHandler';
import { validateBody, validateQuery, boolFlag } from '../middleware/validate';
import { requireAuth, requireRole } from '../middleware/auth';
import { ApiError } from '../utils/ApiError';
import { Product, type ProductDoc } from '../models/Product';
import { paginationSchema, paginate, buildMeta } from '../utils/pagination';
import { escapeRegex } from '../utils/regex';
import { generateLabelsPdf, type LabelItem } from '../services/labelPdf';
import { env } from '../config/env';
import { adjustStock } from '../services/stock';

const router = Router();
router.use(requireAuth);

const variantInput = z.object({
  color: z.string().trim().min(1),
  size: z.string().trim().min(1),
  sku: z.string().trim().optional(),
  quantity: z.coerce.number().int().min(0).default(0),
  costPrice: z.coerce.number().min(0).optional(),
  sellingPrice: z.coerce.number().min(0).optional(),
  lowStockThreshold: z.coerce.number().int().min(0).optional(),
});

const productInput = z.object({
  designNumber: z.string().trim().min(1),
  name: z.string().trim().min(1),
  category: z.string().trim().optional(),
  subCategory: z.string().trim().optional(),
  gender: z.string().trim().optional(),
  sizeGroup: z.string().trim().optional(),
  dupatta: z.enum(['Yes', 'No']).optional(),
  dupattaHeight: z.coerce.number().min(0).optional(),
  backOpening: z.enum(['Open', 'Closed', 'Backless']).optional(),
  blouseSize: z.string().trim().optional(),
  gher: z.coerce.number().min(0).optional(),
  cap: z.enum(['Yes', 'No']).optional(),
  belt: z.enum(['Yes', 'No']).optional(),
  sleeves: z.enum(['Full', 'Half', 'Sleeveless']).optional(),
  backClosure: z.enum(['Knot', 'Hook']).optional(),
  bottomType: z.enum(['Pant', 'Dhoti']).optional(),
  fabric: z.string().trim().optional(),
  brand: z.string().trim().optional(),
  hsnCode: z.string().trim().optional(),
  unit: z.string().trim().optional(),
  taxRate: z.coerce.number().min(0).max(100).optional(),
  description: z.string().trim().optional(),
  imageUrl: z.string().trim().optional().or(z.literal('')),
  images: z.array(z.string().trim()).optional(),
  videos: z.array(z.string().trim()).optional(),
  colors: z.array(z.string().trim()).optional(),
  imageColorTags: z.array(z.object({ image: z.string().trim(), color: z.string().trim() })).optional(),
  customFields: z
    .array(z.object({ label: z.string().trim().min(1), value: z.string().trim().default('') }))
    .optional(),
  costPrice: z.coerce.number().min(0).default(0),
  sellingPrice: z.coerce.number().min(0).default(0),
  b2bPrice: z.coerce.number({ invalid_type_error: 'B2B price is required' }).min(0),
  b2cPrice: z.coerce.number({ invalid_type_error: 'B2C price is required' }).min(0),
  compareAtPrice: z.coerce.number().min(0).optional(),
  // Shopify-style merchandising
  status: z.enum(['active', 'draft', 'archived']).optional(),
  productType: z.string().trim().optional(),
  tags: z.array(z.string().trim()).optional(),
  collections: z.array(z.string().trim()).optional(),
  allowBackorder: z.boolean().optional(),
  // Shipping
  requiresShipping: z.boolean().optional(),
  weight: z.coerce.number().min(0).optional(),
  weightUnit: z.enum(['kg', 'g']).optional(),
  length: z.coerce.number().min(0).optional(),
  width: z.coerce.number().min(0).optional(),
  height: z.coerce.number().min(0).optional(),
  dimensionUnit: z.enum(['cm', 'in']).optional(),
  countryOfOrigin: z.string().trim().optional(),
  // SEO
  seoTitle: z.string().trim().optional(),
  seoDescription: z.string().trim().optional(),
  handle: z.string().trim().optional(),
  variants: z.array(variantInput).default([]),
});

const listQuery = paginationSchema.extend({
  category: z.string().optional(),
  includeInactive: boolFlag(),
  inStock: boolFlag(),
});

/** List/search products. */
router.get(
  '/',
  validateQuery(listQuery),
  asyncHandler(async (req, res) => {
    const q = req.query as unknown as z.infer<typeof listQuery>;
    const filter: Record<string, unknown> = {};
    if (!q.includeInactive) filter.active = true;
    if (q.category) filter.category = q.category;
    if (q.inStock) filter['variants.quantity'] = { $gt: 0 };
    if (q.search) {
      const rx = new RegExp(escapeRegex(q.search), 'i');
      filter.$or = [{ designNumber: rx }, { name: rx }, { brand: rx }, { 'variants.sku': rx }];
    }

    const { skip, limit } = paginate(q.page, q.limit);
    const [items, total] = await Promise.all([
      Product.find(filter).sort({ updatedAt: -1 }).skip(skip).limit(limit),
      Product.countDocuments(filter),
    ]);
    res.json({ data: items, meta: buildMeta(total, q.page, q.limit) });
  }),
);

/** Stock lookup by barcode/SKU, or by design number (+ optional colour/size). */
router.get(
  '/lookup',
  validateQuery(
    z.object({
      barcode: z.string().trim().optional(),
      sku: z.string().trim().optional(),
      design: z.string().trim().optional(),
      color: z.string().trim().optional(),
      size: z.string().trim().optional(),
    }),
  ),
  asyncHandler(async (req, res) => {
    const { barcode, sku, design, color, size } = req.query as Record<string, string | undefined>;
    const code = (barcode || sku)?.toUpperCase();

    if (code) {
      const product = await Product.findOne({ 'variants.sku': code });
      if (!product) throw ApiError.notFound('No product found for that barcode');
      const variant = product.variants.find((v) => v.sku === code);
      return res.json({ data: { product, variant, matches: variant ? [variant] : [] } });
    }

    if (design) {
      const product = await Product.findOne({ designNumber: design.toUpperCase() });
      if (!product) throw ApiError.notFound('No product found for that design number');
      let matches = product.variants.filter((v) => true);
      if (color) matches = matches.filter((v) => v.color.toLowerCase() === color.toLowerCase());
      if (size) matches = matches.filter((v) => v.size.toLowerCase() === size.toLowerCase());
      return res.json({ data: { product, variant: matches[0], matches } });
    }

    throw ApiError.badRequest('Provide a barcode/sku or a design number');
  }),
);

/**
 * Bulk printable tags — labels for every active product (optionally filtered by `search`,
 * matching the product list). One PDF for a whole catalogue / filtered set.
 * Declared before `/:id` so "labels" isn't captured as an id.
 */
router.get(
  '/labels',
  validateQuery(
    z.object({
      search: z.string().trim().optional(),
      copies: z.coerce.number().int().min(1).max(50).default(1),
      format: z.enum(['sheet', 'roll']).default('sheet'),
      w: z.coerce.number().min(20).max(150).optional(),
      h: z.coerce.number().min(10).max(150).optional(),
      download: boolFlag(),
    }),
  ),
  asyncHandler(async (req, res) => {
    const { search, copies, format, w, h } = req.query as unknown as {
      search?: string;
      copies: number;
      format: 'sheet' | 'roll';
      w?: number;
      h?: number;
    };
    const filter: Record<string, unknown> = { active: true };
    if (search) {
      const rx = new RegExp(escapeRegex(search), 'i');
      filter.$or = [{ designNumber: rx }, { name: rx }, { brand: rx }, { 'variants.sku': rx }];
    }
    const products = await Product.find(filter).sort({ designNumber: 1 });
    if (!products.length) throw ApiError.badRequest('No products match — nothing to print');

    const items: LabelItem[] = [];
    for (const product of products) items.push(...buildLabelItems(product, product.variants, copies));
    // Guard against accidentally generating an enormous PDF.
    if (items.length > 5000) {
      throw ApiError.badRequest(`That would print ${items.length} labels. Narrow the search or lower the copies.`);
    }

    const pdf = await generateLabelsPdf(items, { format, widthMm: w, heightMm: h });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Length', pdf.length);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', `${req.query.download ? 'attachment' : 'inline'}; filename="labels-all.pdf"`);
    res.send(pdf);
  }),
);

router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const product = await Product.findById(req.params.id);
    if (!product) throw ApiError.notFound('Product not found');
    res.json({ data: product });
  }),
);

/**
 * Printable product tags / barcode labels. `variantId` → one variant; else all.
 * `format=sheet` (A4, 12/page) or `format=roll` (one tag/page at w×h mm, default 50×25).
 */
router.get(
  '/:id/labels',
  validateQuery(
    z.object({
      variantId: z.string().optional(),
      copies: z.coerce.number().int().min(1).max(500).default(1),
      format: z.enum(['sheet', 'roll']).default('sheet'),
      w: z.coerce.number().min(20).max(150).optional(),
      h: z.coerce.number().min(10).max(150).optional(),
      download: boolFlag(),
    }),
  ),
  asyncHandler(async (req, res) => {
    const { variantId, copies, format, w, h } = req.query as unknown as {
      variantId?: string;
      copies: number;
      format: 'sheet' | 'roll';
      w?: number;
      h?: number;
    };
    const product = await Product.findById(req.params.id);
    if (!product) throw ApiError.notFound('Product not found');

    let variants = product.variants.slice();
    if (variantId) {
      const v = product.variants.id(variantId);
      if (!v) throw ApiError.notFound('Variant not found');
      variants = [v];
    }
    if (variants.length === 0) throw ApiError.badRequest('This product has no variants to label');

    const items = buildLabelItems(product, variants, copies);

    const pdf = await generateLabelsPdf(items, { format, widthMm: w, heightMm: h });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Length', pdf.length);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', `${req.query.download ? 'attachment' : 'inline'}; filename="labels-${product.designNumber}.pdf"`);
    res.send(pdf);
  }),
);

/** Build the printable tag items for a product's variants (× copies each). */
function buildLabelItems(product: ProductDoc, variants: ProductDoc['variants'][number][], copies: number): LabelItem[] {
  // Prefer the named size group saved on the product; otherwise derive the run from its variants.
  const fullGroup = product.sizeGroup?.trim() || formatSizeGroup(product.variants.map((v) => v.size));
  // On the tag show only the range ends, e.g. "20-24-28-32-36" → "20-36", "S-M-L-XL" → "S-XL".
  const sizeGroup = sizeRangeEnds(fullGroup);
  // Tag price shown as "<prefix>-<B2B>-<B2C>" (e.g. 10082327-450-855). Fall back to the
  // selling price for legacy products that predate B2B/B2C.
  const b2b = product.b2bPrice ?? product.sellingPrice ?? 0;
  const b2c = product.b2cPrice ?? product.sellingPrice ?? 0;
  const priceCode = `${env.priceCode.tagPrefix}-${fmtPrice(b2b)}-${fmtPrice(b2c)}`;
  const items: LabelItem[] = [];
  for (const v of variants) {
    const label: LabelItem = {
      designNumber: product.designNumber,
      shopName: `${env.shop.name}, Pune`,
      itemCode: v.sku,
      color: v.color,
      designName: product.name,
      size: v.size,
      sizeGroup,
      priceCode,
    };
    for (let i = 0; i < copies; i++) items.push(label);
  }
  return items;
}

/** Format a money amount for the tag: whole numbers stay plain, else up to 2 decimals (no trailing zeros). */
function fmtPrice(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Number(n.toFixed(2)));
}

/** Reduce a dash-joined size run to just its ends: "20-24-28-32-36" → "20-36". Single size unchanged. */
function sizeRangeEnds(group: string): string {
  const parts = group.split('-').map((s) => s.trim()).filter(Boolean);
  if (parts.length <= 1) return group.trim();
  return `${parts[0]}-${parts[parts.length - 1]}`;
}

/** Distinct sizes a design is sold in, as a "20-24-28-32-36" run (numeric sizes sorted). */
function formatSizeGroup(sizes: string[]): string {
  const distinct = Array.from(new Set(sizes.map((s) => s.trim()).filter(Boolean)));
  if (distinct.length && distinct.every((s) => /^\d+$/.test(s))) {
    distinct.sort((a, b) => Number(a) - Number(b));
  }
  return distinct.join('-');
}

/** Reject duplicate (colour, size) pairs within a product. */
function assertUniqueVariants(variants: { color: string; size: string }[]) {
  const seen = new Set<string>();
  for (const v of variants) {
    const key = `${v.color.toLowerCase()}|${v.size.toLowerCase()}`;
    if (seen.has(key)) throw ApiError.badRequest(`Duplicate colour/size: ${v.color} / ${v.size}`);
    seen.add(key);
  }
}

/**
 * Refuse a design number already used by another product (archived ones included). The unique index
 * enforces this too, but it may be missing in production (autoIndex is off, and it can't build while
 * duplicates exist) — so check explicitly and give the user a clear message naming the clash.
 */
async function assertDesignNumberFree(designNumber: string, exceptId?: string) {
  const normalized = designNumber.trim().toUpperCase();
  const clash = await Product.findOne(
    { designNumber: normalized, ...(exceptId ? { _id: { $ne: exceptId } } : {}) },
    { name: 1, designNumber: 1, status: 1 },
  ).lean();
  if (clash) {
    const archived = clash.status === 'archived' ? ' (archived)' : '';
    throw ApiError.conflict(`Design number ${normalized} is already used by "${clash.name}"${archived}. Use a different design number.`);
  }
}

router.post(
  '/',
  validateBody(productInput),
  asyncHandler(async (req, res) => {
    const body = req.body as z.infer<typeof productInput>;
    assertUniqueVariants(body.variants);
    await assertDesignNumberFree(body.designNumber);
    const product = await Product.create(body);
    res.status(201).json({ data: product });
  }),
);

/**
 * Optional product fields that an edit may clear by sending `null` (JSON can't carry `undefined`, so
 * without this a field once set — e.g. a sub-category — could never be emptied again).
 */
const CLEARABLE_FIELDS = new Set(
  Object.entries(productInput.shape)
    .filter(([, schema]) => schema instanceof z.ZodOptional)
    .map(([key]) => key),
);

router.patch(
  '/:id',
  (req, res, next) => {
    // Pull `null` (= clear this field) out before validation; zod's optional() rejects null.
    const unset: string[] = [];
    if (req.body && typeof req.body === 'object') {
      for (const [k, v] of Object.entries(req.body as Record<string, unknown>)) {
        if (v !== null) continue;
        // null on a required field means "leave unchanged" (never coerce it to 0 / "").
        if (CLEARABLE_FIELDS.has(k)) unset.push(k);
        delete (req.body as Record<string, unknown>)[k];
      }
    }
    res.locals.unset = unset;
    next();
  },
  validateBody(productInput.partial().omit({ variants: true })),
  asyncHandler(async (req, res) => {
    // Load + save (instead of findByIdAndUpdate) so the model's document middleware — SKU/handle
    // assignment in pre('validate') — and full validation run on edits too.
    const product = await Product.findById(req.params.id);
    if (!product) throw ApiError.notFound('Product not found');
    const nextDesign = (req.body as { designNumber?: string }).designNumber;
    if (nextDesign) await assertDesignNumberFree(nextDesign, String(product._id));
    product.set(req.body);
    for (const key of res.locals.unset as string[]) product.set(key, undefined);
    await product.save();
    res.json({ data: product });
  }),
);

router.post(
  '/:id/variants',
  validateBody(variantInput),
  asyncHandler(async (req, res) => {
    const body = req.body as z.infer<typeof variantInput>;
    const product = await Product.findById(req.params.id);
    if (!product) throw ApiError.notFound('Product not found');
    assertUniqueVariants([...product.variants, body]);
    product.variants.push(body);
    await product.save();
    res.status(201).json({ data: product });
  }),
);

// Variant details only. Stock is NOT editable here — it changes through sales/purchases or the
// atomic /adjust endpoint, so an edit form opened before a sale can't overwrite that sale.
const variantPatch = variantInput
  .omit({ quantity: true })
  .partial()
  .extend({
    quantity: z
      .unknown()
      .refine((v) => v === undefined, 'Stock can only be changed with a stock adjustment')
      .optional(),
  });

router.patch(
  '/:id/variants/:variantId',
  validateBody(variantPatch),
  asyncHandler(async (req, res) => {
    const product = await Product.findById(req.params.id);
    if (!product) throw ApiError.notFound('Product not found');
    const variant = product.variants.id(req.params.variantId);
    if (!variant) throw ApiError.notFound('Variant not found');
    Object.assign(variant, req.body);
    assertUniqueVariants(product.variants);
    await product.save();
    res.json({ data: product });
  }),
);

router.delete(
  '/:id/variants/:variantId',
  asyncHandler(async (req, res) => {
    const product = await Product.findById(req.params.id);
    if (!product) throw ApiError.notFound('Product not found');
    const variant = product.variants.id(req.params.variantId);
    if (!variant) throw ApiError.notFound('Variant not found');
    if (variant.quantity > 0) throw ApiError.badRequest('Cannot remove a variant that still has stock');
    variant.deleteOne();
    await product.save();
    res.json({ data: product });
  }),
);

/** Manual stock adjustment (count correction, damage, etc.). */
router.post(
  '/:id/variants/:variantId/adjust',
  validateBody(
    z
      .object({
        delta: z.coerce.number().int().optional(),
        setTo: z.coerce.number().int().min(0).optional(),
        reason: z.string().trim().optional(),
      })
      .refine((v) => v.delta !== undefined || v.setTo !== undefined, {
        message: 'Provide either delta or setTo',
      }),
  ),
  asyncHandler(async (req, res) => {
    const { delta, setTo } = req.body as { delta?: number; setTo?: number };
    const found = await adjustStock(req.params.id, req.params.variantId, { delta, setTo });
    if (!found) throw ApiError.notFound('Product or variant not found');
    res.json({ data: await Product.findById(req.params.id) });
  }),
);

router.delete(
  '/:id',
  requireRole('owner'),
  asyncHandler(async (req, res) => {
    // Archive via the status field: the model derives `active` from `status` on every save, so
    // setting only `active:false` would be undone by the next edit.
    const product = await Product.findById(req.params.id);
    if (!product) throw ApiError.notFound('Product not found');
    product.status = 'archived';
    await product.save();
    res.json({ data: product, message: 'Product deactivated' });
  }),
);

export default router;
