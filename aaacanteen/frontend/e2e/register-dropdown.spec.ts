import { test, expect } from '@playwright/test';

test.describe('Register dropdown and guest canteen page', () => {
  test('Staff tab lists Oxford Block Canteen and Cambridge Block Canteen', async ({ page }) => {
    await page.goto('/register');
    await page.getByRole('tab', { name: 'Staff' }).click();
    await expect(page.getByText(/No canteens found|Could not load/)).toHaveCount(0);
    const select = page.getByLabel('Canteen');
    await expect(select).toBeVisible();
    const options = await select.locator('option').allTextContents();
    expect(options.some((o) => o.includes('Oxford Block Canteen'))).toBe(true);
    expect(options.some((o) => o.includes('Cambridge Block Canteen'))).toBe(true);
  });

  test('Continue as Guest lands on /canteens with Choose your canteen and canteen links', async ({ page }) => {
    await page.goto('/register');
    await page.getByRole('button', { name: 'Continue as Guest', exact: true }).click();
    await expect(page).toHaveURL(/\/canteens$/);
    await expect(page.getByRole('heading', { name: 'Choose your canteen' })).toBeVisible();
    const canteenLink = page.locator('a[href^="/c/"], a[href^="/guest/dashboard/"]').first();
    await expect(canteenLink).toBeVisible();
  });
});
