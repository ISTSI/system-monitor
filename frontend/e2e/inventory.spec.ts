import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { serveBuiltAssets, setAppearance, submitSignIn, systemAction } from './ui';
import type { InventoryParsed, InventoryPreview } from '../src/inventory';
import type { Topology } from '../src/topology';

const enabled = process.env.INSPECTOR_E2E_URL === 'https://localhost:8449' || !!process.env.INSPECTOR_E2E_INVENTORY_FIXTURE;
const root = resolve('..');
const fixture = enabled ? JSON.parse(readFileSync(process.env.INSPECTOR_E2E_INVENTORY_FIXTURE ?? resolve(root, '.state/stage7-browser/public-fixture.json'), 'utf8')) as { synthetic: boolean; host: string; projects: string[] } : null;
if (enabled && (!fixture?.synthetic || fixture.host !== 'stage7-sftp' || fixture.projects.join(',') !== 'stage7-fixture-a,stage7-fixture-b')) throw new Error('Only the isolated generated Stage 07 fixture is authorized.');
const errors = new WeakMap<BrowserContext, string[]>(); const external = new WeakMap<BrowserContext, string[]>();
test.skip(!enabled, 'Requires an explicitly identified generated synthetic inventory MariaDB fixture.');
test.beforeEach(async ({ page, context, baseURL }) => {
  const failures: string[] = []; errors.set(context, failures); page.on('pageerror', error => failures.push(error.message)); context.on('page', current => current.on('pageerror', error => failures.push(error.message)));
  const requests: string[] = []; external.set(context, requests); const origin = new URL(baseURL!).origin;
  await context.grantPermissions(['local-network-access'], { origin });
  await context.route('**/*', route => { const url = new URL(route.request().url()); if (url.origin === origin) return route.fallback(); requests.push(url.origin); return route.abort(); });
  if (process.env.INSPECTOR_E2E_LOCAL_ASSETS === '1') await serveBuiltAssets(context, baseURL!);
});
test.afterEach(async ({ page, context, baseURL }) => {
  try { expect(errors.get(context)).toEqual([]); expect(external.get(context)).toEqual([]); }
  finally { if ((await page.request.get('/api/v1/auth/session')).status() === 200) { const headers = await mutationHeaders(page, baseURL!); expect((await page.request.post('/api/v1/auth/logout', { headers, data: {} })).status()).toBe(200); } }
});
async function mutationHeaders(page: Page, baseURL: string) { const { csrf_token } = await (await page.request.get('/api/v1/auth/csrf')).json() as { csrf_token: string }; return { Origin: new URL(baseURL).origin, 'X-CSRF-Token': csrf_token }; }
async function login(page: Page, role: 'administrator' | 'inspector') {
  if (!process.env.INSPECTOR_E2E_ACCOUNTS) throw new Error('Protected Stage 07 synthetic account fixture is required.');
  const account = (JSON.parse(readFileSync(resolve(process.env.INSPECTOR_E2E_ACCOUNTS), 'utf8')) as Record<string, { username: string; password: string }>)[role];
  await page.goto('/'); await page.getByLabel('Username', { exact: true }).fill(account.username);
  try { await page.getByLabel('Password', { exact: true }).fill(account.password); if ((await submitSignIn(page)).status() !== 200) throw new Error(); }
  catch { await page.locator('input[type="password"]').fill('').catch(() => {}); throw new Error('Synthetic sign-in failed; protected values withheld.'); }
  await expect(page.getByRole('heading', { name: 'Your systems, in context.' })).toBeVisible();
}
async function newSystem(page: Page, baseURL: string, name: string) {
  const headers = await mutationHeaders(page, baseURL); const response = await page.request.post('/api/v1/projects', { headers, data: { name: `Inventory ${name} ${crypto.randomUUID().slice(0, 8)}`, description: 'Synthetic Stage 07 browser inventory acceptance.' } }); expect(response.status()).toBe(201);
  const { project_id } = await response.json() as { project_id: string };
  const topology = await readTopology(page, project_id); topology.config.parsers = [{ id: 'parser-iso-utc', name: 'UTC prefix', timestamp: { kind: 'iso8601_prefix', naive_timezone: 'UTC' }, correlation_markers: [] }];
  const saved = await page.request.put(`/api/v1/projects/${project_id}/topology`, { headers, data: { expected_revision: topology.revision, config: topology.config } }); expect(saved.status()).toBe(200);
  await page.goto(`/systems/${project_id}/topology`); await expect(page.getByTestId('workspace-id')).toHaveText(/^[0-9a-f-]{36}$/); return project_id;
}
async function readTopology(page: Page, id: string): Promise<Topology> { const response = await page.request.get(`/api/v1/projects/${id}/topology`); expect(response.status()).toBe(200); return await response.json() as Topology; }
async function openWizard(page: Page, serverJson = false) { const title = serverJson ? 'Import server JSON' : 'Import Ansible inventory files'; await systemAction(page, title); const dialog = page.getByRole('dialog', { name: title, exact: true }); await expect(dialog.getByLabel('Existing inventory source', { exact: true })).toBeEnabled(); return dialog; }
async function source(dialog: Locator, existing?: string) {
  if (existing) { await dialog.getByLabel('Existing inventory source', { exact: true }).selectOption(existing); await dialog.getByRole('button', { name: 'Continue to upload', exact: true }).click(); }
  else { await dialog.getByLabel('New inventory source name', { exact: true }).fill('Browser static inventory'); await dialog.getByRole('button', { name: 'Create inventory source', exact: true }).click(); }
  await expect(dialog.getByLabel(/^(Inventory file or ZIP|Server JSON file)$/)).toBeVisible(); const id = (await dialog.getByTestId('inventory-source-id').textContent())?.trim(); expect(id).toMatch(/^[0-9a-f-]{36}$/); return id!;
}
async function upload(page: Page, dialog: Locator, name: string, content?: string) {
  await dialog.getByLabel(/^(Inventory file or ZIP|Server JSON file)$/).setInputFiles(content === undefined ? resolve(root, 'examples/ansible', name) : { name, mimeType: 'text/plain', buffer: Buffer.from(content) });
  const pending = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/inventory/uploads') && response.request().method() === 'POST');
  await dialog.getByRole('button', { name: 'Upload and inspect files', exact: true }).click(); expect((await pending).status()).toBe(200); await expect(dialog.getByRole('group', { name: 'Choose static source files in read order' })).toBeVisible();
}
async function parse(page: Page, dialog: Locator) {
  const pending = page.waitForResponse(response => response.url().endsWith('/inventory/parse')).then(async response => { await response.finished(); return { status: response.status(), body: await response.json() as InventoryParsed }; }); await dialog.getByRole('button', { name: 'Parse selected sources', exact: true }).click(); const result = await pending; expect(result.status).toBe(200); return result.body;
}
async function selectSubsystem(dialog: Locator, label: string, name: string): Promise<string> {
  const picker = dialog.getByLabel(label, { exact: true });
  if (await picker.getByRole('option', { name, exact: true }).count()) await picker.selectOption({ label: name });
  else {
    await picker.selectOption('__create__');
    const section = picker.locator('..').locator('..');
    await section.getByLabel(`New subsystem name for ${label}`, { exact: true }).fill(name);
    await section.getByRole('button', { name: 'Use new subsystem', exact: true }).click();
  }
  return picker.inputValue();
}
async function mapGroups(dialog: Locator) { const selected: Record<string, string> = {}; for (const group of ['ingress', 'core', 'delivery']) selected[group] = await selectSubsystem(dialog, `Subsystem for group ${group}`, `s-${group}`); return selected; }
async function preview(page: Page, dialog: Locator) { const pending = page.waitForResponse(response => response.url().endsWith('/inventory/preview')).then(async response => { await response.finished(); return { status: response.status(), body: await response.json() as InventoryPreview }; }); await dialog.getByRole('button', { name: 'Preview exact changes', exact: true }).click(); const result = await pending; expect(result.status).toBe(200); return result.body; }
async function commit(page: Page, dialog: Locator) { await dialog.getByRole('checkbox', { name: /^I reviewed these exact changes for / }).check(); const pending = page.waitForResponse(response => response.url().endsWith('/inventory/commit')); await dialog.getByRole('button', { name: 'Commit reviewed inventory', exact: true }).click(); expect((await pending).status()).toBe(200); await expect(dialog).not.toBeVisible(); }
async function screenshot(page: Page, name: string) { const directory = resolve(process.env.INSPECTOR_E2E_SCREENSHOT_DIR ?? resolve(root, 'verification/stage-7/screenshots')); mkdirSync(directory, { recursive: true }); await page.screenshot({ path: resolve(directory, `${name}.png`), fullPage: false, animations: 'disabled' }); }
async function matrixScreenshot(page: Page, name: string) {
  for (const size of [{ width: 1280, height: 720 }, { width: 1920, height: 1080 }]) { await page.setViewportSize(size); for (const theme of ['light', 'dark'] as const) { await setAppearance(page, theme); expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true); await screenshot(page, `${name}-${theme}-${size.width}x${size.height}`); } }
}

