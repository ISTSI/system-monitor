import { expect, test, type Page, type BrowserContext } from '@playwright/test';
import { defaultGeometry, type Config } from '../src/topology';
import { serveBuiltAssets } from './ui';

const built = process.env.INSPECTOR_FULLSCREEN_BUILT === '1';

const config: Config = {
  schema_version: '2.0', project: { id: 'synthetic', name: 'Synthetic topology', description: '', revision: 1, display_timezone: 'UTC' },
  subsystems: [{ id: 'group', name: 'Test subsystem', description: '', tags: [] }],
  servers: Array.from({ length: 12 }, (_, i) => ({ id: `host-${i}`, name: `Host ${i}`, subsystem_id: 'group', description: '', tags: [] })),
  processes: Array.from({ length: 96 }, (_, i) => ({ id: `process-${i}`, name: `Service ${i}`, server_id: `host-${Math.floor(i / 8)}`, description: 'Synthetic process', tags: [], pcs_resource_name: null })),
  flows: [], views: [],
};
const geometry = defaultGeometry(config);
const frame = geometry.find(node => node.element_id === 'group')!;
frame.width = 2060; frame.height = 2460;
config.servers.forEach((server, index) => {
  const node = geometry.find(node => node.element_id === server.id)!;
  node.x = 20 + (index % 4) * 510;
  node.y = 65 + Math.floor(index / 4) * (node.height + 20);
});
config.views = [{ id: 'overview', name: 'Overview', nodes: geometry, flow_ids: [] }];

async function mockApi(context: BrowserContext, role: string, language = 'en', theme = 'light') {
  if (built) await serveBuiltAssets(context, 'http://127.0.0.1:5194');
  let workspaceCount = 0;
  const unexpected: string[] = [];
  await context.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '');
    const method = route.request().method();
    const base = '/projects/synthetic';
    const project = { project_id: 'synthetic', name: config.project.name, description: '', revision: 1, archived: false };
    let json: object;
    if (path === '/ui/bootstrap' && method === 'GET') json = { branding: 'TEST ONLY · System Inspector', demo_mode: true, default_theme_mode: theme, default_language: language, historical_demo_enabled: false };
    else if (path === '/auth/session' && method === 'GET') json = { user_id: 'test', username: 'test', display_name: 'Test', role, must_change_password: false };
    else if (path === '/me/preferences' && method === 'GET') json = { revision: 1, theme_mode: theme, language };
    else if (path === '/auth/csrf' && method === 'GET') json = { csrf_token: 'test-only' };
    else if (path === '/projects' && method === 'GET') json = { items: [project] };
    else if (path === base && method === 'GET') json = { ...project, demo: true, subsystems: [] };
    else if (path === `${base}/topology` && method === 'GET') json = { project_id: 'synthetic', revision: 1, editable: role === 'administrator', archived: false, can_undo: false, can_redo: false, config };
    else if (path === `${base}/workspaces` && method === 'POST') json = { project_id: 'synthetic', workspace_id: `test-workspace-${++workspaceCount}`, state: 'active', revision: 1, live_session_ids: [] };
    else if (path.startsWith(`${base}/workspaces/`) && path.endsWith('/detach') && method === 'POST') json = {};
    else if ([`${base}/investigations`, `${base}/bundle-investigations`].includes(path) && method === 'GET') json = { project_id: 'synthetic', items: [] };
    else { unexpected.push(`${method} ${path}`); await route.fulfill({ status: 404, json: {} }); return; }
    await route.fulfill({ json });
  });
  return { unexpected, workspaceCount: () => workspaceCount };
}

async function open(page: Page, role: string, language = 'en', theme = 'light') {
  await page.goto(built ? '/systems/synthetic/topology' : `/e2e/topology_fullscreen.harness.html?role=${role}&language=${language}&theme=${theme}`);
  await expect(page.locator('.reactflow-canvas')).toHaveAttribute('aria-busy', 'false');
  await expect(page.getByTestId('workspace-id')).toHaveText(/test-workspace-/);
}

async function assertExpanded(page: Page) {
  const panel = page.locator('.topology-area:modal');
  await expect(panel).toBeVisible();
  const viewport = page.viewportSize()!;
  const rect = (await panel.boundingBox())!;
  expect(rect).toEqual({ x: 0, y: 0, width: viewport.width, height: viewport.height });
  const canvas = (await page.locator('.reactflow-canvas').boundingBox())!;
  expect(canvas.width).toBeGreaterThanOrEqual(viewport.width - 2);
  expect(canvas.y + canvas.height).toBeCloseTo(viewport.height, 0);
  await expect(page.locator('.process-details')).toBeHidden();
  await expect(page.locator('.dependency-toolbar')).toBeHidden();
  expect(await page.evaluate(() => document.elementFromPoint(5, 5)?.closest('.topology-area') !== null)).toBe(true);
}

