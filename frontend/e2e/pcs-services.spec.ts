import { expect, test } from '@playwright/test';

for (const theme of ['light', 'dark']) {
  test('PCS source selection is cluster-specific in ' + theme, async ({ page }) => {
    await page.goto('/e2e/pcs-services.harness.html?role=' + (theme === 'light' ? 'inspector' : 'administrator'));
    await page.locator('html').evaluate((el, value) => el.dataset.theme = value, theme);
    await page.locator('.pcs-services summary').click();
    const groups = page.locator('.pcs-services li');
    await expect(groups).toHaveCount(2);
    await expect(groups.first()).toContainText('Node A, Node B');
    await groups.first().getByRole('button', { name: 'Inspect service on all configured nodes' }).click();
    await expect(page.locator('output')).toHaveText('history:source-a,source-b');
    await groups.first().getByRole('button', { name: 'Monitor service on all configured nodes' }).click();
    await expect(page.locator('output')).toHaveText('monitor:source-a,source-b');
    await groups.last().getByRole('button', { name: 'Inspect service on all configured nodes' }).click();
    await expect(page.locator('output')).toHaveText('history:source-c');
    await page.getByRole('button', { name: 'Disable monitor' }).click();
    await expect(groups.first().getByRole('button', { name: 'Monitor service on all configured nodes' })).toBeDisabled();
    await page.screenshot({ path: '../test-results/pcs-services-' + theme + '.png' });
  });
}
