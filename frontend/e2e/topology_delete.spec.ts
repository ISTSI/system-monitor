import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defaultGeometry, type Config, type Topology } from '../src/topology';
import { serveBuiltAssets, submitSignIn } from './ui';

// Real FastAPI/MariaDB tests. Every mutable model below is created by this spec.
const origin = 'https://localhost:8457';
const root = resolve('..');
const fixturePath = process.env.INSPECTOR_E2E_INVENTORY_FIXTURE;
const fixture = fixturePath ? JSON.parse(readFileSync(fixturePath, 'utf8')) as { synthetic: boolean; origin: string; ssh_enabled: boolean } : null;
if (fixture && (!fixture.synthetic || fixture.origin !== origin || fixture.ssh_enabled !== false)) throw new Error('The SSH-disabled synthetic 8457 fixture is required.');
const evidence = resolve(process.env.INSPECTOR_E2E_LOGICAL_DELETE_EVIDENCE ?? resolve(root, 'verification/topology-delete-key-20261117'));
const errors = new WeakMap<BrowserContext, string[]>();
const workspaces = new WeakMap<BrowserContext, { projectId: string; workspace: string }[]>();

test.skip(!fixture, 'Requires the explicitly generated disposable 8457 fixture.');
test.beforeEach(async ({ page, context, baseURL }) => {
  expect(baseURL).toBe(origin);
  const failures: string[] = []; errors.set(context, failures);
  workspaces.set(context, []);
  const watch = (current: Page) => current.on('pageerror', error => failures.push(error.message));
  watch(page); context.on('page', watch);
  await serveBuiltAssets(context, origin);
});
test.afterEach(async ({ page, context }) => {
  try { expect(errors.get(context)).toEqual([]); }
  finally {
    // Release only this test's page leases; account logout revokes manual sessions.
    for (const item of workspaces.get(context) ?? []) {
      const detached = await page.request.post(`/api/v1/projects/${item.projectId}/workspaces/${item.workspace}/detach`, { headers: await headers(page), data: {} });
      expect(detached.status()).toBe(200);
    }
  }
});

