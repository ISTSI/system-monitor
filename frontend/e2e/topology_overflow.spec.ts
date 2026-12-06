import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

// Wait for the viewport animation to finish, including its scheduled first frame.
async function settledViewport(page: Page): Promise<string> {
  return page.locator('.react-flow__viewport').evaluate(element => new Promise<string>((resolve, reject) => {
    let previous = ''; let stableSince = performance.now(); const started = stableSince;
    function check() {
      const current = element.getAttribute('style') ?? '';
      const now = performance.now();
      if (current !== previous) { previous = current; stableSince = now; }
      if (now - stableSince >= 250) { resolve(current); return; }
      if (now - started > 5000) { reject(new Error('Topology viewport did not settle')); return; }
      requestAnimationFrame(check);
    }
    requestAnimationFrame(check);
  }));
}

async function setUserViewport(page: Page) {
  const initial = await settledViewport(page);
  const zoom = () => page.locator('.react-flow__viewport').evaluate(element => new DOMMatrixReadOnly(getComputedStyle(element).transform).a);
  const initialZoom = await zoom();
  await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
  const zoomed = await settledViewport(page);
  expect(await zoom()).toBeGreaterThan(initialZoom);
  expect(zoomed).not.toBe(initial);
  const canvas = await page.locator('.reactflow-canvas').boundingBox();
  expect(canvas).not.toBeNull();
  const x = canvas!.x + canvas!.width - 65; const y = canvas!.y + canvas!.height / 2;
  await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x - 85, y + 25, { steps: 8 }); await page.mouse.up();
  const panned = await settledViewport(page);
  expect(panned).not.toBe(zoomed);
  return panned;
}

for (const viewport of [{ width: 1920, height: 1080 }, { width: 1280, height: 720 }]) {
  for (const rows of ['overflow', 'compact']) {
    for (const editable of [true, false]) {
      test(`service selection preserves user zoom and pan after reveal: ${rows}, ${editable ? 'editable' : 'read-only'}, ${viewport.width}x${viewport.height}`, async ({ page }) => {
        await page.setViewportSize(viewport);
        await page.goto(`/e2e/topology_overflow.harness.html?rows=${rows}`);
        await expect(page.locator('.reactflow-canvas')).toHaveAttribute('aria-busy', 'false');
        if (!editable) await page.getByRole('button', { name: 'Toggle test editing', exact: true }).click();
        await page.getByRole('button', { name: 'Reveal first A', exact: true }).click();
        await expect(page.getByTestId('selected-processes')).toHaveText('a-1');
        const retained = await setUserViewport(page);
        await page.getByRole('button', { name: 'Select process Service A 2', exact: true }).click();
        await expect(page.getByTestId('selected-processes')).toHaveText('a-2');
        expect(await settledViewport(page)).toBe(retained);
        await page.getByRole('button', { name: 'Select process Service A 1', exact: true }).click({ modifiers: ['Control'] });
        await expect(page.getByTestId('selected-processes')).toHaveText('a-2,a-1');
        expect(await settledViewport(page)).toBe(retained);
        expect(await page.getByTestId('geometry').textContent()).toBe('');
        if (editable) {
          mkdirSync(resolve('../verification/topology-selection-viewport'), { recursive: true });
          for (const theme of ['light', 'dark']) {
            await page.getByRole('button', { name: theme === 'light' ? 'Light test theme' : 'Dark test theme', exact: true }).click();
            expect(await settledViewport(page)).toBe(retained);
            await page.screenshot({ path: resolve(`../verification/topology-selection-viewport/${rows}-${viewport.width}-${theme}.png`), animations: 'disabled' });
          }
        }

        // Explicit navigation still moves the view, even for the same selection.
        await page.getByRole('button', { name: 'Reveal first A', exact: true }).click();
        const revealed = await settledViewport(page); expect(revealed).not.toBe(retained);
        const altered = await setUserViewport(page);
        await page.getByRole('button', { name: 'Reveal first A', exact: true }).click();
        expect(await settledViewport(page)).not.toBe(altered);
        const beforeFit = await setUserViewport(page);
        await page.getByRole('button', { name: 'Fit selection', exact: true }).click();
        const fittedSelection = await settledViewport(page); expect(fittedSelection).not.toBe(beforeFit);
        await page.getByRole('button', { name: 'Fit diagram', exact: true }).first().click();
        expect(await settledViewport(page)).not.toBe(fittedSelection);
      });
    }
  }
}