async function settledViewport(page: Page) {
  return page.locator('.react-flow__viewport').evaluate(element => new Promise<string>((resolve, reject) => {
    let previous = '', stableSince = performance.now(); const started = stableSince;
    function check() {
      const current = element.getAttribute('style') ?? '', now = performance.now();
      if (current !== previous) { previous = current; stableSince = now; }
      if (now - stableSince >= 250) { resolve(current); return; }
      if (now - started > 5000) { reject(new Error('Topology viewport did not settle')); return; }
      requestAnimationFrame(check);
    }
    requestAnimationFrame(check);
  }));
}

for (const role of ['administrator', 'inspector']) {
  test(`${role}: full screen enlarges the same graph and restores the workspace`, async ({ page, context }) => {
    const api = await mockApi(context, role);
    await open(page, role);
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    const canvas = page.locator('.reactflow-canvas');
    const oldCanvas = (await canvas.boundingBox())!;
    const workspace = await page.getByTestId('workspace-id').textContent();
    await page.locator('.tree-process').filter({ hasText: /^Service 0$/ }).click();
    await expect(page.locator('.process-details')).toContainText('Service 0');
    const originalViewport = await settledViewport(page);
    const graph = await canvas.elementHandle();
    const button = page.getByRole('button', { name: 'Full screen', exact: true });
    expect(await button.evaluate(element => element.previousElementSibling?.textContent)).toBe('Hide details');
    await button.click();
    await assertExpanded(page);
    expect((await canvas.boundingBox())!.height).toBeGreaterThan(oldCanvas.height);
    expect(await canvas.evaluate((element, original) => element === original, graph)).toBe(true);
    const exit = page.getByRole('button', { name: 'Exit full screen', exact: true });
    await expect(exit).toBeFocused();
    await expect(exit).toHaveAttribute('aria-pressed', 'true');
    expect(await settledViewport(page)).toBe(originalViewport);
    if (role === 'administrator') {
      await page.getByRole('button', { name: 'Add view', exact: true }).click();
      await expect(page.getByRole('dialog', { name: 'Add view' })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog', { name: 'Add view' })).toHaveCount(0);
      await expect(exit).toBeVisible();
    }
    await exit.click();
    await expect(button).toBeFocused();
    await expect(page.locator('.topology-area:modal')).toHaveCount(0);
    await expect(page.locator('.explorer')).toBeVisible();
    await expect(page.locator('.process-details')).toContainText('Service 0');
    expect(await settledViewport(page)).toBe(originalViewport);
    await page.getByRole('button', { name: 'Hide explorer' }).click();
    await page.getByRole('button', { name: 'Hide details' }).click();
    await button.click();
    await page.getByRole('button', { name: 'Fit diagram', exact: true }).first().click();
    await settledViewport(page);
    if (role === 'administrator') await page.screenshot({ path: 'test-results/topology-fullscreen/light-expanded.png' });
    await page.keyboard.press('Escape');
    await expect(button).toBeFocused();
    await expect(page.locator('.explorer')).toHaveCount(0);
    await expect(page.locator('.process-details')).toHaveCount(0);
    await expect(page.getByTestId('workspace-id')).toHaveText(workspace!);
    expect(api.workspaceCount()).toBe(1);
    expect(api.unexpected).toEqual([]);
    expect(errors).toEqual([]);
  });
}

test('Polish dark theme, tall resize and same-context window isolation', async ({ page, context }) => {
  const api = await mockApi(context, 'inspector', 'pl', 'dark');
  await open(page, 'inspector', 'pl', 'dark');
  const other = await context.newPage();
  await open(other, 'inspector', 'pl', 'dark');
  const otherWorkspace = await other.getByTestId('workspace-id').textContent();
  await page.getByRole('button', { name: 'Pełny ekran', exact: true }).click();
  await page.setViewportSize({ width: 1920, height: 1080 });
  await assertExpanded(page);
  expect((await page.locator('.graph-shell').boundingBox())!.height).toBeGreaterThan(650);
  await page.screenshot({ path: 'test-results/topology-fullscreen/dark-expanded.png' });
  await expect(other.locator('.topology-area:modal')).toHaveCount(0);
  await expect(other.getByRole('button', { name: 'Pełny ekran', exact: true })).toBeVisible();
  await page.setViewportSize({ width: 640, height: 360 });
  await assertExpanded(page);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Pełny ekran', exact: true })).toBeFocused();
  await expect(other.getByTestId('workspace-id')).toHaveText(otherWorkspace!);
  expect(api.workspaceCount()).toBe(2);
  expect(api.unexpected).toEqual([]);
});
