import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defaultGeometry, type Config, type Topology } from '../src/topology';
import { serveBuiltAssets, submitSignIn } from './ui';

// Real FastAPI/MariaDB and real SystemWorkspace. All models are synthetic and
// created here; no SSH, retained installation data or account-wide logout.
const origin = 'https://localhost:8457';
const root = resolve('..');
const fixturePath = process.env.INSPECTOR_E2E_INVENTORY_FIXTURE;
const fixture = fixturePath ? JSON.parse(readFileSync(fixturePath, 'utf8')) as { synthetic: boolean; origin: string; ssh_enabled: boolean } : null;
if (fixture && (!fixture.synthetic || fixture.origin !== origin || fixture.ssh_enabled !== false)) throw new Error('The SSH-disabled synthetic 8457 fixture is required.');
const evidence = resolve(process.env.INSPECTOR_E2E_TOPOLOGY_SIZING_EVIDENCE ?? resolve(root, 'verification/topology-sizing-20261117'));
const errors = new WeakMap<BrowserContext, string[]>();
const leases = new WeakMap<BrowserContext, { projectId: string; workspace: string }[]>();

test.skip(!fixture, 'Requires the explicitly generated disposable 8457 fixture.');
test.beforeEach(async ({ page, context, baseURL }) => {
  expect(baseURL).toBe(origin);
  const failures: string[] = []; errors.set(context, failures); leases.set(context, []);
  const watch = (current: Page) => current.on('pageerror', error => failures.push(error.message));
  watch(page); context.on('page', watch);
  await serveBuiltAssets(context, origin);
});
test.afterEach(async ({ page, context }) => {
  try { expect(errors.get(context)).toEqual([]); }
  finally {
    for (const lease of leases.get(context) ?? []) {
      const response = await page.request.post(`/api/v1/projects/${lease.projectId}/workspaces/${lease.workspace}/detach`, { headers: await headers(page), data: {} });
      expect(response.status()).toBe(200);
    }
  }
});

