import 'dotenv/config';
import { defineConfig } from 'drizzle-kit';

const url = new URL(process.env.DATABASE_URL!);
const appTimezone = process.env.APP_TZ || 'Asia/Kolkata';
const existingOptions = url.searchParams.get('options');
url.searchParams.set('options', [existingOptions, `-c timezone=${appTimezone}`].filter(Boolean).join(' '));

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './drizzle',
  dbCredentials: { url: url.toString() },
});
