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
const clustered = ['process-0', 'process-8', 'process-16', 'process-24'];
config.logical_processes = [
  { id: 'logical-0', name: 'Logical service 0', description: '', instance_ids: clustered, pcs_cluster: 'Synthetic cluster', pcs_resource: 'service-0', x: 0, y: 0 },
  ...config.processes.filter(process => !clustered.includes(process.id)).map((process, i) => ({ id: `logical-${i + 1}`, name: `Logical service ${i + 1}`, description: '', instance_ids: [process.id], pcs_cluster: null, pcs_resource: null, x: (i + 1) % 6 * 280, y: Math.floor((i + 1) / 6) * 130 })),
];
config.logical_flows = [{ id: 'logical-flow', name: 'Synthetic transfer', description: 'Original documented transfer', protocol: 'TCP', source_id: 'logical-0', target_id: 'logical-1' }];

async function mockApi(context: BrowserContext, role: string, language = 'en', theme = 'light', allowWrites = false) {
  if (built) await serveBuiltAssets(context, 'http://127.0.0.1:5194');
  let workspaceCount = 0;
  let revision = 1, currentConfig = structuredClone(config);
  const writes: { expected_revision: number; config: Config }[] = [];
  const unexpected: string[] = [];
  await context.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '');
    const method = route.request().method();
    const base = '/projects/synthetic';
    const project = { project_id: 'synthetic', name: config.project.name, description: '', revision, archived: false };
    let json: object;
    if (path === '/ui/bootstrap' && method === 'GET') json = { branding: 'TEST ONLY · System Inspector', demo_mode: true, default_theme_mode: theme, default_language: language, historical_demo_enabled: false };
    else if (path === '/auth/session' && method === 'GET') json = { user_id: 'test', username: 'test', display_name: 'Test', role, must_change_password: false };
    else if (path === '/me/preferences' && method === 'GET') json = { revision: 1, theme_mode: theme, language };
    else if (path === '/auth/csrf' && method === 'GET') json = { csrf_token: 'test-only' };
    else if (path === '/projects' && method === 'GET') json = { items: [project] };
    else if (path === base && method === 'GET') json = { ...project, demo: true, subsystems: [] };
    else if (path === `${base}/topology` && method === 'GET') json = { project_id: 'synthetic', revision, editable: role === 'administrator', archived: false, can_undo: false, can_redo: false, logical_materialized: true, config: currentConfig };
    else if (path === `${base}/topology` && method === 'PUT' && allowWrites && role === 'administrator') {
      const update = route.request().postDataJSON() as { expected_revision: number; config: Config };
      expect(update.expected_revision).toBe(revision);
      writes.push(update); currentConfig = structuredClone(update.config); revision++;
      json = { project_id: 'synthetic', revision, editable: true, archived: false, can_undo: true, can_redo: false, logical_materialized: true, config: currentConfig };
    }
    else if (path === `${base}/workspaces` && method === 'POST') json = { project_id: 'synthetic', workspace_id: `test-workspace-${++workspaceCount}`, state: 'active', revision: 1, live_session_ids: [] };
    else if (path.startsWith(`${base}/workspaces/`) && path.endsWith('/detach') && method === 'POST') json = {};
    else if ([`${base}/investigations`, `${base}/bundle-investigations`].includes(path) && method === 'GET') json = { project_id: 'synthetic', items: [] };
    else { unexpected.push(`${method} ${path}`); await route.fulfill({ status: 404, json: {} }); return; }
    await route.fulfill({ json });
  });
  return { unexpected, writes, workspaceCount: () => workspaceCount };
}

async function open(page: Page, role: string, language = 'en', theme = 'light', mode = 'physical') {
  await page.goto(built ? `/systems/synthetic/topology?topology=${mode}` : `/e2e/topology_fullscreen.harness.html?role=${role}&language=${language}&theme=${theme}&topology=${mode}`);
  if (mode === 'physical') await expect(page.locator('.reactflow-canvas')).toHaveAttribute('aria-busy', 'false');
  else await expect(page.locator('.logical-card')).toHaveCount(config.logical_processes!.length);
  await expect(page.getByTestId('workspace-id')).toHaveText(/test-workspace-/);
}