test('Manual connection conflict choices support Inspector and dump settings with a fresh preview', async ({ page, baseURL }) => {
  test.setTimeout(120000);
  await login(page, 'administrator');
  const projectId = await newSystem(page, baseURL!, 'connection resolution');
  const dump = (address: string, port = 22) => JSON.stringify({
    _meta: { hostvars: { node: { ansible_host: address, ansible_port: port, ansible_user: 'reader' } } },
    app: { hosts: ['node'] },
  });
  async function prepare(content: string, sourceId?: string) {
    const dialog = await openWizard(page);
    const id = await source(dialog, sourceId);
    await upload(page, dialog, 'inventory.json', content);
    await parse(page, dialog);
    await selectSubsystem(dialog, 'Subsystem for group app', 'Application');
    return { dialog, id, result: await preview(page, dialog) };
  }
  async function recalculate(dialog: Locator) {
    const response = page.waitForResponse(r => r.url().endsWith('/inventory/preview'));
    await dialog.getByRole('button', { name: 'Recalculate preview', exact: true }).click();
    const result = await response;
    expect(result.status()).toBe(200);
    return await result.json() as InventoryPreview;
  }
  const first = await prepare(dump('192.0.2.30'));
  expect(first.result.can_commit).toBe(true);
  await commit(page, first.dialog);
  let current = await readTopology(page, projectId);
  const connectionId = current.config.connections![0].id;
  current.config.connections![0].port = 2222;
  current.config.connections![0].username = 'operator-reader';
  const headers = await mutationHeaders(page, baseURL!);
  const edited = await page.request.put('/api/v1/projects/' + projectId + '/topology', { headers, data: { expected_revision: current.revision, config: current.config } });
  expect(edited.status()).toBe(200);
  await page.reload();
  const changed = await prepare(dump('192.0.2.31'), first.id);
  expect(changed.result.can_commit).toBe(false);
  const port = changed.dialog.getByRole('combobox', { name: 'Resolve Connection / SSH port for node', exact: true });
  const username = changed.dialog.getByRole('combobox', { name: 'Resolve Connection / SSH username for node', exact: true });
  await expect(port).toHaveValue('');
  await expect(username).toHaveValue('');
  await screenshot(page, 'connection-conflict-summary');
  await port.scrollIntoViewIfNeeded();
  await screenshot(page, 'connection-conflicts');
  await port.selectOption('keep');
  await username.selectOption('import');
  await expect(changed.dialog.getByRole('button', { name: 'Commit reviewed inventory', exact: true })).toBeDisabled();
  const resolved = await recalculate(changed.dialog);
  expect(resolved.can_commit).toBe(true);
  expect((await page.request.post('/api/v1/projects/' + projectId + '/inventory/commit', { headers, data: { preview_id: changed.result.preview_id, expected_revision: changed.result.expected_revision } })).status()).toBe(404);
  expect((await readTopology(page, projectId)).revision).toBe(changed.result.expected_revision);
  await commit(page, changed.dialog);
  current = await readTopology(page, projectId);
  expect(current.config.connections![0]).toMatchObject({ id: connectionId, host: '192.0.2.31', port: 2222, username: 'reader' });
  const repeated = await prepare(dump('192.0.2.31'), first.id);
  expect(repeated.result.can_commit).toBe(true);
  await expect(repeated.dialog.getByRole('combobox', { name: 'Resolve Connection / SSH port for node', exact: true })).toHaveValue('keep');
  await commit(page, repeated.dialog);
  expect((await readTopology(page, projectId)).revision).toBe(current.revision);
  // A changed dump reopens the prior override; keeping it changes only the
  // inventory baseline, which must still invalidate concurrent previews.
  const next = await prepare(dump('192.0.2.31', 2300), first.id);
  expect(next.result.can_commit).toBe(false);
  await next.dialog.getByRole('button', { name: 'Keep Inspector for all conflicts', exact: true }).click();
  expect((await recalculate(next.dialog)).can_commit).toBe(true);
  await commit(page, next.dialog);
  const kept = await readTopology(page, projectId);
  expect(kept.revision).toBeGreaterThan(current.revision);
  expect(kept.config.connections![0].port).toBe(2222);
  const final = await prepare(dump('192.0.2.31', 2300), first.id);
  expect(final.result.can_commit).toBe(true);
  await final.dialog.getByRole('combobox', { name: 'Resolve Connection / SSH port for node', exact: true }).selectOption('import');
  expect((await recalculate(final.dialog)).can_commit).toBe(true);
  await commit(page, final.dialog);
  expect((await readTopology(page, projectId)).config.connections![0]).toMatchObject({ id: connectionId, port: 2300 });
});

