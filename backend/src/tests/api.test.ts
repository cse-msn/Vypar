import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { startTestServer, stopTestServer, clearDatabase, api, bootstrapOwner } from './helpers';
import { Product } from '../models/Product';
import { runDataMigrations, LEGACY_KIDS_UNISEX_CATEGORY } from '../services/dbMaintenance';

let auth: (req: any) => any;

async function createProduct(overrides: Record<string, unknown> = {}) {
  const res = await auth(api().post('/api/products'))
    .send({
      designNumber: overrides.designNumber ?? 'D104',
      name: 'Anarkali Kurti',
      category: 'Kurti',
      sellingPrice: 1200,
      costPrice: 700,
      b2bPrice: 1120,
      b2cPrice: 1470,
      variants: [
        { color: 'Red', size: '36', quantity: 10, sellingPrice: 1200 },
        { color: 'Blue', size: '38', quantity: 5 },
      ],
      ...overrides,
    })
    .expect(201);
  return res.body.data;
}

async function createCustomer() {
  const res = await auth(api().post('/api/customers'))
    .send({ name: 'Asha', phone: '9876543210' })
    .expect(201);
  return res.body.data;
}

beforeAll(async () => {
  await startTestServer();
});

afterAll(async () => {
  await stopTestServer();
});

describe('Auth', () => {
  beforeAll(async () => {
    await clearDatabase();
    ({ auth } = await bootstrapOwner());
  });

  it('rejects protected routes without a token', async () => {
    await api().get('/api/products').expect(401);
  });

  it('rejects invalid credentials', async () => {
    await api().post('/api/auth/login').send({ email: 'owner@mnm.test', password: 'wrong' }).expect(401);
  });

  it('returns the current user from /me', async () => {
    const res = await auth(api().get('/api/auth/me')).expect(200);
    expect(res.body.data.email).toBe('owner@mnm.test');
    expect(res.body.data.role).toBe('owner');
    expect(res.body.data.passwordHash).toBeUndefined();
  });
});

describe('Products & stock lookup', () => {
  let d104: any;
  beforeAll(async () => {
    await clearDatabase();
    ({ auth } = await bootstrapOwner());
  });

  it('creates a product with variants and auto-generates numeric item codes', async () => {
    d104 = await createProduct();
    expect(d104.designNumber).toBe('D104');
    expect(d104.variants).toHaveLength(2);
    // Numeric item codes: <product.code><variant seq padded to 3>, e.g. 200001001.
    expect(d104.code).toBeGreaterThanOrEqual(200001);
    expect(d104.variants[0].sku).toBe(`${d104.code}001`);
    expect(d104.variants[1].sku).toBe(`${d104.code}002`);
    expect(d104.totalStock).toBe(15);
  });

  it('looks up stock by barcode/item code', async () => {
    const res = await auth(api().get('/api/products/lookup').query({ barcode: d104.variants[0].sku })).expect(200);
    expect(res.body.data.variant.color).toBe('Red');
    expect(res.body.data.variant.quantity).toBe(10);
  });

  it('looks up stock by design + colour + size', async () => {
    const res = await auth(
      api().get('/api/products/lookup').query({ design: 'D104', color: 'blue', size: '38' }),
    ).expect(200);
    expect(res.body.data.variant.quantity).toBe(5);
  });

  it('rejects duplicate colour/size variants', async () => {
    const product = await createProduct({ designNumber: 'D200' });
    await auth(api().post(`/api/products/${product._id}/variants`))
      .send({ color: 'Red', size: '36', quantity: 1 })
      .expect(400);
  });

  it('refuses a design number already used by another product (even without the unique index)', async () => {
    // Production may lack the unique index (autoIndex off), so the route must check by itself.
    await Product.collection.dropIndex('designNumber_1').catch(() => undefined);
    try {
      const dup = await auth(api().post('/api/products'))
        .send({ designNumber: ' d104 ', name: 'Another Kurti', sellingPrice: 900, b2bPrice: 900, b2cPrice: 1200, variants: [{ color: 'Green', size: '40', quantity: 1 }] });
      expect(dup.status).toBe(409);
      expect(dup.body.error?.message ?? dup.body.message).toMatch(/Design number D104 is already used by "Anarkali Kurti"/);
      expect(await Product.countDocuments({ designNumber: 'D104' })).toBe(1);

      // Renaming another product onto an existing design number is refused too…
      const other = await Product.findOne({ designNumber: 'D200' });
      await auth(api().patch(`/api/products/${other!._id}`)).send({ designNumber: 'D104' }).expect(409);
      // …while saving a product with its own unchanged design number still works.
      await auth(api().patch(`/api/products/${other!._id}`)).send({ designNumber: 'D200', name: 'Renamed' }).expect(200);
    } finally {
      await Product.createIndexes();
    }
  });

  it('migrates products from the old Kids category name to "Kids Unisex"', async () => {
    const p = await createProduct({ designNumber: 'D300' });
    await Product.updateOne({ _id: p._id }, { $set: { category: LEGACY_KIDS_UNISEX_CATEGORY } });
    await runDataMigrations();
    await runDataMigrations(); // idempotent
    expect((await Product.findById(p._id).lean())!.category).toBe('Kids Unisex');
    expect(await Product.countDocuments({ category: LEGACY_KIDS_UNISEX_CATEGORY })).toBe(0);
  });
});

