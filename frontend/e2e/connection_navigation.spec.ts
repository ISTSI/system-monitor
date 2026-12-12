// TEST ONLY: real workspace and dialogs, synthetic API responses, no SSH or credentials.
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { defaultGeometry, type Config } from '../src/topology';

const errors = new WeakMap<BrowserContext, string[]>();
const sourceName = 'Synthetic connection';
const config: Config = {
  schema_version: '2.0',
  project: { id: 'synthetic', name: 'Synthetic connections', description: '', revision: 1, display_timezone: 'UTC' },
  subsystems: [{ id: 'group', name: 'Synthetic subsystem', description: '', tags: [] }],
  servers: [{ id: 'server', name: 'Synthetic server', subsystem_id: 'group', connection_id: 'connection', description: '', tags: [] }],
  connections: [{ id: 'connection', name: sourceName, host: '192.0.2.10', port: 22, username: 'logreader', credential_ref: 'synthetic-reference', jump_connection_id: null, allowed_log_roots: ['/var/log'] }],
  processes: [], flows: [], views: [],
};
config.views = [{ id: 'overview', name: 'Overview', nodes: defaultGeometry(config), flow_ids: [] }];

test.beforeEach(async ({ context }) => {
  const found: string[] = []; errors.set(context, found);
  const observe = (page: Page) => {
    page.on('pageerror', error => found.push(error.message));
    page.on('console', message => { if (message.type() === 'error') found.push(message.text()); });
  };
  context.pages().forEach(observe); context.on('page', observe);
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'http://127.0.0.1:5194') { found.push(`External request blocked: ${url.origin}`); return route.abort(); }
    if (url.pathname === '/favicon.ico') return route.fulfill({ status: 204 });
    return route.fallback();
  });
});

test.afterEach(async ({ context }) => { expect(errors.get(context)).toEqual([]); });

async function mockApi(context: BrowserContext) {
  let current = structuredClone(config), revision = 1, workspaceCount = 0;
  const writes: Config[] = [];
  const unexpected: string[] = [];
  const base = '/projects/synthetic';
  const model = () => ({ project_id: 'synthetic', revision, editable: true, archived: false, can_undo: false, can_redo: false, config: current });
  await context.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '');
    const method = route.request().method();
    const project = { project_id: 'synthetic', name: current.project.name, description: '', revision, archived: false };
    let json: object;
    if (path === '/auth/csrf' && method === 'GET') json = { csrf_token: 'test-only' };
    else if (path === '/projects' && method === 'GET') json = { items: [project] };
    else if (path === base && method === 'GET') json = { ...project, demo: true, subsystems: [] };
    else if (path === `${base}/topology` && method === 'GET') json = model();
    else if (path === `${base}/topology` && method === 'PUT') {
      const update = route.request().postDataJSON() as { expected_revision: number; config: Config };
      expect(update.expected_revision).toBe(revision);
      expect(update.config.project.id).toBe('synthetic');
      writes.push(structuredClone(update.config)); current = structuredClone(update.config);
      current.project.revision = ++revision; json = model();
    }
    else if (path === `${base}/workspaces` && method === 'POST') json = { project_id: 'synthetic', workspace_id: `test-workspace-${++workspaceCount}`, state: 'active', revision: 1, live_session_ids: [] };
    else if (path.startsWith(`${base}/workspaces/`) && path.endsWith('/detach') && method === 'POST') json = {};
    else if ([`${base}/investigations`, `${base}/bundle-investigations`].includes(path) && method === 'GET') json = { project_id: 'synthetic', items: [] };
    else if (path === `${base}/connections/connection/access` && method === 'GET') json = {
      project_id: 'synthetic', connection_id: 'connection', config_revision: revision, jump_connection_id: null,
      credential: { configured: false, revision: 0 }, host_key: { approved: false, revision: 0 }, vault_available: false,
    };
    else if (path === `${base}/connections/connection/source-access` && method === 'GET') json = {
      project_id: 'synthetic', connection_id: 'connection', config_revision: revision, manual_confirmation_required: true,
      approval: { approved: false, revision: 0, expires_us: null }, roots: ['/var/log'], process_ids: [],
    };
    else { unexpected.push(`${method} ${path}`); await route.abort(); return; }
    await route.fulfill({ json });
  });
  return { writes, unexpected, current: () => current, workspaceCount: () => workspaceCount };
}

async function open(page: Page, theme = 'light') {
  await page.goto(`/e2e/topology_fullscreen.harness.html?theme=${theme}&topology=physical`);
  await expect(page.getByTestId('workspace-id')).toHaveText(/test-workspace-/);
}

const list = (page: Page) => page.getByRole('dialog', { name: 'Connection profiles', exact: true });
const editor = (page: Page, adding = false) => page.getByRole('dialog', { name: adding ? 'Add connection' : 'Edit connection', exact: true });
const row = (page: Page, name = sourceName) => list(page).locator('.profile-list > div').filter({ has: page.getByText(name, { exact: true }) });

async function openList(page: Page) {
  await page.getByRole('button', { name: 'System', exact: true }).click();
  await page.getByRole('menuitem', { name: 'List connections', exact: true }).click();
  await expect(list(page)).toBeVisible();
}

async function expectOnlyDialog(page: Page, dialog: Locator) {
  await expect(dialog).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(1);
}