test('Server JSON imports one host at a time and preserves other hosts, service IDs and manual documentation', async ({ page, baseURL }) => {
  test.setTimeout(120000); await login(page, 'administrator'); const projectId = await newSystem(page, baseURL!, 'single-server JSON');
  const sample = JSON.parse(readFileSync(resolve(root, 'examples/server-import/server.example.json'), 'utf8'));
  sample.services = sample.services.slice(0, 1);
  const dialog = await openWizard(page, true); const sourceId = await source(dialog);
  await expect(dialog.getByLabel('Single server JSON format')).toContainText('other servers and omitted services are retained');
  const downloading = page.waitForEvent('download'); await dialog.getByRole('button', { name: 'Download server JSON example', exact: true }).click();
  const download = await downloading; expect(download.suggestedFilename()).toBe('server.example.json');
  const downloaded = JSON.parse(readFileSync((await download.path())!, 'utf8')); expect(downloaded.format).toBe('system-inspector-server'); expect(downloaded.server.id).toBe(sample.server.id);
  await upload(page, dialog, 'server-one.json', JSON.stringify(sample)); await expect(dialog.getByRole('combobox', { name: 'Inventory format', exact: true })).toHaveValue('server_json');
  const parsed = await parse(page, dialog); expect(parsed.hosts.map(host => [host.alias, host.name])).toEqual([[sample.server.id, sample.server.name]]); expect(parsed.process_count).toBe(1);
  const proposed = await preview(page, dialog); expect(proposed.can_commit).toBe(true); await expect(dialog.getByRole('button', { name: 'Commit reviewed inventory', exact: true })).toBeDisabled();
  await commit(page, dialog);
  const first = await readTopology(page, projectId); const serverId = first.config.servers[0].id; const processId = first.config.processes[0].id;
  first.config.servers[0].description = 'Manual server documentation'; first.config.processes[0].description = 'Manual service documentation';
  const headers = await mutationHeaders(page, baseURL!); const manual = await page.request.put(`/api/v1/projects/${projectId}/topology`, { headers, data: { expected_revision: first.revision, config: first.config } }); expect(manual.status()).toBe(200);
  await page.reload(); await expect(page.getByTestId('workspace-id')).toHaveText(/^[0-9a-f-]{36}$/);
  const second = structuredClone(sample); second.server.id = 'second-server'; second.server.name = 'Second server'; second.server.address = '192.0.2.21'; second.services[0].name = 'Second server API';
  const secondDialog = await openWizard(page, true); await source(secondDialog, sourceId); await upload(page, secondDialog, 'server-two.json', JSON.stringify(second)); await parse(page, secondDialog);
  const secondPreview = await preview(page, secondDialog); expect(secondPreview.can_commit).toBe(true); expect(secondPreview.records.some(record => record.alias === sample.server.id && record.status === 'absent')).toBe(true); await commit(page, secondDialog);
  const both = await readTopology(page, projectId); expect(both.config.servers).toHaveLength(2); expect(both.config.processes).toHaveLength(2); expect(both.config.servers.find(server => server.id === serverId)?.description).toBe('Manual server documentation');
  sample.server.name = 'Renamed first server'; sample.server.address = '192.0.2.22'; sample.services[0].name = 'Renamed first API';
  const repeated = await openWizard(page, true); await source(repeated, sourceId); await upload(page, repeated, 'renamed-export.json', JSON.stringify(sample)); await parse(page, repeated); expect((await preview(page, repeated)).can_commit).toBe(true); await commit(page, repeated);
  const after = await readTopology(page, projectId); expect(after.config.servers).toHaveLength(2); expect(after.config.servers.find(server => server.id === serverId)).toMatchObject({ name: sample.server.name, description: 'Manual server documentation' }); expect(after.config.processes.find(process => process.id === processId)).toMatchObject({ name: sample.services[0].name, description: 'Manual service documentation' });
});