async function assertExpanded(page: Page, mode = 'physical') {
  const panel = page.locator('.topology-area:modal');
  await expect(panel).toBeVisible();
  const viewport = page.viewportSize()!;
  const rect = (await panel.boundingBox())!;
  expect(rect).toEqual({ x: 0, y: 0, width: viewport.width, height: viewport.height });
  const canvas = (await page.locator(mode === 'logical' ? '.logical-canvas' : '.reactflow-canvas').boundingBox())!;
  const inset = mode === 'logical' ? 10 : 0;
  expect(canvas.width).toBeGreaterThanOrEqual(viewport.width - 2 * inset - 2);
  expect(canvas.y + canvas.height).toBeCloseTo(viewport.height - inset, 0);
  await expect(page.locator('.process-details:visible')).toHaveCount(0);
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
    await expect(page.locator('section.process-details')).toContainText('Service 0');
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
    await expect(page.locator('section.process-details')).toContainText('Service 0');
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
    await expect(page.locator('section.process-details')).toHaveCount(0);
    await expect(page.getByTestId('workspace-id')).toHaveText(workspace!);
    expect(api.workspaceCount()).toBe(1);
    expect(api.unexpected).toEqual([]);
    expect(errors).toEqual([]);
  });

  test(`${role}: logical full screen uses the entire viewport and retains instance selection`, async ({ page, context }) => {
    const api = await mockApi(context, role);
    const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
    await open(page, role, 'en', 'light', 'logical');
    const canvas = page.locator('.logical-canvas');
    const details = page.locator('.logical-details');
    const search = page.getByLabel('Search logical processes', { exact: true });
    const button = page.getByRole('button', { name: 'Full screen', exact: true });
    const exit = page.getByRole('button', { name: 'Exit full screen', exact: true });
    const workspace = await page.getByTestId('workspace-id').textContent();

    // The initial unselected graph also needs to outgrow its normal cap.
    const initial = (await canvas.boundingBox())!;
    await button.click();
    await assertExpanded(page, 'logical');
    expect((await canvas.boundingBox())!.height).toBeGreaterThan(initial.height);
    await exit.click();

    // Reproduce a selected clustered logical service with a search result and
    // an excluded physical instance, as in the reported full-screen layout.
    await search.fill('Logical service 0');
    await page.locator('.logical-results').getByRole('button', { name: 'Logical service 0', exact: true }).click();
    await expect(details).toBeVisible();
    const instances = details.locator('.logical-instance-list input[type=checkbox]');
    await expect(instances).toHaveCount(4);
    await instances.nth(1).uncheck();
    const oldCanvas = (await canvas.boundingBox())!;
    const oldViewport = await settledViewport(page);
    const graph = await canvas.elementHandle();
    await button.click();
    await assertExpanded(page, 'logical');
    expect((await canvas.boundingBox())!.height).toBeGreaterThan(oldCanvas.height);
    expect(await canvas.evaluate((element, original) => element === original, graph)).toBe(true);
    await expect(search).toHaveValue('Logical service 0');
    expect(await settledViewport(page)).toBe(oldViewport);
    await expect(details).toBeHidden();
    if (role === 'administrator') {
      await page.getByRole('button', { name: 'Add logical process', exact: true }).click();
      await expect(page.getByRole('dialog', { name: 'Add logical process', exact: true })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog', { name: 'Add logical process', exact: true })).toHaveCount(0);
      await expect(exit).toBeVisible();
    }
    await page.keyboard.press('Escape');
    await expect(button).toBeFocused();
    await expect(details).toBeVisible();
    await expect(details).toContainText('3 of 4 instances selected');
    await expect(instances.nth(1)).not.toBeChecked();
    await expect(search).toHaveValue('Logical service 0');
    expect(await settledViewport(page)).toBe(oldViewport);
    expect((await canvas.boundingBox())!.width).toBeCloseTo(oldCanvas.width, 0);
    expect((await canvas.boundingBox())!.height).toBeCloseTo(oldCanvas.height, 0);

    await button.click();
    await page.setViewportSize({ width: 1920, height: 1080 });
    await assertExpanded(page, 'logical');
    expect((await canvas.boundingBox())!.height).toBeGreaterThan(650);
    await canvas.locator('.react-flow__controls-fitview').click();
    await settledViewport(page);
    if (role === 'administrator') await page.screenshot({ path: 'test-results/topology-fullscreen/logical-light-expanded.png' });
    await page.setViewportSize({ width: 640, height: 480 });
    await assertExpanded(page, 'logical');
    await exit.click();
    await expect(details).toBeVisible();
    await expect(instances.nth(1)).not.toBeChecked();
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

test('logical full screen is isolated between same-context pages and survives switching diagrams', async ({ page, context }) => {
  const api = await mockApi(context, 'inspector', 'pl', 'dark');
  await open(page, 'inspector', 'pl', 'dark', 'logical');
  const other = await context.newPage();
  await open(other, 'inspector', 'pl', 'dark', 'logical');
  const otherWorkspace = await other.getByTestId('workspace-id').textContent();
  await page.getByRole('button', { name: 'Pełny ekran', exact: true }).click();
  await page.setViewportSize({ width: 1920, height: 1080 });
  await assertExpanded(page, 'logical');
  await page.locator('.logical-canvas .react-flow__controls-fitview').click();
  await settledViewport(page);
  await page.screenshot({ path: 'test-results/topology-fullscreen/logical-dark-expanded.png' });
  await page.getByRole('button', { name: 'Topologia fizyczna', exact: true }).click();
  await expect(page.locator('.reactflow-canvas')).toHaveAttribute('aria-busy', 'false');
  await assertExpanded(page);
  await page.getByRole('button', { name: 'Topologia logiczna', exact: true }).click();
  await assertExpanded(page, 'logical');
  await expect(other.locator('.topology-area:modal')).toHaveCount(0);
  await expect(other.locator('.logical-canvas')).toBeVisible();
  await expect(other.getByRole('button', { name: 'Pełny ekran', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Pełny ekran', exact: true })).toBeFocused();
  await expect(other.getByTestId('workspace-id')).toHaveText(otherWorkspace!);
  expect(api.workspaceCount()).toBe(2);
  expect(api.unexpected).toEqual([]);
});

async function assertRegularLogicalLayout(page: Page, selected: boolean) {
  const panel = page.locator('.topology-area:not(:modal)');
  const canvas = page.locator('.logical-canvas');
  const rect = (await panel.boundingBox())!;
  const graph = (await canvas.boundingBox())!;
  const workspace = (await page.locator('.workspace-body').boundingBox())!;
  expect(rect.y + rect.height).toBeCloseTo(workspace.y + workspace.height - 1, 0);
  expect(graph.y + graph.height).toBeCloseTo(rect.y + rect.height - 10, 0);
  expect(graph.height).toBeGreaterThanOrEqual(240);
  if (page.viewportSize()!.height >= 1200) expect(graph.height).toBeGreaterThan(650);
  else if (page.viewportSize()!.height >= 1000) expect(graph.height).toBeGreaterThan(540);
  expect(await panel.evaluate(element => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(2);
  const details = page.locator('.logical-details:visible');
  await expect(details).toHaveCount(selected ? 1 : 0);
  if (selected) {
    const sidebar = (await details.boundingBox())!;
    expect(sidebar.x).toBeGreaterThan(graph.x + graph.width);
    expect(sidebar.y).toBeCloseTo(graph.y, 0);
    expect(sidebar.height).toBeCloseTo(graph.height, 0);
  } else expect(graph.width).toBeCloseTo(rect.width - 20, 0);
}

for (const role of ['administrator', 'inspector']) {
  test(`${role}: regular logical layout fills the workspace with or without details`, async ({ page, context }) => {
    const api = await mockApi(context, role);
    await page.setViewportSize({ width: 1920, height: 1080 });
    await open(page, role, 'en', 'light', 'logical');
    await assertRegularLogicalLayout(page, false);
    const search = page.getByLabel('Search logical processes', { exact: true });
    await search.fill('Logical service 0');
    await page.locator('.logical-results').getByRole('button', { name: 'Logical service 0', exact: true }).click();
    await expect(page.locator('.logical-details')).toBeVisible();
    await assertRegularLogicalLayout(page, true);
    const instances = page.locator('.logical-details .logical-instance-list input[type=checkbox]');
    await instances.nth(2).uncheck();
    await page.locator('.logical-canvas .react-flow__controls-fitview').click();
    await settledViewport(page);
    if (role === 'administrator') await page.screenshot({ path: 'test-results/topology-fullscreen/logical-regular-selected.png' });
    await page.setViewportSize({ width: 1920, height: 1200 });
    await assertRegularLogicalLayout(page, true);
    await page.setViewportSize({ width: 1866, height: 768 });
    await assertRegularLogicalLayout(page, true);
    await page.setViewportSize({ width: 1280, height: 720 });
    await assertRegularLogicalLayout(page, true);
    await page.getByRole('button', { name: 'Hide details', exact: true }).click();
    await assertRegularLogicalLayout(page, false);
    await page.getByRole('button', { name: 'Show details', exact: true }).click();
    await assertRegularLogicalLayout(page, true);
    await expect(instances.nth(2)).not.toBeChecked();
    await page.setViewportSize({ width: 640, height: 480 });
    await expect(page.locator('.logical-canvas')).toBeVisible();
    await expect(page.locator('.logical-details')).toBeVisible();
    await instances.nth(2).scrollIntoViewIfNeeded();
    await expect(instances.nth(2)).toBeInViewport();
    expect(api.workspaceCount()).toBe(1);
    expect(api.unexpected).toEqual([]);
  });
}

test('reverse logical flow endpoints in the draft, cancel or save one revision without changing metadata', async ({ page, context }) => {
  const api = await mockApi(context, 'administrator', 'en', 'light', true);
  await open(page, 'administrator', 'en', 'light', 'logical');
  await page.getByLabel('Search logical processes', { exact: true }).fill('Synthetic transfer');
  await page.locator('.logical-results').getByRole('button', { name: 'Synthetic transfer', exact: true }).click();
  const details = page.locator('.logical-details');
  const edge = page.getByTestId('rf__edge-logical-flow');
  await expect(edge).toHaveAttribute('aria-label', 'Edge from logical-0 to logical-1');
  await expect(details).toContainText('Logical service 0 → Logical service 1');
  const edit = details.getByRole('button', { name: 'Edit selected', exact: true });
  const dialog = page.getByRole('dialog', { name: 'Edit flow', exact: true });
  const source = dialog.getByLabel('Source', { exact: true });
  const target = dialog.getByLabel('Target', { exact: true });
  const reverse = dialog.getByRole('button', { name: 'Reverse direction', exact: true });
  await edit.click();
  await expect(source).toHaveValue('logical-0');
  await expect(target).toHaveValue('logical-1');
  expect(await reverse.evaluate(element => element.previousElementSibling?.querySelector('select')?.name)).toBe('source');
  expect(await reverse.evaluate(element => element.nextElementSibling?.querySelector('select')?.name)).toBe('target');
  await reverse.click();
  await expect(source).toHaveValue('logical-1');
  await expect(target).toHaveValue('logical-0');
  await expect(dialog.getByLabel('Name', { exact: true })).toHaveValue('Synthetic transfer');
  await expect(dialog.getByLabel('Protocol', { exact: true })).toHaveValue('TCP');
  await expect(dialog.getByRole('textbox', { name: 'Description', exact: true })).toHaveValue('Original documented transfer');
  expect(api.writes).toHaveLength(0);
  await reverse.click();
  await expect(source).toHaveValue('logical-0');
  await expect(target).toHaveValue('logical-1');
  await reverse.click();
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(details).toContainText('Logical service 0 → Logical service 1');
  expect(api.writes).toHaveLength(0);

  await edit.click();
  await expect(source).toHaveValue('logical-0');
  await reverse.click();
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(details).toContainText('Logical service 1 → Logical service 0');
  await expect(edge).toHaveAttribute('aria-label', 'Edge from logical-1 to logical-0');
  expect(api.writes).toHaveLength(1);
  const expected = structuredClone(config);
  expected.logical_flows![0] = { ...expected.logical_flows![0], source_id: 'logical-1', target_id: 'logical-0' };
  expect(api.writes[0]).toMatchObject({ expected_revision: 1, config: expected });
  await edit.click();
  await expect(source).toHaveValue('logical-1');
  await expect(target).toHaveValue('logical-0');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();

  await page.getByRole('button', { name: 'Add flow', exact: true }).click();
  const newDialog = page.getByRole('dialog', { name: 'Add flow', exact: true });
  await expect(newDialog.getByRole('button', { name: 'Reverse direction' })).toBeDisabled();
  await newDialog.getByLabel('Source', { exact: true }).selectOption('logical-2');
  await newDialog.getByLabel('Target', { exact: true }).selectOption('logical-3');
  await newDialog.getByRole('button', { name: 'Reverse direction' }).click();
  await expect(newDialog.getByLabel('Source', { exact: true })).toHaveValue('logical-3');
  await expect(newDialog.getByLabel('Target', { exact: true })).toHaveValue('logical-2');
  await newDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect(api.writes).toHaveLength(1);
  expect(api.unexpected).toEqual([]);
});

test('Polish flow editor presents the localized reverse button in the regular dark workspace', async ({ page, context }) => {
  const api = await mockApi(context, 'administrator', 'pl', 'dark');
  await open(page, 'administrator', 'pl', 'dark', 'logical');
  await page.getByLabel('Szukaj procesów logicznych', { exact: true }).fill('Synthetic transfer');
  await page.locator('.logical-results').getByRole('button', { name: 'Synthetic transfer', exact: true }).click();
  await page.locator('.logical-details').getByRole('button', { name: 'Edytuj wybrany element', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Edytuj przepływ', exact: true });
  const reverse = dialog.getByRole('button', { name: 'Odwróć kierunek', exact: true });
  await reverse.click();
  await expect(dialog.locator('select[name=source]')).toHaveValue('logical-1');
  await expect(dialog.locator('select[name=target]')).toHaveValue('logical-0');
  await page.screenshot({ path: 'test-results/topology-fullscreen/logical-flow-reverse.png' });
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  expect(api.writes).toHaveLength(0);
  expect(api.unexpected).toEqual([]);
});
