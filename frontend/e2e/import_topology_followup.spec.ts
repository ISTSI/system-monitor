import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { serveBuiltAssets, setAppearance, submitSignIn, systemAction } from './ui';
import type { Config, Topology } from '../src/topology';
import type { InventoryPreview } from '../src/inventory';

// Real API/browser tests run only against an explicitly generated disposable fixture.
const root = resolve('..');
const fixturePath = process.env.INSPECTOR_E2E_INVENTORY_FIXTURE;
const fixture = fixturePath ? JSON.parse(readFileSync(fixturePath, 'utf8')) as { synthetic: boolean; origin: string; ssh_enabled: boolean } : null;
if (fixture && (!fixture.synthetic || fixture.origin !== 'https://localhost:8457' || fixture.ssh_enabled !== false)) throw new Error('A generated SSH-disabled disposable topology fixture is required.');
const evidence = resolve(process.env.INSPECTOR_E2E_TOPOLOGY_REPORT_DIR ?? resolve(root, 'verification/import-topology-followup-20261117'));
function caseEvidence() { return resolve(evidence, test.info().title.includes('79-service') ? test.info().title.includes('1920') ? '1920' : '1280' : 'staged-subsystem'); }
const failures = new WeakMap<BrowserContext, string[]>();
const external = new WeakMap<BrowserContext, string[]>();
test.skip(!fixture, 'Requires the explicitly generated SSH-disabled disposable import/topology fixture.');

test.beforeEach(async ({ page, context, baseURL }) => {
  expect(baseURL).toBe(fixture!.origin);
  const errors: string[] = []; failures.set(context, errors);
  const watch = (current: Page) => current.on('pageerror', error => errors.push(error.message));
  watch(page); context.on('page', watch);
  const blocked: string[] = []; external.set(context, blocked);
  await context.grantPermissions(['local-network-access'], { origin: baseURL! });
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === baseURL) return route.fallback();
    blocked.push(url.origin); return route.abort();
  });
  await serveBuiltAssets(context, baseURL!);
});

test.afterEach(async ({ page, context, baseURL }) => {
  try { expect(failures.get(context)).toEqual([]); expect(external.get(context)).toEqual([]); }
  finally {
    if ((await page.request.get('/api/v1/auth/session')).status() === 200) {
      const headers = await mutationHeaders(page, baseURL!);
      expect((await page.request.post('/api/v1/auth/logout', { headers, data: {} })).status()).toBe(200);
    }
  }
});

async function mutationHeaders(page: Page, origin: string) {
  const response = await page.request.get('/api/v1/auth/csrf'); expect(response.status()).toBe(200);
  const { csrf_token } = await response.json() as { csrf_token: string };
  return { Origin: origin, 'X-CSRF-Token': csrf_token };
}

async function login(page: Page, role: 'administrator' | 'inspector') {
  const filename = process.env.INSPECTOR_E2E_ACCOUNTS;
  if (!filename) throw new Error('The protected synthetic account fixture is required.');
  const account = (JSON.parse(readFileSync(filename, 'utf8')) as Record<string, { username: string; password: string }>)[role];
  await page.goto('/'); await page.getByLabel('Username', { exact: true }).fill(account.username);
  try { await page.getByLabel('Password', { exact: true }).fill(account.password); expect((await submitSignIn(page)).status()).toBe(200); }
  catch { await page.locator('input[type=password]').fill('').catch(() => {}); throw new Error('Synthetic sign-in failed; protected values withheld.'); }
  await expect(page.getByRole('heading', { name: 'Your systems, in context.' })).toBeVisible();
}

async function topology(page: Page, projectId: string): Promise<Topology> {
  const response = await page.request.get(`/api/v1/projects/${projectId}/topology`); expect(response.status()).toBe(200);
  return await response.json() as Topology;
}