test('Server JSON rejects invalid input before any configuration commit', async ({ page, baseURL }) => {
  await login(page, 'administrator'); const projectId = await newSystem(page, baseURL!, 'invalid server JSON'); const dialog = await openWizard(page, true); await source(dialog);
  await upload(page, dialog, 'invalid-server.json', JSON.stringify({ format: 'system-inspector-server', schema_version: '99.0', server: { id: 'future', address: '192.0.2.33' }, services: [] }));
  const pending = page.waitForResponse(response => response.url().endsWith('/inventory/parse')); await dialog.getByRole('button', { name: 'Parse selected sources', exact: true }).click(); expect((await pending).status()).toBe(422);
  await expect(dialog.getByRole('alert')).toBeVisible(); await expect(dialog.getByRole('button', { name: 'Commit reviewed inventory', exact: true })).toHaveCount(0); expect((await readTopology(page, projectId)).config.servers).toHaveLength(0);
});

for (const [filename, count] of [['inventory.hosts.ini', 0], ['hosts', 0], ['inventory.static.yaml', 5], ['inventory.canonical.json', 5], ['inventory-with-vars.zip', 5]] as const) test(`Administrator directly imports ${filename} with exact host mapping and stable same-source reimport`, async ({ page, baseURL }) => {
  test.setTimeout(120000); await login(page, 'administrator'); const projectId = await newSystem(page, baseURL!, filename); const dialog = await openWizard(page); if (filename === 'inventory.static.yaml') await matrixScreenshot(page, 'inventory-source-identity'); const sourceId = await source(dialog);
  await upload(page, dialog, filename); await expect(dialog.getByLabel('Inventory import target', { exact: true })).toContainText(projectId); await expect(dialog.getByTestId('inventory-source-id')).toHaveText(sourceId);
  if (filename === 'inventory.static.yaml' || filename.endsWith('.zip')) await matrixScreenshot(page, filename.endsWith('.zip') ? 'inventory-zip-manifest' : 'inventory-direct-upload');
  if (filename.endsWith('.zip')) { await expect(dialog.getByRole('group', { name: 'Choose static source files in read order' })).toContainText('group_vars/all.yaml'); }
  const parsed = await parse(page, dialog); expect(parsed.hosts.map(host => host.alias)).toEqual(['demo-core-01', 'demo-delivery-01', 'demo-ingest-01']); expect(parsed.process_count).toBe(count);
  expect(parsed.hosts.map(host => host.address)).toEqual(['192.0.2.21', '192.0.2.22', '192.0.2.20']);
  const selectedGroups = await mapGroups(dialog); if (filename === 'inventory.static.yaml') await matrixScreenshot(page, 'inventory-group-host-parser-mapping'); const proposed = await preview(page, dialog); expect(proposed.can_commit).toBe(true); expect(proposed.records.filter(record => record.kind === 'host' && record.status === 'added')).toHaveLength(3); expect(proposed.records.filter(record => record.kind === 'process')).toHaveLength(count);
  await expect(dialog.getByRole('button', { name: 'Commit reviewed inventory', exact: true })).toBeDisabled();
  if (filename === 'inventory.static.yaml') await matrixScreenshot(page, 'inventory-preview');
  await commit(page, dialog); const first = await readTopology(page, projectId); expect(first.config.servers).toHaveLength(3); expect(first.config.processes).toHaveLength(count); const ids = first.config.servers.map(server => server.id);
  expect(first.config.servers.map(server => server.subsystem_id).sort()).toEqual(Object.values(selectedGroups).sort());
  const repeated = await openWizard(page); await source(repeated, sourceId); await upload(page, repeated, filename); await parse(page, repeated); await mapGroups(repeated); const again = await preview(page, repeated); expect(again.can_commit).toBe(true); expect(again.records.every(record => record.status === 'unchanged')).toBe(true); await commit(page, repeated); const after = await readTopology(page, projectId); expect(after.config.servers.map(server => server.id)).toEqual(ids); expect(after.config.processes.map(process => process.id)).toEqual(first.config.processes.map(process => process.id));
});