for (const theme of ['light', 'dark']) test(`connection editing, creation and copy return to the refreshed list in ${theme} theme`, async ({ page, context }, testInfo) => {
  const api = await mockApi(context); await open(page, theme); await openList(page);
  for (const close of ['cancel', 'header', 'escape']) {
    await row(page).getByRole('button', { name: /^Edit\b/ }).click();
    await expectOnlyDialog(page, editor(page)); await expect(list(page)).toHaveCount(0);
    await editor(page).getByLabel('Name', { exact: true }).fill('Unsaved connection');
    if (close === 'cancel') await editor(page).getByRole('button', { name: 'Cancel', exact: true }).click();
    else if (close === 'header') await editor(page).getByRole('button', { name: 'Close dialog', exact: true }).click();
    else await page.keyboard.press('Escape');
    await expectOnlyDialog(page, list(page)); await expect(row(page)).toBeVisible();
    expect(api.writes).toEqual([]);
  }
  await row(page).getByRole('button', { name: /^Edit\b/ }).click();
  await editor(page).getByLabel('Name', { exact: true }).fill('Updated connection');
  await page.screenshot({ path: testInfo.outputPath(`${theme}-editor.png`), animations: 'disabled' });
  await editor(page).getByRole('button', { name: 'Save connection', exact: true }).click();
  await expectOnlyDialog(page, list(page)); await expect(row(page, 'Updated connection')).toBeVisible();
  expect(api.writes).toHaveLength(1);
  expect(api.current().connections![0]).toEqual({ ...config.connections![0], name: 'Updated connection' });

  await list(page).getByRole('button', { name: 'Add connection', exact: true }).click();
  await expectOnlyDialog(page, editor(page, true));
  await editor(page, true).getByRole('button', { name: 'Cancel', exact: true }).click();
  await expectOnlyDialog(page, list(page)); expect(api.writes).toHaveLength(1);
  await row(page, 'Updated connection').getByRole('button', { name: /^Copy\b/ }).click();
  await expectOnlyDialog(page, editor(page, true));
  await editor(page, true).getByRole('button', { name: 'Cancel', exact: true }).click();
  await expectOnlyDialog(page, list(page)); expect(api.writes).toHaveLength(1);

  await row(page, 'Updated connection').getByRole('button', { name: /^Edit\b/ }).click();
  await editor(page).getByRole('button', { name: 'Copy', exact: true }).click();
  await expectOnlyDialog(page, editor(page, true));
  await editor(page, true).getByLabel('Name', { exact: true }).fill('Copied connection');
  await editor(page, true).getByRole('button', { name: 'Save connection', exact: true }).click();
  await expectOnlyDialog(page, list(page)); await expect(row(page, 'Copied connection')).toBeVisible();
  expect(api.writes).toHaveLength(2); expect(api.current().connections).toHaveLength(2);
  expect(api.current().connections![1].id).not.toBe('connection');
  await page.screenshot({ path: testInfo.outputPath(`${theme}-restored-list.png`), animations: 'disabled' });
  await list(page).getByRole('button', { name: 'Close dialog', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(api.unexpected).toEqual([]); expect(api.workspaceCount()).toBe(1);
});

test('access settings return to their list while direct detail edits return to details', async ({ page, context }) => {
  const api = await mockApi(context); await open(page); await openList(page);
  await row(page).getByRole('button', { name: /^Password and test\b/ }).click();
  const access = page.getByRole('dialog', { name: 'SSH password & connection test', exact: true });
  await expectOnlyDialog(page, access); await expect(list(page)).toHaveCount(0);
  await expect(access.getByTestId('ssh-password-status')).toContainText('No password is stored');
  await access.getByRole('button', { name: 'Close', exact: true }).click();
  await expectOnlyDialog(page, list(page));
  await list(page).getByRole('button', { name: 'Close dialog', exact: true }).click();
  await page.locator('.explorer').getByRole('button', { name: 'Synthetic server', exact: true }).click();
  await page.getByRole('button', { name: 'Edit SSH connection', exact: true }).click();
  await expectOnlyDialog(page, editor(page));
  await editor(page).getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.process-details h3')).toHaveText('Synthetic server');
  await page.getByRole('button', { name: 'Password & connection test', exact: true }).click();
  await expectOnlyDialog(page, access);
  await access.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(api.writes).toEqual([]); expect(api.unexpected).toEqual([]);
});

test('same-system pages in one browser context keep independent connection dialogs', async ({ page, context }) => {
  const api = await mockApi(context); await open(page); await openList(page);
  const duplicate = await context.newPage();
  try {
    await open(duplicate);
    const firstWorkspace = await page.getByTestId('workspace-id').innerText();
    await expect(duplicate.getByTestId('workspace-id')).not.toHaveText(firstWorkspace);
    await expect(duplicate.getByRole('dialog')).toHaveCount(0);
    await openList(duplicate); await row(duplicate).getByRole('button', { name: /^Edit\b/ }).click();
    await editor(duplicate).getByLabel('Name', { exact: true }).fill('Other page draft');
    await row(page).getByRole('button', { name: /^Edit\b/ }).click();
    await editor(page).getByRole('button', { name: 'Cancel', exact: true }).click();
    await expectOnlyDialog(page, list(page));
    await expectOnlyDialog(duplicate, editor(duplicate));
    await expect(editor(duplicate).getByLabel('Name', { exact: true })).toHaveValue('Other page draft');
    await list(page).getByRole('button', { name: 'Close dialog', exact: true }).click();
    await expectOnlyDialog(duplicate, editor(duplicate));
    await editor(duplicate).getByRole('button', { name: 'Cancel', exact: true }).click();
    await expectOnlyDialog(duplicate, list(duplicate));
    expect(api.writes).toEqual([]); expect(api.unexpected).toEqual([]); expect(api.workspaceCount()).toBe(2);
  } finally { await duplicate.close(); }
});
