import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { app, login, ids } from './helpers.js';
import { resetDatabase, runSeed } from '../src/seed.js';
import { db, pool, schema } from '../src/db/index.js';
import { eq } from 'drizzle-orm';

let G: Awaited<ReturnType<typeof ids>>;
let testIngredientId: string;
let testSupplierId: string;
let testPurchaseId: string;

beforeAll(async () => {
  await resetDatabase();
  await runSeed();
  G = await ids();

  const admin = await login('admin@aaacet.ac.in');

  const supplier = await admin.post('/api/purchases/suppliers').send({
    name: 'Purchase Test Supplier',
    phone: '9876543210',
    email: 'purchase-test@test.com'
  });

  if (supplier.status !== 201) {
    throw new Error(JSON.stringify(supplier.body));
  }

  testSupplierId = supplier.body.id;

  const ingredient = await admin
    .post(`/api/canteens/${G.oxford.id}/ingredients`)
    .send({
      name: 'Purchase Test Rice',
      unit: 'kg',
      minThreshold: 5
    });

  if (ingredient.status !== 201) {
    throw new Error(JSON.stringify(ingredient.body));
  }

  testIngredientId = ingredient.body.id;
});

afterAll(async () => {
  await pool.end();
});

describe('Supplier Management API', () => {
  it('allows College Admin to create a supplier', async () => {
    const admin = await login('admin@aaacet.ac.in');

    const r = await admin.post('/api/purchases/suppliers').send({
      name: 'Test Supplier One',
      phone: '9876501234',
      email: 'supplier@test.com'
    });

    expect(r.status).toBe(201);
    expect(r.body.name).toBe('Test Supplier One');
    expect(r.body.collegeId).toBe(G.college.id);
  });

  it('lists suppliers belonging to the college', async () => {
    const admin = await login('admin@aaacet.ac.in');

    const r = await admin.get('/api/purchases/suppliers');

    expect(r.status).toBe(200);
    expect(r.body.some((s: any) => s.name === 'Test Supplier One')).toBe(true);
  });

  it('rejects duplicate suppliers in the same college', async () => {
    const admin = await login('admin@aaacet.ac.in');

    const r = await admin.post('/api/purchases/suppliers').send({
      name: 'Test Supplier One',
      phone: '9876501234',
      email: 'supplier@test.com'
    });

    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/already exists/i);
  });

  it('rejects invalid supplier phone numbers', async () => {
  const admin = await login('admin@aaacet.ac.in');

  const r = await admin.post('/api/purchases/suppliers').send({
    name: 'Invalid Phone Supplier',
    phone: '12345678901234567890',
    email: 'invalid-phone@test.com'
  });

  expect(r.status).toBe(400);
});

it('rejects duplicate supplier phone numbers in the same college', async () => {
  const admin = await login('admin@aaacet.ac.in');

  const r = await admin.post('/api/purchases/suppliers').send({
    name: 'Another Supplier',
    phone: '9876501234',
    email: 'another-supplier@test.com'
  });

  expect(r.status).toBe(400);
  expect(r.body.error).toMatch(/phone number already exists/i);
});

  it('does not allow students to access supplier management', async () => {
    const student = await login('student@aaacet.ac.in');

    const r = await student.get('/api/purchases/suppliers');

    expect(r.status).toBe(403);
  });
});
describe('Purchase Management API', () => {
  it('creates a purchase order in DRAFT status', async () => {
  const admin = await login('admin@aaacet.ac.in');

  const r = await admin.post('/api/purchases').send({
    canteenId: G.oxford.id,
    supplierId: testSupplierId,
    items: [
      {
        ingredientId: testIngredientId,
        quantity: 10,
        unitCost: 50
      }
    ]
  });

  expect(r.status).toBe(201);
  expect(r.body.status).toBe('DRAFT');
  expect(r.body.items).toHaveLength(1);

  testPurchaseId = r.body.id;
});
it('changes a DRAFT purchase to ORDERED status', async () => {
  const admin = await login('admin@aaacet.ac.in');

  const r = await admin
    .patch(`/api/purchases/${testPurchaseId}/order`)
    .send({});

  expect(r.status).toBe(200);
  expect(r.body.status).toBe('ORDERED');
});
it('receives an ORDERED purchase and updates ingredient stock', async () => {
  const admin = await login('admin@aaacet.ac.in');

  const r = await admin
    .patch(`/api/purchases/${testPurchaseId}/receive`)
    .send({});

  expect(r.status).toBe(200);
  expect(r.body.purchase.status).toBe('RECEIVED');
  expect(r.body.receivedItems).toHaveLength(1);
  expect(r.body.receivedItems[0].ingredientId).toBe(testIngredientId);
  expect(r.body.receivedItems[0].received).toBe(10);
  expect(r.body.receivedItems[0].closingStock).toBe(10);
});
it('prevents receiving the same purchase twice', async () => {
  const admin = await login('admin@aaacet.ac.in');

  const r = await admin
    .patch(`/api/purchases/${testPurchaseId}/receive`)
    .send({});

  expect(r.status).toBe(400);
  expect(r.body.error).toMatch(/only ORDERED purchases can be received/i);
});
it('creates inventory records after receiving a purchase', async () => {
  const [ingredient] = await db
    .select()
    .from(schema.ingredients)
    .where(eq(schema.ingredients.id, testIngredientId));

  const batches = await db
    .select()
    .from(schema.inventoryBatches)
    .where(eq(schema.inventoryBatches.ingredientId, testIngredientId));

  const transactions = await db
    .select()
    .from(schema.stockTransactions)
    .where(eq(schema.stockTransactions.referenceId, testPurchaseId));

  const dailyEntries = await db
    .select()
    .from(schema.dailyStockEntries)
    .where(eq(schema.dailyStockEntries.ingredientId, testIngredientId));

  expect(Number(ingredient.currentQty)).toBe(10);
  expect(batches.length).toBe(1);
  expect(Number(batches[0].quantity)).toBe(10);
  expect(transactions.some((t) => t.type === 'RECEIVED')).toBe(true);
  expect(dailyEntries.some((entry) => Number(entry.received) === 10)).toBe(true);
});
});