test('Wizard omits secrets, blocks conflicting subsystem memberships, preserves manual fields and invalidates stale revisions', async ({ page, baseURL }) => {
  test.setTimeout(120000); await login(page, 'administrator'); const projectId = await newSystem(page, baseURL!, 'conflicts'); const dialog = await openWizard(page); const sourceId = await source(dialog);
  const hosts = JSON.stringify({ _meta: { hostvars: { shared: { ansible_host: '192.0.2.30', ansible_user: 'reader', ansible_password: 'synthetic-password-omit', inspector_processes: [{ id: 'managed-process', name: 'Imported process', pcs_resource_name: null, log_source: { active_path: '/var/log/manual/app.log', rotated_patterns: [], archives: [], parser_id: 'parser-iso-utc', encoding: 'utf-8', allow_symlink: false } }] } } }, east: { hosts: ['shared'] }, west: { hosts: ['shared'] } });
  await upload(page, dialog, 'hosts.json', hosts); const parsed = await parse(page, dialog); expect(parsed.process_count).toBe(1); expect(parsed.omitted_variables.some(item => item.name === 'ansible_password')).toBe(true); expect(JSON.stringify(parsed)).not.toContain('synthetic-password-omit'); await expect(dialog).not.toContainText('synthetic-password-omit');
  await selectSubsystem(dialog, 'Subsystem for group east', 'east-subsystem'); await selectSubsystem(dialog, 'Subsystem for group west', 'west-subsystem'); const conflict = await preview(page, dialog); expect(conflict.can_commit).toBe(false); await expect(dialog.getByRole('button', { name: 'Commit reviewed inventory', exact: true })).toBeDisabled(); await matrixScreenshot(page, 'inventory-conflicting-memberships');
  await dialog.getByRole('button', { name: 'Back', exact: true }).click(); await selectSubsystem(dialog, 'Subsystem for host shared', 'east-subsystem'); expect((await preview(page, dialog)).can_commit).toBe(true); await commit(page, dialog);
  const current = await readTopology(page, projectId); current.config.servers[0].description = 'Manual documentation survives inventory reimport.'; current.config.processes.push({ id: 'manual-process', server_id: current.config.servers[0].id, name: 'Manual process', description: 'Manual process survives', tags: [], pcs_resource_name: null, log_source: { active_path: '/var/log/manual/manual.log', rotated_patterns: [], archives: [], parser_id: 'parser-iso-utc', encoding: 'utf-8', allow_symlink: false } });
  const headers = await mutationHeaders(page, baseURL!); const manual = await page.request.put(`/api/v1/projects/${projectId}/topology`, { headers, data: { expected_revision: current.revision, config: current.config } }); expect(manual.status(), JSON.stringify(await manual.json())).toBe(200);
  await page.reload(); await expect(page.getByTestId('workspace-id')).toHaveText(/^[0-9a-f-]{36}$/); const repeated = await openWizard(page); await source(repeated, sourceId); await upload(page, repeated, 'renamed.json', hosts); await parse(page, repeated); await selectSubsystem(repeated, 'Subsystem for host shared', 'east-subsystem'); const stored = await preview(page, repeated); expect(stored.can_commit).toBe(true); expect(stored.records.every(record => record.status === 'unchanged')).toBe(true);
  const beforeStale = await readTopology(page, projectId); expect((await page.request.patch(`/api/v1/projects/${projectId}/metadata`, { headers, data: { name: beforeStale.config.project.name, description: 'Synthetic revision bump', expected_revision: beforeStale.revision } })).status()).toBe(200);
  await repeated.getByRole('checkbox', { name: /^I reviewed these exact changes for / }).check(); const stale = page.waitForResponse(response => response.url().endsWith('/inventory/commit')); await repeated.getByRole('button', { name: 'Commit reviewed inventory', exact: true }).click(); expect((await stale).status()).toBe(409); await expect(repeated.getByRole('alert')).toBeVisible();
  const after = await readTopology(page, projectId); expect(after.config.servers[0].description).toBe(current.config.servers[0].description); expect(after.config.processes.find(process => process.id === 'manual-process')?.description).toBe('Manual process survives'); await repeated.getByRole('button', { name: 'Cancel inventory import', exact: true }).click();
  await page.reload(); await expect(page.getByTestId('workspace-id')).toHaveText(/^[0-9a-f-]{36}$/); const fresh = await openWizard(page); await source(fresh, sourceId); await upload(page, fresh, 'renamed-again.json', hosts); await parse(page, fresh); await selectSubsystem(fresh, 'Subsystem for host shared', 'east-subsystem'); expect((await preview(page, fresh)).can_commit).toBe(true); await commit(page, fresh); const preserved = await readTopology(page, projectId); expect(preserved.config.servers[0].description).toBe(current.config.servers[0].description); expect(preserved.config.processes.find(process => process.id === 'manual-process')?.description).toBe('Manual process survives');
});

test('Static unsupported YAML is rejected without rendering uploaded contents or executing plugins', async ({ page, baseURL }) => {
  await login(page, 'administrator'); await newSystem(page, baseURL!, 'unsupported'); const dialog = await openWizard(page); await source(dialog); await upload(page, dialog, 'inventory.yaml', 'plugin: synthetic-do-not-execute\nsecret_token: synthetic-unsupported-value\n');
  const pending = page.waitForResponse(response => response.url().endsWith('/inventory/parse')); await dialog.getByRole('button', { name: 'Parse selected sources', exact: true }).click(); expect((await pending).status()).toBe(422); await expect(dialog.getByRole('alert')).toBeVisible(); await expect(dialog).not.toContainText('synthetic-unsupported-value'); await expect(dialog.getByRole('button', { name: 'Commit reviewed inventory', exact: true })).toHaveCount(0); await matrixScreenshot(page, 'inventory-unsupported-static-error');
});

test('ZIP source selection preserves explicit read order and names ignored executable extras', async ({ page, baseURL }) => {
  await login(page, 'administrator'); const projectId = await newSystem(page, baseURL!, 'source order'); const dialog = await openWizard(page); await source(dialog);
  await dialog.getByLabel('Inventory file or ZIP', { exact: true }).setInputFiles(resolve(root, 'fixtures/inventory/browser-source-order.zip'));
  const uploaded = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/inventory/uploads'));
  await dialog.getByRole('button', { name: 'Upload and inspect files', exact: true }).click(); expect((await uploaded).status()).toBe(200);
  const manifest = dialog.getByRole('group', { name: 'Choose static source files in read order' }); await expect(manifest).toContainText('roles/ignored.py');
  await expect(dialog.getByRole('button', { name: 'Parse selected sources', exact: true })).toBeDisabled();
  await manifest.getByRole('checkbox', { name: /^first.ini / }).check(); await manifest.getByRole('checkbox', { name: /^second.ini / }).check();
  await dialog.getByRole('button', { name: 'Read second.ini earlier', exact: true }).click(); const result = await parse(page, dialog); expect(result.provenance.source_files).toEqual(['second.ini', 'first.ini']); expect(result.provenance.ignored_files).toEqual(['roles/ignored.py']);
  await selectSubsystem(dialog, 'Subsystem for group app', 'subsystem-app'); expect((await preview(page, dialog)).can_commit).toBe(true); await commit(page, dialog); expect((await readTopology(page, projectId)).config.servers.map(server => server.name).sort()).toEqual(['first-host', 'second-host']);
});