test('service selections preserve independent views in two pages of one browser context', async ({ page, context }) => {
  const other = await context.newPage();
  for (const current of [page, other]) {
    await current.goto('/e2e/topology_overflow.harness.html?rows=compact');
    await expect(current.locator('.reactflow-canvas')).toHaveAttribute('aria-busy', 'false');
    await current.getByRole('button', { name: 'Reveal first A', exact: true }).click();
  }
  const retained = await setUserViewport(page);
  const otherView = await setUserViewport(other);
  await page.getByRole('button', { name: 'Select process Service A 2', exact: true }).click();
  await expect(page.getByTestId('selected-processes')).toHaveText('a-2');
  expect(await settledViewport(page)).toBe(retained);
  expect(await settledViewport(other)).toBe(otherView);
  await expect(other.getByTestId('selected-processes')).toHaveText('a-1');
  await other.getByRole('button', { name: 'Select process Service A 2', exact: true }).click();
  await expect(other.getByTestId('selected-processes')).toHaveText('a-2');
  expect(await settledViewport(other)).toBe(otherView);
  expect(await settledViewport(page)).toBe(retained);
  await expect(page.getByTestId('selected-processes')).toHaveText('a-2');
});

test('79-row lists scroll independently, preserve flows at clamped endpoints and reveal semantic process selections', async ({ page }) => {
  const failures: string[] = []; page.on('pageerror', error => failures.push(error.message));
  await page.goto('/e2e/topology_overflow.harness.html');
  await expect(page.locator('.reactflow-canvas')).toHaveAttribute('aria-busy', 'false');
  const a = page.locator('[data-testid="server-process-list"][data-server-id="host-a"]');
  const b = page.locator('[data-testid="server-process-list"][data-server-id="host-b"]');
  await expect(a).toBeVisible(); await expect(b).toBeVisible();
  await expect(a.getByRole('button')).toHaveCount(79); await expect(b.getByRole('button')).toHaveCount(8);
  const lastFlow = page.locator('.react-flow__edge[data-id="last-to-last"]'); await expect(lastFlow).toBeVisible();
  const source = page.locator('.react-flow__handle[data-nodeid="host-a"][data-handleid="source:process:a-79"]');
  await expect(source).toHaveAttribute('data-proxy', 'below');
  const firstPath = await lastFlow.locator('.react-flow__edge-path').getAttribute('d');
  const viewport = await page.locator('.react-flow__viewport').getAttribute('style');
  await a.focus(); await page.keyboard.press('End'); await expect.poll(() => a.evaluate(element => element.scrollTop)).toBeGreaterThan(5000);
  await expect(source).toHaveAttribute('data-proxy', ''); await expect(lastFlow).toBeVisible();
  await expect.poll(() => lastFlow.locator('.react-flow__edge-path').getAttribute('d')).not.toBe(firstPath);
  expect(await b.evaluate(element => element.scrollTop)).toBe(0); expect(await page.locator('.react-flow__viewport').getAttribute('style')).toBe(viewport);
  await a.getByRole('button', { name: 'Select process Service A 79', exact: true }).click(); await expect(page.getByTestId('selected-processes')).toHaveText('a-79');
  await a.focus(); await page.keyboard.press('Home'); await expect.poll(() => a.evaluate(element => element.scrollTop)).toBe(0);
  await expect(page.getByTestId('selected-processes')).toHaveText('a-79'); await expect(lastFlow).toBeVisible(); await expect(source).toHaveAttribute('data-proxy', 'below');
  await page.getByRole('button', { name: 'Reveal last A', exact: true }).click(); await expect.poll(() => a.evaluate(element => element.scrollTop)).toBeGreaterThan(5000);
  await expect(a.getByRole('button', { name: 'Select process Service A 79', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Reveal first A', exact: true }).click(); await expect.poll(() => a.evaluate(element => element.scrollTop)).toBe(0);
  const rows = await a.getByRole('button').evaluateAll(elements => { const area = elements[0].closest('.server-process-scroll')!.getBoundingClientRect(); return elements.filter(element => { const box = element.getBoundingClientRect(); return box.top >= area.top - 1 && box.bottom <= area.bottom + 1; }).length; });
  expect(rows).toBe(5); expect(await page.getByTestId('geometry').textContent()).toBe('');
  mkdirSync(resolve('../verification/topology-overflow'), { recursive: true });
  for (const theme of ['light', 'dark']) { await page.getByRole('button', { name: theme === 'light' ? 'Light test theme' : 'Dark test theme', exact: true }).click(); await page.screenshot({ path: resolve(`../verification/topology-overflow/${theme}.png`), animations: 'disabled' }); }
  expect(failures).toEqual([]);
});

test('new visible-row connections retain process IDs instead of presentation server IDs', async ({ page }) => {
  await page.goto('/e2e/topology_overflow.harness.html');
  await expect(page.locator('.reactflow-canvas')).toHaveAttribute('aria-busy', 'false');
  const source = page.locator('.react-flow__handle[data-nodeid="host-a"][data-handleid="source:process:a-1"]');
  const target = page.locator('.react-flow__handle[data-nodeid="host-b"][data-handleid="target:process:b-1"]');
  await expect(source).toBeVisible(); await expect(target).toBeVisible();
  await source.dragTo(target);
  await expect(page.getByTestId('connections')).toHaveText('a-1->b-1');
});