async function login(page: Page, role: 'administrator' | 'inspector') {
  const filename = process.env.INSPECTOR_E2E_ACCOUNTS;
  if (!filename || resolve(filename) !== resolve(root, '.secrets/import-topology-browser-20261117/accounts.json')) throw new Error('Generated synthetic accounts are required.');
  const account = (JSON.parse(readFileSync(filename, 'utf8')) as Record<string, { username: string; password: string }>)[role];
  await page.goto('/'); await page.getByLabel('Username', { exact: true }).fill(account.username);
  try {
    await page.getByLabel('Password', { exact: true }).fill(account.password);
    expect((await submitSignIn(page)).status()).toBe(200);
  } catch {
    await page.locator('input[type=password]').fill('').catch(() => {});
    throw new Error('Synthetic login failed; protected values withheld.');
  }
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

async function seed(page: Page, count: number) {
  const mutationHeaders = await headers(page);
  const created = await page.request.post('/api/v1/projects', { headers: mutationHeaders, data: { name: `Synthetic Delete key ${count} ${crypto.randomUUID().slice(0, 8)}`, description: 'Test-only deletion/undo fixture; no SSH.' } });
  expect(created.status()).toBe(201);
  const { project_id: projectId } = await created.json() as { project_id: string };
  const current = await topology(page, projectId);
  const subsystem = crypto.randomUUID(), server = crypto.randomUUID(), parser = crypto.randomUUID(), view = crypto.randomUUID();
  const processIds = Array.from({ length: count }, () => crypto.randomUUID());
  const flow = crypto.randomUUID();
  const config: Config = {
    ...current.config,
    subsystems: [{ id: subsystem, name: 'Delete test subsystem', description: '', tags: [] }],
    servers: [{ id: server, name: 'Delete test host', description: '', tags: [], subsystem_id: subsystem, connection_id: null }],
    parsers: [{ id: parser, name: 'Delete test parser', timestamp: { kind: 'iso8601_prefix', naive_timezone: 'UTC' }, correlation_markers: [] }],
    processes: processIds.map((id, index) => ({ id, name: `Delete test process ${index + 1}`, description: 'Created only by keyboard deletion tests.', tags: [], server_id: server, pcs_resource_name: null, log_source: { active_path: `/var/log/synthetic-delete/${index + 1}.log`, rotated_patterns: [], archives: [], parser_id: parser, encoding: 'utf-8', allow_symlink: false } })),
    flows: [{ id: flow, name: 'Delete test transfer', source_process_id: processIds[0], target_process_id: processIds[1], protocol: 'synthetic', description: '' }],
    views: [],
  };
  config.views = [{ id: view, name: 'Delete test overview', nodes: defaultGeometry(config), flow_ids: [flow] }];
  const saved = await page.request.put(`/api/v1/projects/${projectId}/topology`, { headers: mutationHeaders, data: { expected_revision: current.revision, config } });
  expect(saved.status()).toBe(200);
  return { projectId, processIds, server, flow, config: (await saved.json() as Topology).config };
}

async function open(page: Page, projectId: string) {
  await page.goto(`/systems/${projectId}/topology?topology=physical`);
  await expect(page.locator('.reactflow-canvas')).toHaveAttribute('aria-busy', 'false');
  await expect(page.getByTestId('workspace-id')).toHaveText(/^[0-9a-f-]{36}$/);
  const workspace = await page.getByTestId('workspace-id').textContent() ?? '';
  workspaces.get(page.context())?.push({ projectId, workspace });
  return workspace;
}

function processButton(page: Page, index: number) {
  return page.locator('.react-flow').getByRole('button', { name: `Select process Delete test process ${index}`, exact: true });
}

async function flushKeys(page: Page) {
  await page.evaluate(() => new Promise<void>(resolveFrame => requestAnimationFrame(() => requestAnimationFrame(() => resolveFrame()))));
}

async function screenshot(page: Page, name: string) {
  mkdirSync(evidence, { recursive: true });
  await page.screenshot({ path: resolve(evidence, name + '.png'), animations: 'disabled' });
}

for (const count of [2, 6]) test(`Delete previews, cancels, confirms and undoes one process in ${count > 5 ? 'overflow rows' : 'ordinary nodes'}`, async ({ page, context }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await login(page, 'administrator');
  const seeded = await seed(page, count);
  const workspace = await open(page, seeded.projectId);
  await expect(page.getByTestId('server-process-list')).toHaveCount(count > 5 ? 1 : 0);
  const duplicate = await context.newPage(); await duplicate.setViewportSize({ width: 1920, height: 1080 });
  try {
    expect(await open(duplicate, seeded.projectId)).not.toBe(workspace);
    await processButton(duplicate, 2).click();
    let previews = 0;
    page.on('request', request => { if (request.url().endsWith('/topology/delete-preview')) previews++; });
    await processButton(page, 1).click();
    await page.locator('.react-flow__pane').click({ position: { x: 5, y: 5 } });
    await expect(processButton(page, 1)).toHaveAttribute('aria-pressed', 'false');
    await processButton(page, 1).press('Delete'); await flushKeys(page); expect(previews).toBe(0);
    const search = page.getByRole('textbox', { name: 'Search this system', exact: true });
    await search.fill('abc'); await search.press('Home'); await search.press('Delete');
    await expect(search).toHaveValue('bc'); await search.fill('');
    await flushKeys(page); expect(previews).toBe(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await processButton(page, 1).click(); await processButton(page, 1).press('Control+Delete');
    await processButton(page, 1).dispatchEvent('keydown', { key: 'Delete', repeat: true, bubbles: true });
    await flushKeys(page); expect(previews).toBe(0);
    await processButton(page, 2).click({ modifiers: ['Control'] });
    await expect(page.locator('.react-flow .process-card[aria-pressed=true]')).toHaveCount(2);
    await processButton(page, 2).press('Delete'); await flushKeys(page); expect(previews).toBe(0);
    await processButton(page, 1).click();
    const previewResponse = page.waitForResponse(response => response.url().endsWith('/topology/delete-preview'));
    await page.keyboard.press('Delete'); expect((await previewResponse).status()).toBe(200);
    const dialog = page.getByRole('dialog', { name: 'Delete impact preview', exact: true });
    await expect(dialog).toBeVisible(); await expect(dialog).toContainText('Delete test process 1');
    await expect(dialog.locator('dt').filter({ hasText: 'Removed flows' }).locator('..')).toContainText('1');
    expect(previews).toBe(1); expect((await topology(page, seeded.projectId)).config).toEqual(seeded.config);
    await expect(duplicate.getByRole('dialog')).toHaveCount(0); await expect(processButton(duplicate, 2)).toHaveAttribute('aria-pressed', 'true');
    await screenshot(page, `administrator-${count}-delete-preview`);
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toHaveCount(0); expect((await topology(page, seeded.projectId)).config).toEqual(seeded.config);
    await processButton(page, 1).click(); await page.keyboard.press('Delete'); await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Confirm deletion', exact: true }).click();
    await expect(dialog).toHaveCount(0); await expect(processButton(page, 1)).toHaveCount(0);
    const deleted = await topology(page, seeded.projectId);
    expect(deleted.config.processes.map(item => item.id)).toEqual(seeded.processIds.slice(1));
    expect(deleted.config.flows).toEqual([]); expect(deleted.config.views[0].nodes.some(node => node.element_id === seeded.processIds[0])).toBe(false);
    expect(deleted.config.logical_flows).toEqual(seeded.config.logical_flows);
    expect(deleted.config.logical_processes?.some(group => group.instance_ids.includes(seeded.processIds[0]))).toBe(false);
    await expect(duplicate.getByRole('dialog')).toHaveCount(0); await expect(processButton(duplicate, 2)).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(processButton(page, 1)).toBeVisible();
    const restored = await topology(page, seeded.projectId);
    expect(restored.config.processes).toEqual(seeded.config.processes); expect(restored.config.flows).toEqual(seeded.config.flows); expect(restored.config.views).toEqual(seeded.config.views);
    await expect(page.getByTestId('workspace-id')).toHaveText(workspace);
  } finally { await duplicate.close(); }
});

test('Inspector Delete does not preview or change shared topology', async ({ page, browser }) => {
  const admin = await browser.newContext({ baseURL: origin, ignoreHTTPSErrors: true });
  const adminPage = await admin.newPage();
  let seeded: Awaited<ReturnType<typeof seed>>;
  try { await login(adminPage, 'administrator'); seeded = await seed(adminPage, 6); }
  finally { await admin.close(); }
  await login(page, 'inspector'); await open(page, seeded.projectId);
  const before = await topology(page, seeded.projectId);
  let previews = 0; page.on('request', request => { if (request.url().endsWith('/topology/delete-preview')) previews++; });
  await processButton(page, 1).click(); await page.keyboard.press('Delete'); await flushKeys(page);
  expect(previews).toBe(0); await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(processButton(page, 1)).toHaveAttribute('aria-pressed', 'true');
  expect((await topology(page, seeded.projectId)).config).toEqual(before.config);
  await expect(page.getByRole('button', { name: 'Delete selected', exact: true })).toHaveCount(0);
  await screenshot(page, 'inspector-delete-ignored');
});
