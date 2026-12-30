import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { include: ["tests/**/*.test.ts"], exclude: ["dist/**"], fileParallelism: false, testTimeout: 30000, hookTimeout: 60000,
  env: { DATABASE_URL: 'postgresql://aaa:aaa_dev_pw@localhost:5432/aaacanteen_test', JWT_SECRET: 'test-secret-test-secret-test-secret-123', LOGIN_LIMIT: '1000', NODE_ENV: 'test', DEMO_PAYMENTS: 'true' } } });