describe('Billing — stock deduction, totals & PDF', () => {
  let product: any;
  let customer: any;

  beforeAll(async () => {
    await clearDatabase();
    ({ auth } = await bootstrapOwner());
    product = await createProduct();
    customer = await createCustomer();
  });

  it('creates an invoice, deducts stock, and computes totals server-side', async () => {
    const variant = product.variants[0]; // Red/36, qty 10, price 1200
    const res = await auth(api().post('/api/invoices'))
      .send({
        customerId: customer._id,
        items: [{ productId: product._id, variantId: variant._id, quantity: 3 }],
        amountPaid: 2000,
        taxPercent: 0,
      })
      .expect(201);

    const inv = res.body.data;
    expect(inv.invoiceNumber).toMatch(/^INV-\d+$/);
    expect(inv.subtotal).toBe(3600);
    expect(inv.total).toBe(3600);
    expect(inv.amountPaid).toBe(2000);
    expect(inv.balance).toBe(1600);
    expect(inv.paymentStatus).toBe('partial');
    expect(inv.publicToken).toBeTruthy();

    // Stock went from 10 → 7.
    const look = await auth(api().get('/api/products/lookup').query({ barcode: variant.sku })).expect(200);
    expect(look.body.data.variant.quantity).toBe(7);

    // Customer now owes the balance.
    const cust = await auth(api().get(`/api/customers/${customer._id}`)).expect(200);
    expect(cust.body.data.balance).toBe(1600);

    // Authenticated PDF is a real PDF.
    const pdf = await auth(api().get(`/api/invoices/${inv._id}/pdf`)).expect(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');
    expect(pdf.body.slice(0, 4).toString()).toBe('%PDF');
  });

  it('rejects a sale that exceeds available stock without changing stock', async () => {
    const variant = product.variants[1]; // Blue/38, qty 5
    await auth(api().post('/api/invoices'))
      .send({ items: [{ productId: product._id, variantId: variant._id, quantity: 999 }] })
      .expect(409);

    const look = await auth(api().get('/api/products/lookup').query({ barcode: variant.sku })).expect(200);
    expect(look.body.data.variant.quantity).toBe(5); // unchanged
  });
});

describe('Idempotency & cancellation', () => {
  let product: any;

  beforeAll(async () => {
    await clearDatabase();
    ({ auth } = await bootstrapOwner());
    product = await createProduct({
      designNumber: 'D300',
      variants: [{ color: 'Green', size: '40', quantity: 50, sellingPrice: 500 }],
    });
  });

  it('deduplicates retried submissions with the same idempotency key', async () => {
    const variant = product.variants[0];
    const payload = {
      items: [{ productId: product._id, variantId: variant._id, quantity: 2 }],
      idempotencyKey: 'fixed-key-123',
    };

    const first = await auth(api().post('/api/invoices')).send(payload).expect(201);
    const second = await auth(api().post('/api/invoices')).send(payload).expect(200);

    expect(second.body.duplicate).toBe(true);
    expect(second.body.data._id).toBe(first.body.data._id);

    // Deducted exactly once: 50 → 48.
    const look = await auth(api().get('/api/products/lookup').query({ barcode: variant.sku })).expect(200);
    expect(look.body.data.variant.quantity).toBe(48);
  });

  it('restores stock when an invoice is cancelled', async () => {
    const variant = product.variants[0];
    const created = await auth(api().post('/api/invoices'))
      .send({ items: [{ productId: product._id, variantId: variant._id, quantity: 5 }] })
      .expect(201);

    let look = await auth(api().get('/api/products/lookup').query({ barcode: variant.sku })).expect(200);
    expect(look.body.data.variant.quantity).toBe(43); // 48 → 43

    await auth(api().post(`/api/invoices/${created.body.data._id}/cancel`)).send({ reason: 'test' }).expect(200);

    look = await auth(api().get('/api/products/lookup').query({ barcode: variant.sku })).expect(200);
    expect(look.body.data.variant.quantity).toBe(48); // restored
  });
});

describe('Public invoice link (no auth)', () => {
  beforeAll(async () => {
    await clearDatabase();
    ({ auth } = await bootstrapOwner());
  });

  it('serves invoice metadata + PDF by token without authentication and hides internal IDs', async () => {
    const product = await createProduct({ designNumber: 'D400' });
    const created = await auth(api().post('/api/invoices'))
      .send({
        customerName: 'Walk-in',
        items: [{ productId: product._id, variantId: product.variants[0]._id, quantity: 1 }],
      })
      .expect(201);
    const token = created.body.data.publicToken;

    // No Authorization header here — simulates the customer's browser.
    const meta = await api().get(`/api/public/invoices/${token}`).expect(200);
    expect(meta.body.data.invoiceNumber).toBe(created.body.data.invoiceNumber);
    expect(meta.body.data._id).toBeUndefined();
    expect(meta.body.data.customer).toBeUndefined();
    expect(JSON.stringify(meta.body.data)).not.toContain(created.body.data._id);

    const pdf = await api().get(`/api/public/invoices/${token}/pdf`).expect(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');
    expect(pdf.body.slice(0, 4).toString()).toBe('%PDF');

    // An unknown token is rejected.
    await api().get('/api/public/invoices/not-a-real-token').expect(404);
  });
});

describe('Payments', () => {
  beforeAll(async () => {
    await clearDatabase();
    ({ auth } = await bootstrapOwner());
  });

  it('records a payment and settles invoice + customer balance', async () => {
    const product = await createProduct({ designNumber: 'D500' });
    const customer = await createCustomer();
    const inv = await auth(api().post('/api/invoices'))
      .send({
        customerId: customer._id,
        items: [{ productId: product._id, variantId: product.variants[0]._id, quantity: 1 }], // 1200
      })
      .expect(201);
    expect(inv.body.data.balance).toBe(1200);

    await auth(api().post('/api/payments'))
      .send({ customerId: customer._id, amount: 1200, method: 'upi' })
      .expect(201);

    const refreshed = await auth(api().get(`/api/invoices/${inv.body.data._id}`)).expect(200);
    expect(refreshed.body.data.balance).toBe(0);
    expect(refreshed.body.data.paymentStatus).toBe('paid');

    const cust = await auth(api().get(`/api/customers/${customer._id}`)).expect(200);
    expect(cust.body.data.balance).toBe(0);
  });
});

describe('Purchases', () => {
  let supplier: any;
  let product: any;
  beforeAll(async () => {
    await clearDatabase();
    ({ auth } = await bootstrapOwner());
    product = await createProduct({ designNumber: 'D700' }); // Red/36 = 10, Blue/38 = 5
    supplier = (await auth(api().post('/api/suppliers')).send({ name: 'Surat Textiles' }).expect(201)).body.data;
  });

  const stockOf = async (variantIdx: number) =>
    (await auth(api().get(`/api/products/${product._id}`)).expect(200)).body.data.variants[variantIdx].quantity;

  // Mirrors the admin form: GET the purchase, rebuild the body from it, PUT it back.
  const editLikeTheForm = async (id: string, change: (body: any) => void) => {
    const existing = (await auth(api().get(`/api/purchases/${id}`)).expect(200)).body.data;
    const body: any = {
      supplierId: typeof existing.supplier === 'object' ? existing.supplier._id : existing.supplier,
      supplierBillNo: existing.supplierBillNo || undefined,
      items: existing.items.map((i: any) => ({
        productId: i.product,
        variantId: i.variantId,
        quantity: i.quantity,
        costPrice: i.costPrice,
      })),
      discount: existing.discount || undefined,
      tax: existing.tax || undefined,
      amountPaid: existing.amountPaid || undefined,
      notes: existing.notes || undefined,
    };
    change(body);
    return auth(api().put(`/api/purchases/${id}`)).send(body);
  };

  it('edits a received purchase: quantity, cost and amount paid', async () => {
    const created = await auth(api().post('/api/purchases'))
      .send({
        supplierId: supplier._id,
        supplierBillNo: 'ST-1',
        items: [{ productId: product._id, variantId: product.variants[0]._id, quantity: 4, costPrice: 650 }],
      })
      .expect(201);
    expect(await stockOf(0)).toBe(14);

    const res = await editLikeTheForm(created.body.data._id, (b) => {
      b.items[0].quantity = 6;
      b.items[0].costPrice = 640;
      b.amountPaid = 1000;
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.total).toBe(3840);
    expect(res.body.data.balance).toBe(2840);
    expect(await stockOf(0)).toBe(16);

    // A second edit right after (version moved on) must also work.
    const res2 = await editLikeTheForm(created.body.data._id, (b) => {
      b.items[0].quantity = 5;
      b.items.push({ productId: product._id, variantId: product.variants[1]._id, quantity: 2, costPrice: 500 });
    });
    expect(res2.status, JSON.stringify(res2.body)).toBe(200);
    expect(await stockOf(0)).toBe(15);
    expect(await stockOf(1)).toBe(7);

    const sup = await auth(api().get(`/api/suppliers/${supplier._id}`)).expect(200);
    expect(sup.body.data.supplier.balance).toBe(res2.body.data.balance);
  });

  it('still allows editing after some received stock was sold', async () => {
    const created = await auth(api().post('/api/purchases'))
      .send({
        supplierId: supplier._id,
        items: [{ productId: product._id, variantId: product.variants[1]._id, quantity: 3, costPrice: 500 }],
      })
      .expect(201);
    // Sell everything of that variant.
    const qty = await stockOf(1);
    await auth(api().post('/api/invoices'))
      .send({ items: [{ productId: product._id, variantId: product.variants[1]._id, quantity: qty }], amountPaid: 0 })
      .expect(201);
    expect(await stockOf(1)).toBe(0);

    // Changing only the cost / bill number must not be blocked by the sale.
    const res = await editLikeTheForm(created.body.data._id, (b) => {
      b.items[0].costPrice = 480;
      b.supplierBillNo = 'ST-2';
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.supplierBillNo).toBe('ST-2');

    // Reducing the quantity of sold goods is refused with an edit-specific message (not "Cannot cancel").
    const res2 = await editLikeTheForm(created.body.data._id, (b) => {
      b.items[0].quantity = 1;
    });
    expect(res2.status).toBe(409);
    expect(res2.body.error?.message ?? res2.body.message).toMatch(/Cannot reduce the quantity/);
  });

  it('allows editing a purchase whose variant was later deleted from the product', async () => {
    const p = await createProduct({ designNumber: 'D701' });
    const created = await auth(api().post('/api/purchases'))
      .send({
        supplierId: supplier._id,
        items: [
          { productId: p._id, variantId: p.variants[0]._id, quantity: 2, costPrice: 300 },
          { productId: p._id, variantId: p.variants[1]._id, quantity: 1, costPrice: 300 },
        ],
      })
      .expect(201);
    // A variant can only be deleted at zero stock (e.g. all sold), so zero it first.
    await auth(api().post(`/api/products/${p._id}/variants/${p.variants[1]._id}/adjust`)).send({ setTo: 0 }).expect(200);
    await auth(api().delete(`/api/products/${p._id}/variants/${p.variants[1]._id}`)).expect(200);

    // Unchanged orphan line + a change on the live line → saves; only the live variant's stock moves.
    const before = (await auth(api().get(`/api/products/${p._id}`)).expect(200)).body.data.variants[0].quantity;
    const res = await editLikeTheForm(created.body.data._id, (b) => {
      b.items[0].quantity = 3;
      b.items[1].costPrice = 280;
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.items).toHaveLength(2);
    expect(res.body.data.total).toBe(3 * 300 + 280);
    const after = (await auth(api().get(`/api/products/${p._id}`)).expect(200)).body.data.variants[0].quantity;
    expect(after).toBe(before + 1);

    // Changing the deleted line's quantity gets a clear message.
    const bad = await editLikeTheForm(created.body.data._id, (b) => {
      b.items[1].quantity = 5;
    });
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body)).toMatch(/deleted from the product/);

    // Removing the deleted line entirely is fine.
    const dropped = await editLikeTheForm(created.body.data._id, (b) => {
      b.items.splice(1, 1);
    });
    expect(dropped.status, JSON.stringify(dropped.body)).toBe(200);
    expect(dropped.body.data.items).toHaveLength(1);
  });
});

describe('Fabrics', () => {
  beforeAll(async () => {
    await clearDatabase();
    ({ auth } = await bootstrapOwner());
  });

  it('seeds the starter fabrics once, and a deleted one stays deleted', async () => {
    await runDataMigrations();
    let res = await auth(api().get('/api/fabrics')).expect(200);
    expect(res.body.data.map((f: { name: string }) => f.name)).toEqual(['Cotton', 'Crepe', 'Georgette', 'Rayon']);

    const rayon = res.body.data.find((f: { name: string }) => f.name === 'Rayon');
    await auth(api().delete(`/api/fabrics/${rayon.id}`)).expect(200);
    await runDataMigrations();
    res = await auth(api().get('/api/fabrics')).expect(200);
    expect(res.body.data.map((f: { name: string }) => f.name)).not.toContain('Rayon');
  });

  it('adds, renames and rejects case-insensitive duplicates', async () => {
    const created = await auth(api().post('/api/fabrics')).send({ name: 'Silk' }).expect(201);
    await auth(api().post('/api/fabrics')).send({ name: 'silk' }).expect(400);
    await auth(api().post('/api/fabrics')).send({ name: '  ' }).expect(400);
    const renamed = await auth(api().patch(`/api/fabrics/${created.body.data.id}`)).send({ name: 'Pure Silk' }).expect(200);
    expect(renamed.body.data.name).toBe('Pure Silk');
    await api().get('/api/fabrics').expect(401);
  });
});

describe('Reports', () => {
  beforeAll(async () => {
    await clearDatabase();
    ({ auth } = await bootstrapOwner());
  });

  it('returns a dashboard summary', async () => {
    const product = await createProduct({ designNumber: 'D600' });
    await auth(api().post('/api/invoices'))
      .send({ items: [{ productId: product._id, variantId: product.variants[0]._id, quantity: 1 }], amountPaid: 1200 })
      .expect(201);

    const res = await auth(api().get('/api/reports/dashboard')).expect(200);
    expect(res.body.data.salesToday.count).toBeGreaterThanOrEqual(1);
    expect(res.body.data.productCount).toBeGreaterThanOrEqual(1);
    // Low stock was removed from the dashboard; it lives in Reports → Inventory.
    expect(res.body.data.lowStock).toBeUndefined();
    expect(res.body.data.lowStockCount).toBeUndefined();
  });

  it('inventory report lists every low-stock variant', async () => {
    const variants = Array.from({ length: 25 }, (_, i) => ({ color: `C${i}`, size: 'Free', quantity: 0 }));
    await auth(api().post('/api/products'))
      .send({ designNumber: 'D601', name: 'Low Kurti', sellingPrice: 900, b2bPrice: 900, b2cPrice: 1200, variants })
      .expect(201);

    const inv = await auth(api().get('/api/reports/inventory')).expect(200);
    expect(inv.body.data.summary.lowStockCount).toBeGreaterThanOrEqual(25);
    expect(inv.body.data.lowStock).toHaveLength(inv.body.data.summary.lowStockCount);
  });
});

describe('Storefront Catalog & Facets', () => {
  beforeAll(async () => {
    await clearDatabase();
    ({ auth } = await bootstrapOwner());

    // Create collections: "All items" and "Festive"
    await auth(api().post('/api/collections')).send({ title: 'All items', handle: 'all-items', sortOrder: 0 }).expect(201);
    await auth(api().post('/api/collections')).send({ title: 'Festive', handle: 'festive', sortOrder: 1 }).expect(201);

    // Create products with different prices, categories, and colors
    await createProduct({
      designNumber: 'P101',
      name: 'Budget Kurti',
      category: 'Kurti',
      subCategory: 'Straight',
      b2cPrice: 500,
      colors: ['Yellow', 'Green'],
      variants: [{ color: 'Yellow', size: 'M', quantity: 5, sellingPrice: 500 }],
    });

    await createProduct({
      designNumber: 'P102',
      name: 'Luxury Lehenga',
      category: 'Lehenga',
      subCategory: 'Bridal',
      b2cPrice: 4500,
      colors: ['Pink', 'Gold'],
      variants: [{ color: 'Pink', size: 'Free', quantity: 2, sellingPrice: 4500 }],
    });

    await createProduct({
      designNumber: 'P103',
      name: 'Dual Tone Saree',
      category: 'Saree',
      b2cPrice: 1500,
      colors: ['Pink', 'Blue'],
      variants: [{ color: 'Pink & Blue', size: 'Free', quantity: 3, sellingPrice: 1500 }],
    });
  });

  it('guarantees "All items" is always at the end in /api/store/collections', async () => {
    const res = await api().get('/api/store/collections').expect(200);
    expect(res.body.data.length).toBe(2);
    const last = res.body.data[res.body.data.length - 1];
    expect(last.handle).toBe('all-items');
  });

  it('returns category-tree with counts and subcategories', async () => {
    const res = await api().get('/api/store/products/category-tree').expect(200);
    expect(Array.isArray(res.body.data)).toBe(true);
    const kurti = res.body.data.find((c: any) => c.name === 'Kurti');
    expect(kurti).toBeDefined();
    expect(kurti.count).toBe(1);
    expect(kurti.subCategories).toContain('Straight');
  });

  it('sorts accurately by effective price asc and desc', async () => {
    const asc = await api().get('/api/store/products?sort=price_asc').expect(200);
    const ascPrices = asc.body.data.map((p: any) => p.price);
    expect(ascPrices).toEqual([500, 1500, 4500]);

    const desc = await api().get('/api/store/products?sort=price_desc').expect(200);
    const descPrices = desc.body.data.map((p: any) => p.price);
    expect(descPrices).toEqual([4500, 1500, 500]);
  });

  it('filters by multiple colors and matches combo or product colors', async () => {
    // Search for Blue: should match Dual Tone Saree (Pink & Blue)
    const resBlue = await api().get('/api/store/products?color=Blue').expect(200);
    expect(resBlue.body.data.some((p: any) => p.name === 'Dual Tone Saree')).toBe(true);

    // Search for Pink,Green: matches both P101 (Green) and P102/P103 (Pink)
    const resMulti = await api().get('/api/store/products?color=Pink,Green').expect(200);
    expect(resMulti.body.data.length).toBe(3);
  });
});