async function login(page: Page, role: 'administrator' | 'inspector') {
  const filename = process.env.INSPECTOR_E2E_ACCOUNTS;
  if (!filename || resolve(filename) !== resolve(root, '.secrets/import-topology-browser-20261117/accounts.json')) throw new Error('Generated synthetic accounts are required.');
  const account = (JSON.parse(readFileSync(filename, 'utf8')) as Record<string, { username: string; password: string }>)[role];
  await page.goto('/'); await page.getByLabel('Username', { exact: true }).fill(account.username);
  try { await page.getByLabel('Password', { exact: true }).fill(account.password); expect((await submitSignIn(page)).status()).toBe(200); }
  catch { await page.locator('input[type=password]').fill('').catch(() => {}); throw new Error('Synthetic login failed; protected values withheld.'); }
  await expect(page.getByRole('heading', { name: 'Your systems, in context.' })).toBeVisible();
}
async function headers(page: Page) {
  const response = await page.request.get('/api/v1/auth/csrf'); expect(response.status()).toBe(200);
  return { Origin: origin, 'X-CSRF-Token': (await response.json() as { csrf_token: string }).csrf_token };
}
async function topology(page: Page, projectId: string): Promise<Topology> {
  const response = await page.request.get(`/api/v1/projects/${projectId}/topology`); expect(response.status()).toBe(200);
  return await response.json() as Topology;
}
async function seed(page: Page) {
  const mutationHeaders = await headers(page);
  const created = await page.request.post('/api/v1/projects', { headers: mutationHeaders, data: { name: `Synthetic sizing ${crypto.randomUUID().slice(0, 8)}`, description: '89 synthetic processes, no SSH.' } });
  expect(created.status()).toBe(201); const { project_id: projectId } = await created.json() as { project_id: string };
  const current = await topology(page, projectId);
  const subsystem = crypto.randomUUID(), parser = crypto.randomUUID(), view = crypto.randomUUID();
  const servers = [crypto.randomUUID(), crypto.randomUUID()];
  const processIds = Array.from({ length: 89 }, () => crypto.randomUUID());
  const flow = crypto.randomUUID();
  const config: Config = {
    ...current.config,
    subsystems: [{ id: subsystem, name: 'Sizing subsystem', description: '', tags: [] }],
    servers: servers.map((id, index) => ({ id, name: `Sizing host ${index + 1}`, description: '', tags: [], subsystem_id: subsystem, connection_id: null })),
    parsers: [{ id: parser, name: 'Sizing parser', timestamp: { kind: 'iso8601_prefix', naive_timezone: 'UTC' }, correlation_markers: [] }],
    processes: processIds.map((id, index) => ({ id, name: `Sizing process ${String(index + 1).padStart(2, '0')}`, description: 'Synthetic sizing regression documentation.', tags: [], server_id: servers[index < 79 ? 0 : 1], pcs_resource_name: null, log_source: { active_path: `/var/log/synthetic-sizing/${index + 1}.log`, rotated_patterns: [], archives: [], parser_id: parser, encoding: 'utf-8', allow_symlink: false } })),
    flows: [{ id: flow, name: 'Sizing transfer', source_process_id: processIds[0], target_process_id: processIds[79], protocol: 'synthetic', description: '' }],
    views: [],
  };
  config.views = [{ id: view, name: 'Sizing overview', nodes: defaultGeometry(config), flow_ids: [flow] }];
  const saved = await page.request.put(`/api/v1/projects/${projectId}/topology`, { headers: mutationHeaders, data: { expected_revision: current.revision, config } });
  expect(saved.status()).toBe(200);
  return { projectId, config: (await saved.json() as Topology).config };
}
async function open(page: Page, projectId: string) {
  await page.goto(`/systems/${projectId}/topology?topology=physical`);
  await expect(page.getByTestId('workspace-id')).toHaveText(/^[0-9a-f-]{36}$/);
  const workspace = await page.getByTestId('workspace-id').textContent() ?? '';
  leases.get(page.context())?.push({ projectId, workspace });
  await expect(page.locator('.reactflow-canvas')).toHaveAttribute('aria-busy', 'false');
  return workspace;
}
async function stableTransform(page: Page) {
  let previous: string | null = null, repeated = 0;
  await expect.poll(async () => { const value = await page.locator('.react-flow__viewport').getAttribute('style'); repeated = value === previous ? repeated + 1 : 0; previous = value; return repeated; }).toBeGreaterThanOrEqual(2);
  return previous;
}
async function bounds(page: Page) {
  return page.evaluate(() => ({
    viewport: { width: innerWidth, height: innerHeight }, document: { width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight },
    assets: [...document.querySelectorAll<HTMLScriptElement | HTMLLinkElement>('script[src],link[rel=stylesheet]')].map(element => element instanceof HTMLScriptElement ? element.src : element.href),
    elements: [...document.querySelectorAll('.application,.workspace-page,.workspace-body,.explorer,.tree,.topology-area,.graph-shell,.reactflow-canvas,.process-details')].map(element => {
      const rect = element.getBoundingClientRect(), css = getComputedStyle(element);
      return { className: element.className, x: rect.x, y: rect.y, width: rect.width, height: rect.height, bottom: rect.bottom, scrollHeight: element.scrollHeight, clientHeight: element.clientHeight, overflow: css.overflow, minHeight: css.minHeight, flex: css.flex };
    }),
  }));
}
async function assertBounded(page: Page, desktop: boolean) {
  const actual = await bounds(page);
  expect(actual.document.height).toBeLessThanOrEqual(desktop ? actual.viewport.height + 2 : 1800);
  expect(actual.document.width).toBeLessThanOrEqual(actual.viewport.width + 2);
  const canvas = actual.elements.find(element => element.className === 'reactflow-canvas')!;
  expect(canvas.height).toBeGreaterThan(0);
  if (desktop) { expect(canvas.y).toBeGreaterThanOrEqual(0); expect(canvas.bottom).toBeLessThanOrEqual(actual.viewport.height + 2); }
  return actual;
}
async function capture(page: Page, name: string, desktop: boolean) {
  mkdirSync(evidence, { recursive: true });
  const actual = await bounds(page);
  writeFileSync(resolve(evidence, `${name}.json`), JSON.stringify(actual, null, 2));
  await page.screenshot({ path: resolve(evidence, `${name}.png`), animations: 'disabled' });
  await assertBounded(page, desktop);
}