test('Creating a new inventory source after Back clears the old upload and commits only fresh source data', async ({ page, baseURL }) => {
  await login(page, 'administrator'); const projectId = await newSystem(page, baseURL!, 'replacement source'); const dialog = await openWizard(page); const sourceA = await source(dialog);
  await upload(page, dialog, 'hosts', '[app]\nfirst-source-host ansible_host=192.0.2.91 ansible_user=reader\n'); await parse(page, dialog); await selectSubsystem(dialog, 'Subsystem for group app', 'first-subsystem'); const previous = await preview(page, dialog); expect(previous.can_commit).toBe(true);
  await dialog.getByRole('button', { name: 'Back', exact: true }).click(); await dialog.getByRole('button', { name: 'Back', exact: true }).click(); await dialog.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(dialog.getByLabel('Existing inventory source', { exact: true })).toHaveValue(sourceA);
  await dialog.getByLabel('New inventory source name', { exact: true }).fill('Replacement static inventory'); await dialog.getByRole('button', { name: 'Create inventory source', exact: true }).click();
  await expect(dialog.getByLabel('Inventory file or ZIP', { exact: true })).toBeVisible(); const sourceB = await dialog.getByTestId('inventory-source-id').innerText(); expect(sourceB).not.toBe(sourceA);
  await expect(dialog.getByLabel('Inventory import target', { exact: true })).toContainText('Replacement static inventory'); await expect(dialog.getByRole('group', { name: 'Choose static source files in read order' })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Parse selected sources', exact: true })).toBeDisabled(); await expect(dialog.getByRole('button', { name: 'Upload and inspect files', exact: true })).toBeDisabled();
  await upload(page, dialog, 'hosts', '[app]\nsecond-source-host ansible_host=192.0.2.92 ansible_user=reader\n');
  const headers = await mutationHeaders(page, baseURL!); expect((await page.request.post(`/api/v1/projects/${projectId}/inventory/commit`, { headers, data: { preview_id: previous.preview_id, expected_revision: previous.expected_revision } })).status()).toBe(404);
  const parsed = await parse(page, dialog); expect(parsed.inventory_source_id).toBe(sourceB); expect(parsed.hosts.map(host => host.alias)).toEqual(['second-source-host']);
  const secondSubsystemId = await selectSubsystem(dialog, 'Subsystem for group app', 'second-subsystem'); const proposed = await preview(page, dialog); expect(proposed.inventory_source_id).toBe(sourceB); expect(proposed.can_commit).toBe(true); await commit(page, dialog);
  const saved = await readTopology(page, projectId); expect(saved.config.servers.map(server => [server.name, server.subsystem_id])).toEqual([['second-source-host', secondSubsystemId]]); expect(saved.config.processes).toHaveLength(0);
});

for (const stage of ['parse', 'preview'] as const) test(`Cancelling a pending inventory ${stage} discards staging and ignores its late real response`, async ({ page, baseURL }) => {
  test.setTimeout(120000);
  const projectId = await (async () => { await login(page, 'administrator'); return newSystem(page, baseURL!, `cancel ${stage}`); })();
  const dialog = await openWizard(page); const sourceId = await source(dialog); await upload(page, dialog, 'hosts', '[app]\ncancelled-host ansible_host=192.0.2.93 ansible_user=reader\n');
  if (stage === 'preview') { await parse(page, dialog); await selectSubsystem(dialog, 'Subsystem for group app', 'cancelled-subsystem'); }
  let release!: () => void; let started = false; let browserAborted = false;
  const held = new Promise<void>(resolve => { release = resolve; });
  let observed!: (value: { request: { inventory_source_id: string; upload_id: string; expected_revision: number; format: string; source_files: string[] }; previewId?: string }) => void;
  let rejectObserved!: (error: unknown) => void; let finished!: () => void;
  const realResponse = new Promise<{ request: { inventory_source_id: string; upload_id: string; expected_revision: number; format: string; source_files: string[] }; previewId?: string }>((resolve, reject) => { observed = resolve; rejectObserved = reject; });
  const completed = new Promise<void>(resolve => { finished = resolve; });
  const routePattern = `**/api/v1/projects/${projectId}/inventory/${stage}`;
  await page.route(routePattern, async route => {
    started = true;
    try {
      const response = await route.fetch(); expect(response.status()).toBe(200);
      const body = await response.json() as { preview_id?: string };
      const { inventory_source_id, upload_id, expected_revision, format, source_files } = route.request().postDataJSON() as { inventory_source_id: string; upload_id: string; expected_revision: number; format: string; source_files: string[] };
      observed({ request: { inventory_source_id, upload_id, expected_revision, format, source_files }, previewId: body.preview_id });
      await held;
      // The response came from the real parser/MariaDB service. Cancellation
      // may abort its browser request before this unchanged response is released.
      await route.fulfill({ response }).catch(error => { if (!browserAborted) throw error; });
    } catch (error) { rejectObserved(error); throw error; } finally { finished(); }
  });
  try {
    await dialog.getByRole('button', { name: stage === 'parse' ? 'Parse selected sources' : 'Preview exact changes', exact: true }).click();
    const pending = await realResponse;
    await expect(dialog.getByRole('status')).toContainText(stage === 'parse' ? 'Parsing static inventory' : 'Preparing exact changes');
    await expect(dialog.getByRole('button', { name: 'Cancel inventory import', exact: true })).toBeEnabled();
    const cancelled = page.waitForResponse(response => response.url().endsWith(`/inventory/uploads/${pending.request.upload_id}/cancel`));
    const aborted = page.waitForEvent('requestfailed', request => request.method() === 'POST' && request.url().endsWith(`/inventory/${stage}`));
    if (stage === 'parse') await dialog.getByRole('button', { name: 'Cancel inventory import', exact: true }).click(); else await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible(); expect((await cancelled).status()).toBe(200);
    expect((await aborted).failure()?.errorText).toMatch(/aborted|cancelled/i); browserAborted = true;
    release(); await completed; await page.unroute(routePattern);
    const headers = await mutationHeaders(page, baseURL!);
    expect((await page.request.post(`/api/v1/projects/${projectId}/inventory/parse`, { headers, data: pending.request })).status()).toBe(404);
    if (pending.previewId) expect((await page.request.post(`/api/v1/projects/${projectId}/inventory/commit`, { headers, data: { preview_id: pending.previewId, expected_revision: pending.request.expected_revision } })).status()).toBe(404);
    expect((await readTopology(page, projectId)).config.servers).toHaveLength(0);
    const fresh = await openWizard(page); await expect(fresh.getByLabel('Existing inventory source', { exact: true })).toHaveValue(''); await source(fresh, sourceId);
    await expect(fresh.getByRole('group', { name: 'Choose static source files in read order' })).toHaveCount(0);
    await upload(page, fresh, 'hosts', '[app]\nfresh-host ansible_host=192.0.2.94 ansible_user=reader\n'); const result = await parse(page, fresh); expect(result.hosts.map(host => host.alias)).toEqual(['fresh-host']);
    await selectSubsystem(fresh, 'Subsystem for group app', 'fresh-subsystem'); expect((await preview(page, fresh)).can_commit).toBe(true); await commit(page, fresh);
    expect((await readTopology(page, projectId)).config.servers.map(server => server.name)).toEqual(['fresh-host']);
  } finally { release(); if (started) await completed; await page.unroute(routePattern); }
});

test('Same-account pages keep separate project previews and reject cross-project commit', async ({ page, context, baseURL }) => {
  test.setTimeout(120000); await login(page, 'administrator'); const projectA = await newSystem(page, baseURL!, 'window A'); const dialogA = await openWizard(page); await source(dialogA); await upload(page, dialogA, 'hosts', '[app]\nsame-alias ansible_host=192.0.2.60\n'); await parse(page, dialogA); await selectSubsystem(dialogA, 'Subsystem for group app', 'subsystem-app'); const previewA = await preview(page, dialogA);
  const second = await context.newPage(); try { await second.goto('/'); const projectB = await newSystem(second, baseURL!, 'window B'); const dialogB = await openWizard(second); await source(dialogB); await upload(second, dialogB, 'hosts', '[app]\nsame-alias ansible_host=192.0.2.60\n'); await parse(second, dialogB); await selectSubsystem(dialogB, 'Subsystem for group app', 'subsystem-app'); const previewB = await preview(second, dialogB);
    expect(previewA.project_id).toBe(projectA); expect(previewB.project_id).toBe(projectB); expect(previewA.preview_id).not.toBe(previewB.preview_id); expect(await second.title()).not.toBe(await page.title());
    const headers = await mutationHeaders(page, baseURL!); expect((await page.request.post(`/api/v1/projects/${projectB}/inventory/commit`, { headers, data: { preview_id: previewA.preview_id, expected_revision: previewA.expected_revision } })).status()).toBe(404);
    await setAppearance(page, 'dark'); await screenshot(page, 'inventory-two-system-window-a-dark'); await screenshot(second, 'inventory-two-system-window-b-dark'); await setAppearance(page, 'light'); await screenshot(page, 'inventory-two-system-window-a-light'); await screenshot(second, 'inventory-two-system-window-b-light');
    await commit(page, dialogA); await expect(dialogB.getByTestId('inventory-preview-id')).toHaveText(previewB.preview_id); await commit(second, dialogB); expect((await readTopology(page, projectA)).config.servers).toHaveLength(1); expect((await readTopology(second, projectB)).config.servers).toHaveLength(1);
  } finally { await second.close(); }
});

test('Inspector cannot open inventory tools or forge any inventory endpoint', async ({ page, baseURL }) => {
  await login(page, 'inspector'); const projectId = fixture!.projects[0]; await page.goto(`/systems/${projectId}/topology`); await expect(page.getByTestId('workspace-id')).toHaveText(/^[0-9a-f-]{36}$/); await expect(page.getByRole('button', { name: 'System', exact: true })).toHaveCount(0); await expect(page.getByRole('button', { name: 'Import Ansible inventory files', exact: true })).toHaveCount(0); await expect(page.getByRole('button', { name: 'Import server JSON', exact: true })).toHaveCount(0);
  const base = `/api/v1/projects/${projectId}/inventory`; const headers = await mutationHeaders(page, baseURL!); expect((await page.request.get(`${base}/sources`)).status()).toBe(403);
  for (const [path, data] of [['sources', { name: 'Forbidden' }], ['parse', { inventory_source_id: 'missing', upload_id: 'missing', expected_revision: 1, format: 'ini', source_files: ['hosts'] }], ['preview', { project_id: projectId, inventory_source_id: 'missing', upload_id: 'missing', expected_revision: 1, format: 'ini', source_files: ['hosts'], mapping: { group_to_subsystem: {}, host_to_subsystem: {}, tag_only_groups: [], credential_mapping: {}, jump_mapping: {}, parser_mapping: {}, preserve_existing_documentation: true, preserve_existing_layout: true, delete_missing_hosts: false } }], ['commit', { preview_id: 'missing', expected_revision: 1 }], ['uploads/missing/cancel', {}], ['previews/missing/cancel', {}]] as const) expect((await page.request.post(`${base}/${path}`, { headers, data })).status()).toBe(403);
  expect((await page.request.post(`${base}/uploads?inventory_source_id=missing&expected_revision=1`, { headers: { ...headers, 'Content-Type': 'application/octet-stream', 'X-Inventory-Filename': 'hosts' }, data: Buffer.from('[app]\nhost\n') })).status()).toBe(403);
});

test('PCS 300-source canonical import and logical history selection', async ({ page, baseURL }) => {
  test.setTimeout(120000);
  const checkedFixture = JSON.parse(readFileSync(process.env.INSPECTOR_E2E_INVENTORY_FIXTURE!, 'utf8')) as { synthetic: boolean; ssh_enabled: boolean; origin: string };
  if (!checkedFixture.synthetic || checkedFixture.ssh_enabled !== false || checkedFixture.origin !== 'https://localhost:8457' || baseURL !== checkedFixture.origin) throw new Error('SSH-disabled disposable PCS fixture required.');
  await login(page, 'administrator');
  const id = await newSystem(page, baseURL, 'PCS synthetic');
  const hostvars = Object.fromEntries(Array.from({ length: 4 }, (_, node) => {
    const alias = 'pcs-node-' + (node + 1);
    const services = [...Array.from({ length: 67 }, (_, n) => 'mobile-' + String(n).padStart(2, '0')), ...Array.from({ length: 8 }, (_, n) => 'fixed-' + (node + 1) + '-' + n)];
    return [alias, { ansible_host: '192.0.2.' + (20 + node), ansible_user: 'reader', inspector_processes: services.map((name, index) => ({
      id: name, name: alias + ': ' + name, pcs_resource_name: name,
      pcs_resource_group: name === 'mobile-00' || name === 'mobile-01' ? 'mc-store-2' : name.startsWith('mobile-') ? 'mc-store-3' : null,
      log_source: { active_path: '/var/log/pcs-demo/group-' + (index % 40) + '/' + name + '.log', rotated_patterns: [], archives: [], parser_id: 'parser-review', encoding: 'utf-8', allow_symlink: false },
    })) }];
  }));
  const document = JSON.stringify({ _meta: { hostvars }, 'pcs-cluster-synthetic': { hosts: Object.keys(hostvars) }, all: { children: ['pcs-cluster-synthetic'] } }, null, 2);
  const dialog = await openWizard(page);
  await source(dialog);
  await upload(page, dialog, 'pcs-synthetic.json', document);
  const parsed = await parse(page, dialog);
  expect(parsed.process_count).toBe(300);
  await selectSubsystem(dialog, 'Subsystem for group pcs-cluster-synthetic', 'Synthetic PCS cluster');
  await dialog.getByRole('combobox', { name: /Map parser for/ }).selectOption('parser-iso-utc');
  const proposed = await preview(page, dialog);
  expect(proposed.can_commit).toBe(true);
  expect(proposed.process_count).toBe(300);
  await commit(page, dialog);
  const model = (await readTopology(page, id)).config;
  expect(model.servers).toHaveLength(4);
  expect(model.processes).toHaveLength(300);
  expect(model.connections).toHaveLength(4);
  const expectedRoots = Array.from({ length: 40 }, (_, index) => '/var/log/pcs-demo/group-' + index).sort();
  for (const connection of model.connections ?? []) expect([...connection.allowed_log_roots].sort()).toEqual(expectedRoots);
  expect(model.logical_processes).toHaveLength(99);
  await expect(page.locator('.logical-card')).toHaveCount(99);
  expect(model.logical_processes!.filter(process => process.pcs_resource_group === 'mc-store-2')).toHaveLength(2);
  await expect(page.locator('.resource-group-frame')).toHaveCount(3);
  await expect(page.locator('.resource-group-frame').getByText('mc-store-2', { exact: true })).toBeVisible();
  await page.getByRole('combobox', { name: 'Select resource group', exact: true }).selectOption({ label: 'mc-store-2 (synthetic)' });
  await expect(page.locator('.logical-details input[type=checkbox]:checked')).toHaveCount(8);
  await screenshot(page, 'pcs-resource-groups');
  await page.getByRole('button', { name: 'Group by resource group', exact: true }).click();
  await expect(page.locator('.resource-group-frame')).toHaveCount(0);
  expect((await readTopology(page, id)).config.logical_processes).toEqual(model.logical_processes);
  await page.getByRole('button', { name: 'Group by resource group', exact: true }).click();
  await page.locator('.tree').getByRole('button', { name: 'mobile-00 (4)', exact: true }).click();
  const mobile = page.locator('.logical-details');
  await expect(mobile.locator('input[type=checkbox]:checked')).toHaveCount(4);
  for (const node of ['pcs-node-1', 'pcs-node-2', 'pcs-node-3', 'pcs-node-4']) await expect(mobile).toContainText(node);
  await mobile.getByRole('button', { name: 'Edit logical process', exact: true }).click();
  const groupEditor = page.getByRole('dialog', { name: 'Edit logical process', exact: true });
  await groupEditor.getByRole('combobox', { name: 'Resource group', exact: true }).selectOption('manual');
  await groupEditor.getByLabel('Resource group name', { exact: true }).fill('Custom group');
  await groupEditor.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(groupEditor).not.toBeVisible();
  const custom = (await readTopology(page, id)).config;
  const original = model.logical_processes!.find(process => process.name === 'mobile-00')!;
  expect(custom.logical_processes!.find(process => process.id === original.id)).toMatchObject({ pcs_resource_group: 'mc-store-2', display_group: 'Custom group', instance_ids: original.instance_ids });
  expect(custom.logical_flows).toEqual(model.logical_flows);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.locator('.resource-group-frame').getByText('Custom group', { exact: true })).toHaveCount(0);
  await page.locator('.tree').getByRole('button', { name: 'mobile-00 (4)', exact: true }).click();
  await screenshot(page, 'pcs-logical-services-300');
  await mobile.getByRole('button', { name: 'Inspect selected history', exact: true }).click();
  await expect(page.locator('.history-processes input:checked')).toHaveCount(4);
  const ids = await page.locator('.history-processes input:checked').evaluateAll(elements => elements.map(element => element.getAttribute('data-process-id')));
  expect(new Set(ids)).toEqual(new Set(model.processes.filter(process => process.pcs_resource_name === 'mobile-00').map(process => process.id)));
});
