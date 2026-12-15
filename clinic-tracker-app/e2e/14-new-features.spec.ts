import { test, expect } from '@playwright/test';
import { login } from './helpers/auth';

test.describe('v1.3.0 features', () => {
  test.beforeEach(async ({ page }) => {
    await login(page);
  });

  test('Quarterly report shows export buttons and empty-quarter warning', async ({ page }) => {
    await page.goto('/quarterly');

    // Pick a quarter far in the past with no data
    await page.getByLabel('Year').selectOption({ index: 4 }); // oldest year in list
    await page.getByLabel('Quarter').selectOption('Q1');
    await page.getByRole('button', { name: 'Generate' }).click();

    // No-data warning should appear
    await expect(page.getByText(/No test data found/i)).toBeVisible({ timeout: 10000 });

    // Export buttons present
    await expect(page.getByRole('button', { name: /Contractor Template/i })).toBeVisible();
    await expect(page.getByRole('button', { name: /Export Data/i })).toBeVisible();
  });

  test('Quarterly report Excel export downloads a file', async ({ page }) => {
    await page.goto('/quarterly');
    await page.getByRole('button', { name: 'Generate' }).click();
    await expect(page.getByRole('button', { name: /Export Data/i })).toBeVisible({ timeout: 10000 });

    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 15000 }),
      page.getByRole('button', { name: /Export Data/i }).click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/\.xlsx$/i);
  });

  test('Patient weekly summary tab renders', async ({ page }) => {
    await page.goto('/patients');
    await page.getByRole('button', { name: 'Weekly Summary' }).click();

    await expect(page.getByText('Total Presentations')).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('Work Related')).toBeVisible();
    await expect(page.getByText('ED Referrals')).toBeVisible();
    await expect(page.getByText(/Week \(Mon.*Sun\)/)).toBeVisible();
  });

  test('SDS Manager bulk upload modal opens', async ({ page }) => {
    await page.goto('/sds');
    await page.getByRole('button', { name: 'Bulk Upload' }).click();

    await expect(page.getByText('Bulk Upload SDS / Photos')).toBeVisible();
    await expect(page.getByText(/matched to chemicals by code/i)).toBeVisible();
  });

  test('Dashboard shows SDS reviews stat card', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByText('SDS Reviews Overdue')).toBeVisible({ timeout: 10000 });
  });
});