for (const role of ['administrator', 'inspector'] as const) for (const viewport of [{ width: 1920, height: 1080 }, { width: 1280, height: 720 }, { width: 640, height: 360 }]) {
  test(`89-process topology remains bounded for ${role} at ${viewport.width}x${viewport.height}`, async ({ page, browser, context }) => {
    test.setTimeout(120000);
    // Seed as Administrator before switching to the role under investigation.
    const admin = await browser.newContext({ baseURL: origin, ignoreHTTPSErrors: true });
    let seeded: Awaited<ReturnType<typeof seed>>;
    try { const adminPage = await admin.newPage(); await serveBuiltAssets(admin, origin); await login(adminPage, 'administrator'); seeded = await seed(adminPage); }
    finally { await admin.close(); }
    await page.setViewportSize(viewport); await login(page, role);
    const workspace = await open(page, seeded.projectId);
    const before = (await topology(page, seeded.projectId)).config;
    if (role === 'administrator') expect(before).toEqual(seeded.config);
    const name = `${role}-${viewport.width}x${viewport.height}`;
    const desktop = viewport.width >= 1000;
    await capture(page, `${name}-initial`, desktop);
    const tree = page.locator('.explorer .tree');
    expect(await tree.evaluate(element => element.scrollHeight)).toBeGreaterThan(await tree.evaluate(element => element.clientHeight));
    const beforeTree = await stableTransform(page);
    await tree.evaluate(element => { element.scrollTop = element.scrollHeight; });
    await expect.poll(() => tree.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
    expect(await stableTransform(page)).toBe(beforeTree);
    await page.getByRole('button', { name: 'Fit diagram', exact: true }).first().click();
    await stableTransform(page);
    await page.locator('.tree-process').filter({ hasText: 'Sizing process 89' }).click();
    await expect(page.locator('.process-details')).toContainText('Sizing process 89');
    await page.getByRole('button', { name: 'Fit selection', exact: true }).click();
    await stableTransform(page);
    const selected = page.locator('.react-flow .process-card[aria-pressed=true]');
    await expect(selected).toHaveCount(1);
    // At 200% the bounded graph is taller than the browser. Ordinary page
    // scrolling must be able to reach the selected row after fitting it.
    if (!desktop) await selected.scrollIntoViewIfNeeded();
    await expect(selected).toBeInViewport();
    await capture(page, `${name}-selected`, desktop);
    await page.getByRole('button', { name: 'Hide explorer', exact: true }).click();
    await expect(page.locator('.explorer')).toHaveCount(0);
    await page.getByRole('button', { name: 'Hide details', exact: true }).click();
    await expect(page.locator('.process-details')).toHaveCount(0);
    await page.getByRole('button', { name: 'Fit diagram', exact: true }).first().click(); await stableTransform(page);
    await capture(page, `${name}-panels-hidden`, desktop);
    if (viewport.width === 1920) {
      await page.setViewportSize({ width: 1920, height: 2160 });
      await capture(page, `${name}-tall-window`, true);
      expect((await page.locator('.graph-shell').boundingBox())!.height).toBeLessThanOrEqual(650);
    }
    await page.getByRole('button', { name: 'Show explorer', exact: true }).click();
    await page.getByRole('button', { name: 'Show details', exact: true }).click();
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.getByRole('button', { name: 'Fit diagram', exact: true }).first().click(); await stableTransform(page);
    await capture(page, `${name}-resized`, true);
    await expect(page.getByTestId('workspace-id')).toHaveText(workspace);
    expect((await topology(page, seeded.projectId)).config).toEqual(before);
    if (viewport.width === 1920) {
      const duplicate = await context.newPage(); await duplicate.setViewportSize({ width: 1280, height: 720 });
      try {
        expect(await open(duplicate, seeded.projectId)).not.toBe(workspace);
        const duplicateTransform = await stableTransform(duplicate);
        await page.getByRole('button', { name: 'Hide explorer', exact: true }).click();
        await expect(duplicate.locator('.explorer')).toBeVisible();
        expect(await duplicate.locator('.tree').evaluate(element => element.scrollTop)).toBe(0);
        expect(await stableTransform(duplicate)).toBe(duplicateTransform);
        await capture(duplicate, `${name}-duplicate`, true);
      } finally { await duplicate.close(); }
    }
  });
}
