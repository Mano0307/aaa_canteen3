import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { app, login, ids } from './helpers.js';
import { resetDatabase, runSeed } from '../src/seed.js';
import { pool } from '../src/db/index.js';

let G: Awaited<ReturnType<typeof ids>>;

beforeAll(async () => {
  await resetDatabase();
  await runSeed();
  G = await ids();
});

afterAll(async () => {
  await pool.end();
});

describe('Supplier Management API', () => {
  it('allows College Admin to create a supplier', async () => {
    const admin = await login('admin@aaacet.ac.in');

    const r = await admin.post('/api/purchases/suppliers').send({
      name: 'Test Supplier One',
      phone: '9876543210',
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
      phone: '9876543210',
      email: 'supplier@test.com'
    });

    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/already exists/i);
  });

  it('does not allow students to access supplier management', async () => {
    const student = await login('student@aaacet.ac.in');

    const r = await student.get('/api/purchases/suppliers');

    expect(r.status).toBe(403);
  });
});