async function seededSystem(page: Page, origin: string, name: string) {
  const headers = await mutationHeaders(page, origin);
  const created = await page.request.post('/api/v1/projects', { headers, data: { name: `${name} ${crypto.randomUUID().slice(0, 8)}`, description: 'Synthetic import/topology regression; no SSH.' } });
  expect(created.status()).toBe(201); const { project_id: projectId } = await created.json() as { project_id: string };
  const current = await topology(page, projectId);
  const subsystemId = crypto.randomUUID(), parserId = crypto.randomUUID(), serverId = crypto.randomUUID(), processId = crypto.randomUUID(), viewId = crypto.randomUUID();
  const config: Config = {
    ...current.config,
    subsystems: [{ id: subsystemId, name: 'Payments services', description: 'Retained shared subsystem documentation.', tags: [] }],
    parsers: [{ id: parserId, name: 'ISO UTC timestamps', timestamp: { kind: 'iso8601_prefix', naive_timezone: 'UTC' }, correlation_markers: [] }],
    servers: [{ id: serverId, name: 'Existing named host', subsystem_id: subsystemId, connection_id: null, description: 'Retained host documentation.', tags: [] }],
    processes: [{ id: processId, name: 'Existing worker', server_id: serverId, pcs_resource_name: null, description: 'Existing process.', tags: [], log_source: { active_path: '/var/log/synthetic-existing/app.log', rotated_patterns: [], archives: [], parser_id: parserId, encoding: 'utf-8', allow_symlink: false } }],
    flows: [],
    views: [{ id: viewId, name: 'Operations diagram', flow_ids: [], nodes: [
      { element_id: subsystemId, x: 0, y: 0, width: 1020, height: 600, collapsed: false },
      { element_id: serverId, x: 24, y: 60, width: 450, height: 250, collapsed: false },
      { element_id: processId, x: 20, y: 55, width: 400, height: 72, collapsed: false },
    ] }],
  };
  const saved = await page.request.put(`/api/v1/projects/${projectId}/topology`, { headers, data: { expected_revision: current.revision, config } }); expect(saved.status()).toBe(200);
  const result = await saved.json() as Topology;
  return { projectId, subsystemId, parserId, serverId, processId, viewId, config: result.config };
}

async function openSystem(page: Page, projectId: string) {
  await page.goto(`/systems/${projectId}/topology?topology=physical`);
  await expect(page.getByTestId('workspace-id')).toHaveText(/^[0-9a-f-]{36}$/);
  await expect(page.getByRole('combobox', { name: 'Named view', exact: true })).toHaveValue(/^[0-9a-f-]{36}$/);
  await expect(page.locator('.reactflow-canvas')).toHaveAttribute('aria-busy', 'false');
  return await page.getByTestId('workspace-id').innerText();
}

async function screenshot(page: Page, name: string) {
  mkdirSync(resolve(caseEvidence(), 'screenshots'), { recursive: true });
  await page.screenshot({ path: resolve(caseEvidence(), 'screenshots', `${name}.png`), animations: 'disabled' });
}

