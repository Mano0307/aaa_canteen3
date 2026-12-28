import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is not set');

const pool = new pg.Pool({ connectionString: url });
try {
  await migrate(drizzle(pool), { migrationsFolder: './drizzle' });
  const r = await pool.query('select count(*)::int as n from drizzle.__drizzle_migrations');
  console.log(`Migrations applied. Journal rows: ${r.rows[0].n}`);
} finally {
  await pool.end();
}