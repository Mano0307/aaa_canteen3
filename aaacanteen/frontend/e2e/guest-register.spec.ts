import { test, expect } from '@playwright/test';

test.describe('Register page guest and staff flows', () => {
  test('Continue as Guest button is visible and opens home / with no account form', async ({ page }) => {
    await page.goto('/register');
    const guestBtn = page.getByRole('button', { name: 'Continue as Guest', exact: true });
    await expect(guestBtn).toBeVisible();
    await guestBtn.click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByLabel('Full name')).toHaveCount(0);
  });

  test('Staff tab lists canteens of the college', async ({ page }) => {
    await page.goto('/register?role=staff');
    const select = page.getByLabel('Canteen');
    await expect(select).toBeVisible();
    await expect(page.getByText('No canteens found for this college')).toHaveCount(0);
    const options = await select.locator('option').allTextContents();
    const nonPlaceholder = options.filter((o) => o && !o.includes('Select canteen'));
    expect(nonPlaceholder.length).toBeGreaterThan(0);
  });

  test('selecting Staff on /register does not send POST /api/auth/register', async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    let registerCalls = 0;
    page.on('request', (req) => {
      if (req.url().includes('/api/auth/register')) registerCalls++;
    });
    await page.goto('/register');
    await page.getByRole('tab', { name: 'Staff' }).click();
    await expect(page.getByLabel('Canteen')).toBeVisible();
    expect(registerCalls).toBe(0);
    await context.close();
  });
});
