import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../utils/asyncHandler';
import { validateBody } from '../middleware/validate';
import { requireAuth, requireRole } from '../middleware/auth';
import { ApiError } from '../utils/ApiError';
import { Fabric } from '../models/Fabric';

const router = Router();
router.use(requireAuth);

const fabricInput = z.object({ name: z.string().trim().min(1, 'Name is required').max(60) });
// "cotton" and "Cotton" are the same fabric.
const CASE_INSENSITIVE = { locale: 'en', strength: 2 };

// List — available to any authenticated user (the product form needs these).
router.get(
  '/',
  asyncHandler(async (_req, res) => {
    const items = await Fabric.find({ active: true }).sort({ name: 1 });
    res.json({ data: items });
  }),
);

// Mutations are owner-only.
router.post(
  '/',
  requireRole('owner'),
  validateBody(fabricInput),
  asyncHandler(async (req, res) => {
    const existing = await Fabric.findOne({ name: req.body.name }).collation(CASE_INSENSITIVE);
    if (existing) throw ApiError.badRequest('A fabric with this name already exists');
    const fabric = await Fabric.create(req.body);
    res.status(201).json({ data: fabric });
  }),
);

router.patch(
  '/:id',
  requireRole('owner'),
  validateBody(fabricInput.partial().extend({ active: z.boolean().optional() })),
  asyncHandler(async (req, res) => {
    if (req.body.name) {
      const clash = await Fabric.findOne({ name: req.body.name, _id: { $ne: req.params.id } }).collation(CASE_INSENSITIVE);
      if (clash) throw ApiError.badRequest('A fabric with this name already exists');
    }
    const fabric = await Fabric.findByIdAndUpdate(req.params.id, req.body, { new: true, runValidators: true });
    if (!fabric) throw ApiError.notFound('Fabric not found');
    res.json({ data: fabric });
  }),
);

// Hard delete — fabrics are only a picker option (products store the name as text), so removing one never affects saved products.
router.delete(
  '/:id',
  requireRole('owner'),
  asyncHandler(async (req, res) => {
    const fabric = await Fabric.findByIdAndDelete(req.params.id);
    if (!fabric) throw ApiError.notFound('Fabric not found');
    res.json({ data: fabric, message: 'Fabric deleted' });
  }),
);

export default router;