async function importWorkers(page: Page, system: Awaited<ReturnType<typeof seededSystem>>) {
  const payload = {
    format: 'system-inspector-server', schema_version: '1.0',
    server: { id: 'synthetic-loaded-host', name: 'Imported application host', address: '192.0.2.79', user: 'logreader', subsystem_id: system.subsystemId },
    services: Array.from({ length: 79 }, (_, index) => ({ id: `worker-${String(index + 1).padStart(3, '0')}`, name: `Synthetic worker ${String(index + 1).padStart(3, '0')}`, log_source: { active_path: `/var/log/synthetic/workers/${index + 1}.log`, rotated_patterns: [], archives: [], parser_id: system.parserId, encoding: 'utf-8', allow_symlink: false } })),
  };
  await systemAction(page, 'Import server JSON');
  const dialog = page.getByRole('dialog', { name: 'Import server JSON', exact: true });
  await dialog.getByLabel('New inventory source name', { exact: true }).fill('Synthetic worker exports');
  await dialog.getByRole('button', { name: 'Create inventory source', exact: true }).click();
  await dialog.getByLabel('Server JSON file', { exact: true }).setInputFiles({ name: 'synthetic-79-services.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(payload)) });
  const uploading = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/inventory/uploads') && response.request().method() === 'POST');
  await dialog.getByRole('button', { name: 'Upload and inspect files', exact: true }).click(); expect((await uploading).status()).toBe(200);
  const parsing = page.waitForResponse(response => response.url().endsWith('/inventory/parse'));
  await dialog.getByRole('button', { name: 'Parse selected sources', exact: true }).click(); expect((await parsing).status()).toBe(200);
  await expect(dialog.getByRole('heading', { name: 'Imported application host', exact: true })).toBeVisible();
  const hostSubsystem = dialog.getByRole('combobox', { name: /Subsystem for host/ });
  await expect(hostSubsystem.locator(`option[value="${system.subsystemId}"]`)).toHaveText('Payments services');
  await hostSubsystem.selectOption(system.subsystemId);
  await expect(hostSubsystem.locator('option:checked')).toHaveText('Payments services');
  await expect(dialog.getByRole('combobox', { name: /Map parser for/ }).locator(`option[value="${system.parserId}"]`)).toHaveText('ISO UTC timestamps');
  await screenshot(page, 'named-import-mapping-light');
  const previewing = page.waitForResponse(response => response.url().endsWith('/inventory/preview'));
  await dialog.getByRole('button', { name: 'Preview exact changes', exact: true }).click();
  const response = await previewing; expect(response.status()).toBe(200); const preview = await response.json() as InventoryPreview;
  expect(preview.can_commit).toBe(true); expect(preview.process_count).toBe(79);
  const records = dialog.getByTestId('inventory-diff').locator('article');
  await expect(records.first().getByTestId('inventory-record-name')).toHaveText('Imported application host');
  await expect(records.nth(1).getByTestId('inventory-record-name')).toContainText('Synthetic worker 001');
  await screenshot(page, 'named-import-preview-light');
  await dialog.getByRole('checkbox', { name: /^I reviewed these exact changes for / }).check();
  const committing = page.waitForResponse(response => response.url().endsWith('/inventory/commit'));
  await dialog.getByRole('button', { name: 'Commit reviewed inventory', exact: true }).click(); expect((await committing).status()).toBe(200);
  await expect(dialog).toHaveCount(0);
  return { payload, preview };
}

async function stableTransform(page: Page) {
  await expect(page.locator('.reactflow-canvas')).toHaveAttribute('aria-busy', 'false');
  const viewport = page.locator('.react-flow__viewport');
  let previous: string | null = null, repeated = 0;
  await expect.poll(async () => { const current = await viewport.getAttribute('style'); repeated = current === previous ? repeated + 1 : 0; previous = current; return repeated; }).toBeGreaterThanOrEqual(2);
  return await viewport.getAttribute('style');
}

async function assertScrollWithoutGraphMovement(page: Page, list: Locator) {
  await list.evaluate(element => { element.scrollTop = 0; });
  const before = await stableTransform(page);
  const box = await list.boundingBox(); expect(box).not.toBeNull();
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await page.mouse.wheel(0, 500);
  await expect.poll(() => list.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  expect(await stableTransform(page)).toBe(before);
  await list.focus(); await page.keyboard.press('End');
  await expect.poll(() => list.evaluate(element => element.scrollTop + element.clientHeight >= element.scrollHeight - 2)).toBe(true);
  expect(await stableTransform(page)).toBe(before);
  const last = list.getByRole('button', { name: 'Select process Synthetic worker 079', exact: true });
  await expect(last).toBeInViewport({ ratio: .9 });
  await last.click();
  await expect(page.locator('.process-details').getByRole('heading', { name: 'Synthetic worker 079', exact: true })).toBeVisible();
}

for (const viewport of [{ width: 1920, height: 1080 }, { width: 1280, height: 720 }]) test(`79-service import immediately reveals the diagram, resolves names, scrolls locally and isolates browser pages at ${viewport.width}x${viewport.height}`, async ({ page, context, baseURL }) => {
  test.setTimeout(180000); await page.setViewportSize(viewport);
  await login(page, 'administrator'); await setAppearance(page, 'light');
  const systemA = await seededSystem(page, baseURL!, 'Synthetic import A');
  const systemB = await seededSystem(page, baseURL!, 'Synthetic import B');
  const firstWorkspace = await openSystem(page, systemA.projectId);
  await expect(page.getByRole('combobox', { name: 'Named view', exact: true })).toHaveValue(systemA.viewId);
  const other = await context.newPage(); await other.setViewportSize(viewport);
  try {
    const secondWorkspace = await openSystem(other, systemB.projectId); expect(secondWorkspace).not.toBe(firstWorkspace);
    await other.getByRole('button', { name: 'Select process Existing worker', exact: true }).click();
    const otherTransform = await stableTransform(other);
    await importWorkers(page, systemA);
    // The graph itself must contain the imported host before any tree click or reload.
    await expect(page.locator('.reactflow-canvas')).toHaveAttribute('aria-busy', 'false');
    await expect(page.locator('.react-flow').getByRole('button', { name: 'Select server Imported application host', exact: true })).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Named view', exact: true })).toHaveValue(systemA.viewId);
    const saved = await topology(page, systemA.projectId);
    expect(saved.config.processes).toHaveLength(80); expect(saved.config.servers).toHaveLength(2);
    expect(saved.config.views).toEqual(systemA.config.views);
    const imported = saved.config.servers.find(server => server.name === 'Imported application host')!;
    const list = page.getByTestId('server-process-list').filter({ has: page.locator(`[data-process-id="${saved.config.processes.find(process => process.name === 'Synthetic worker 001')!.id}"]`) });
    await expect(list).toHaveAttribute('data-server-id', imported.id);
    await expect(list.getByRole('button', { name: /^Select process Synthetic worker / })).toHaveCount(79);
    mkdirSync(caseEvidence(), { recursive: true });
    writeFileSync(resolve(caseEvidence(), 'immediate-diagram-layout.json'), JSON.stringify(await list.evaluate(element => {
      const rect = (item: Element | null) => item?.getBoundingClientRect().toJSON();
      return { viewport: document.querySelector('.react-flow__viewport')?.getAttribute('style'), canvas: rect(document.querySelector('.reactflow-canvas')), list: rect(element), server: rect(element.closest('.react-flow__node')), scrollTop: element.scrollTop, first: rect(element.querySelector('button')), labels: [...element.querySelectorAll('button')].map(button => button.getAttribute('aria-label')), parents: [...function* () { let current: Element | null = element; while (current) { yield current; current = current.parentElement; } }()].map(item => ({ tag: item.tagName, className: item.getAttribute('class'), rect: rect(item), overflow: getComputedStyle(item).overflow })) };
    }), null, 2) + '\n');
    await screenshot(page, 'immediate-diagram-before-first-row-check');
    await expect(list.getByRole('button', { name: 'Select process Synthetic worker 001', exact: true })).toBeInViewport({ ratio: .9 });
    expect(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 2)).toBe(true);
    const treeSize = await page.locator('.explorer .tree').evaluate(element => ({ height: element.clientHeight, scrollHeight: element.scrollHeight }));
    expect(treeSize.scrollHeight).toBeGreaterThan(treeSize.height);
    const hostBounds = await page.locator(`.react-flow__node[data-id="${imported.id}"]`).boundingBox();
    const canvasBounds = await page.locator('.react-flow').boundingBox();
    expect(hostBounds).not.toBeNull(); expect(canvasBounds).not.toBeNull();
    expect(Math.min(hostBounds!.x + hostBounds!.width, canvasBounds!.x + canvasBounds!.width) - Math.max(hostBounds!.x, canvasBounds!.x)).toBeGreaterThan(0);
    expect(Math.min(hostBounds!.y + hostBounds!.height, canvasBounds!.y + canvasBounds!.height) - Math.max(hostBounds!.y, canvasBounds!.y)).toBeGreaterThan(0);
    const dimensions = await list.evaluate(element => {
      const bounds = element.getBoundingClientRect();
      const rows = [...element.querySelectorAll('button[data-process-id]')].map(row => row.getBoundingClientRect());
      return { height: element.clientHeight, scrollHeight: element.scrollHeight, visibleRows: rows.filter(row => row.top >= bounds.top - 1 && row.bottom <= bounds.bottom + 1).length, sixthRowOutside: rows[5].top >= bounds.bottom - 1 };
    });
    expect(dimensions.scrollHeight).toBeGreaterThan(dimensions.height); expect(dimensions.visibleRows).toBe(5); expect(dimensions.sixthRowOutside).toBe(true);
    await assertScrollWithoutGraphMovement(page, list);
    await expect(other.getByTestId('workspace-id')).toHaveText(secondWorkspace);
    await expect(other.getByRole('combobox', { name: 'Named view', exact: true })).toHaveValue(systemB.viewId);
    await expect(other.locator('.process-details').getByRole('heading', { name: 'Existing worker', exact: true })).toBeVisible();
    expect(await stableTransform(other)).toBe(otherTransform);
    expect((await topology(other, systemB.projectId)).config).toEqual(systemB.config);
    const duplicate = await context.newPage(); await duplicate.setViewportSize(viewport);
    try {
      const thirdWorkspace = await openSystem(duplicate, systemA.projectId); expect([firstWorkspace, secondWorkspace]).not.toContain(thirdWorkspace);
      const duplicateList = duplicate.getByTestId('server-process-list').locator(`xpath=self::*[@data-server-id="${imported.id}"]`);
      // The derived display survives reload without changing the saved named view.
      await expect(duplicateList).toBeVisible();
      await expect(duplicateList.getByRole('button', { name: 'Select process Synthetic worker 001', exact: true })).toBeInViewport({ ratio: .9 });
      await expect.poll(() => duplicateList.evaluate(element => element.scrollTop)).toBe(0);
      expect(await list.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
      const unplaced = page.getByRole('checkbox', { name: 'Show unplaced elements', exact: true });
      await expect(unplaced).toBeChecked();
      await unplaced.uncheck();
      await expect(list).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Select server Existing named host', exact: true })).toBeVisible();
      expect(new URL(page.url()).searchParams.get('unplaced')).toBe('hide');
      await expect(page.getByTestId('workspace-id')).toHaveText(firstWorkspace);
      await expect(duplicateList).toBeVisible();
      await expect(duplicate.getByTestId('workspace-id')).toHaveText(thirdWorkspace);
      await expect(duplicate.getByRole('checkbox', { name: 'Show unplaced elements', exact: true })).toBeChecked();
      expect((await topology(page, systemA.projectId)).config.views).toEqual(systemA.config.views);
      await page.reload();
      await expect(page.getByTestId('workspace-id')).toHaveText(/^[0-9a-f-]{36}$/);
      await expect(page.getByTestId('workspace-id')).not.toHaveText(firstWorkspace);
      await expect(unplaced).not.toBeChecked();
      await expect(list).toHaveCount(0);
      await expect(page.getByRole('combobox', { name: 'Named view', exact: true })).toHaveValue(systemA.viewId);
      await unplaced.check();
      await expect(page.locator('.reactflow-canvas')).toHaveAttribute('aria-busy', 'false');
      await expect(list.getByRole('button', { name: 'Select process Synthetic worker 001', exact: true })).toBeInViewport({ ratio: .9 });
      const unchanged = await topology(page, systemA.projectId);
      expect(unchanged.revision).toBe(saved.revision); expect(unchanged.config.views).toEqual(systemA.config.views);
      await assertScrollWithoutGraphMovement(page, list);
      await expect.poll(() => duplicateList.evaluate(element => element.scrollTop)).toBe(0);
      await page.setViewportSize({ width: 1920, height: 1080 }); await screenshot(page, 'administrator-79-services-light-1920');
      await setAppearance(page, 'dark');
      await screenshot(page, 'administrator-79-services-dark-1920');
      await page.setViewportSize({ width: 1280, height: 720 });
      await screenshot(page, 'administrator-79-services-dark-1280');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    } finally { await duplicate.close(); }
  } finally { await other.close(); }
  const headers = await mutationHeaders(page, baseURL!);
  expect((await page.request.post('/api/v1/auth/logout', { headers, data: {} })).status()).toBe(200);
  await login(page, 'inspector');
  await openSystem(page, systemA.projectId);
  await expect(page.getByRole('button', { name: 'System', exact: true })).toHaveCount(0);
  const inspectorList = page.getByTestId('server-process-list');
  await expect(inspectorList.getByRole('button', { name: /^Select process Synthetic worker / })).toHaveCount(79);
  await expect(inspectorList.getByRole('button', { name: 'Select process Synthetic worker 001', exact: true })).toBeInViewport({ ratio: .9 });
  await assertScrollWithoutGraphMovement(page, inspectorList);
  await inspectorList.focus(); await page.keyboard.press('Home');
  await expect.poll(() => inspectorList.evaluate(element => element.scrollTop)).toBe(0);
  await page.keyboard.press('End');
  await expect.poll(() => inspectorList.evaluate(element => element.scrollTop + element.clientHeight >= element.scrollHeight - 2)).toBe(true);
  await setAppearance(page, 'light'); await page.setViewportSize({ width: 1920, height: 1080 });
  await screenshot(page, 'inspector-79-services-light-1920');
  await setAppearance(page, 'dark'); await page.setViewportSize({ width: 1280, height: 720 });
  await screenshot(page, 'inspector-79-services-dark-1280');
});

test('creating a named subsystem in the import wizard stages its stable ID until the reviewed commit', async ({ page, baseURL }) => {
  test.setTimeout(120000); await login(page, 'administrator'); await setAppearance(page, 'light');
  const system = await seededSystem(page, baseURL!, 'Synthetic named subsystem');
  await openSystem(page, system.projectId);
  const payload = {
    format: 'system-inspector-server', schema_version: '1.0',
    server: { id: 'staged-name-host', name: 'Staged subsystem host', address: '192.0.2.80', user: 'logreader' },
    services: [{ id: 'staged-worker', name: 'Staged worker', log_source: { active_path: '/var/log/synthetic/staged.log', rotated_patterns: [], archives: [], parser_id: system.parserId, encoding: 'utf-8', allow_symlink: false } }],
  };
  await systemAction(page, 'Import server JSON');
  const dialog = page.getByRole('dialog', { name: 'Import server JSON', exact: true });
  await dialog.getByLabel('New inventory source name', { exact: true }).fill('Synthetic named-subsystem exports');
  await dialog.getByRole('button', { name: 'Create inventory source', exact: true }).click();
  await dialog.getByLabel('Server JSON file', { exact: true }).setInputFiles({ name: 'synthetic-named-subsystem.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(payload)) });
  const uploading = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/inventory/uploads') && response.request().method() === 'POST');
  await dialog.getByRole('button', { name: 'Upload and inspect files', exact: true }).click(); expect((await uploading).status()).toBe(200);
  const parsing = page.waitForResponse(response => response.url().endsWith('/inventory/parse'));
  await dialog.getByRole('button', { name: 'Parse selected sources', exact: true }).click(); expect((await parsing).status()).toBe(200);
  await dialog.getByRole('combobox', { name: 'Subsystem for host Staged subsystem host', exact: true }).selectOption('__create__');
  await dialog.getByRole('textbox', { name: /^New subsystem name for / }).fill('Order processing services');
  await dialog.getByRole('button', { name: 'Use new subsystem', exact: true }).click();
  expect((await topology(page, system.projectId)).config.subsystems).toEqual(system.config.subsystems);
  const previewing = page.waitForResponse(response => response.url().endsWith('/inventory/preview'));
  await dialog.getByRole('button', { name: 'Preview exact changes', exact: true }).click();
  const response = await previewing; expect(response.status()).toBe(200); expect((await response.json() as InventoryPreview).can_commit).toBe(true);
  const input = response.request().postDataJSON() as { mapping: { host_to_subsystem: Record<string, string>; new_subsystem_names: Record<string, string> } };
  const newId = input.mapping.host_to_subsystem['staged-name-host'];
  expect(newId).toMatch(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/);
  expect(input.mapping.new_subsystem_names[newId]).toBe('Order processing services');
  await expect(dialog.getByTestId('inventory-record-name').filter({ hasText: 'Order processing services' })).toHaveCount(1);
  expect((await topology(page, system.projectId)).config.subsystems).toEqual(system.config.subsystems);
  await screenshot(page, 'new-named-subsystem-staged');
  await dialog.getByRole('checkbox', { name: /^I reviewed these exact changes for / }).check();
  const committing = page.waitForResponse(response => response.url().endsWith('/inventory/commit'));
  await dialog.getByRole('button', { name: 'Commit reviewed inventory', exact: true }).click(); expect((await committing).status()).toBe(200);
  await expect(dialog).toHaveCount(0);
  const saved = await topology(page, system.projectId);
  expect(saved.config.subsystems).toContainEqual({ id: newId, name: 'Order processing services', description: '', tags: [] });
  expect(saved.config.servers.find(server => server.name === 'Staged subsystem host')?.subsystem_id).toBe(newId);
  await expect(page.locator('.react-flow').getByRole('button', { name: 'Select subsystem Order processing services', exact: true })).toBeVisible();
});
