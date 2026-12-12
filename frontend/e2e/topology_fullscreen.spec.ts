import { expect, test, type Page, type BrowserContext } from '@playwright/test';
import { defaultGeometry, type Config } from '../src/topology';
import { casefold } from '../src/logHighlight';
import { serveBuiltAssets, systemAction } from './ui';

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

async function mockApi(context: BrowserContext, role: string, language = 'en', theme = 'light', allowWrites = false, sourceConfig = config) {
  if (built) await serveBuiltAssets(context, 'http://127.0.0.1:5194');
  let workspaceCount = 0;
  let revision = 1, currentConfig = structuredClone(sourceConfig);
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
    else if (path === `${base}/search` && method === 'POST') {
      const { q } = route.request().postDataJSON() as { q: string };
      json = { results: [
        ...currentConfig.processes.filter(process => casefold(process.name).includes(casefold(q))).map(process => ({ kind: 'process', id: process.id, name: process.name, view_id: 'overview' })),
        ...(currentConfig.logical_processes ?? []).filter(process => casefold(process.name).includes(casefold(q))).map(process => ({ kind: 'logical_process', id: process.id, name: process.name, view_id: null })),
      ] };
    }
    else if (path === `${base}/topology` && method === 'PUT' && allowWrites && role === 'administrator') {
      const update = route.request().postDataJSON() as { expected_revision: number; config: Config };
      expect(update.expected_revision).toBe(revision);
      writes.push(update); currentConfig = structuredClone(update.config); revision++;
      json = { project_id: 'synthetic', revision, editable: true, archived: false, can_undo: true, can_redo: false, logical_materialized: true, config: currentConfig };
    }
    else if (path === `${base}/workspaces` && method === 'POST') json = { project_id: 'synthetic', workspace_id: `test-workspace-${++workspaceCount}`, state: 'active', revision: 1, live_session_ids: [] };
    else if (path.startsWith(`${base}/workspaces/`) && path.endsWith('/detach') && method === 'POST') json = {};
    else if ([`${base}/investigations`, `${base}/bundle-investigations`, `${base}/live-sessions`].includes(path) && method === 'GET') json = { project_id: 'synthetic', items: [] };
    else if (path === `${base}/usage` && method === 'GET') json = { project_id: 'synthetic' };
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

test('Administrator can drag grouped cards and headings and persist independent free layout', async ({ page, context }) => {
  const fixture = structuredClone(config);
  fixture.logical_processes = fixture.logical_processes!.slice(0, 4).map((p, index) => ({
    ...p, display_group: index < 2 ? 'Resource A' : 'Resource B',
  }));
  const api = await mockApi(context, 'administrator', 'en', 'light', true, fixture);
  await page.goto(built ? '/systems/synthetic/topology' : '/e2e/topology_fullscreen.harness.html?role=administrator&language=en&theme=light&topology=logical');
  const cards = page.locator('.logical-card');
  await expect(cards).toHaveCount(4);
  await page.getByRole('button', { name: 'Full screen', exact: true }).click();
  await settledViewport(page);
  const node = (id: string) => page.locator('.react-flow__node[data-id="' + id + '"]');
  const drag = async (locator: ReturnType<Page['locator']>, dx: number, dy: number) => {
    const box = (await locator.boundingBox())!;
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + dx, y + dy, { steps: 12 }); await page.mouse.up();
  };
  const card = node('logical-0').locator('.logical-card');
  await drag(card, 55, 45);
  await expect.poll(() => api.writes.length).toBe(1);
  const first = api.writes[0].config.logical_processes!;
  expect(first[0].grouped_position).toBeDefined();
  expect(first[0].grouped_position!.x % 8).toBe(0);
  expect(first[0].grouped_position!.y % 8).toBe(0);
  expect(first[0].grouped_position).not.toEqual({ x: 24, y: 58 });
  expect(first.map(p => [p.id, p.x, p.y, p.instance_ids, p.display_group])).toEqual(fixture.logical_processes!.map(p => [p.id, p.x, p.y, p.instance_ids, p.display_group]));
  const heading = page.locator('.resource-group-heading').filter({ hasText: 'Resource A' });
  await expect(heading).toBeVisible();
  await drag(heading, 45, 50);
  await expect.poll(() => api.writes.length).toBe(2);
  const second = api.writes[1].config.logical_processes!;
  const delta = (index: number) => ({ x: second[index].grouped_position!.x - first[index].grouped_position!.x, y: second[index].grouped_position!.y - first[index].grouped_position!.y });
  expect(delta(0)).not.toEqual({ x: 0, y: 0 });
  expect(delta(0)).toEqual(delta(1));
  expect(delta(2)).toEqual({ x: 0, y: 0 });
  expect(delta(3)).toEqual({ x: 0, y: 0 });
  expect(api.writes[1].config.logical_flows).toEqual(fixture.logical_flows);
  await page.screenshot({ path: 'test-results/topology-fullscreen/grouped-drag.png' });
  await page.getByRole('button', { name: 'Group by resource group' }).click();
  await expect(page.locator('.resource-group-frame')).toHaveCount(0);
  await settledViewport(page);
  await drag(card, 48, 35);
  await expect.poll(() => api.writes.length).toBe(3);
  const third = api.writes[2].config.logical_processes!;
  expect([third[0].x, third[0].y]).not.toEqual([first[0].x, first[0].y]);
  expect(third.map(p => p.grouped_position)).toEqual(second.map(p => p.grouped_position));
  await page.reload();
  await expect(page.locator('.resource-group-frame')).toHaveCount(2);
  // Saved group positions are rendered rather than regenerated from name order.
  for (const p of second) {
    await expect.poll(() => node(p.id).evaluate(el => {
      const transform = new DOMMatrixReadOnly(getComputedStyle(el).transform);
      return { x: transform.m41, y: transform.m42 };
    })).toEqual(p.grouped_position);
  }
  expect(api.writes).toHaveLength(3);
  expect(api.unexpected).toEqual([]);
});

test('Inspector grouped layout is read-only', async ({ page, context }) => {
  const fixture = structuredClone(config);
  fixture.logical_processes = fixture.logical_processes!.slice(0, 4).map(p => ({ ...p, display_group: 'Resource A' }));
  const api = await mockApi(context, 'inspector', 'en', 'light', false, fixture);
  await page.goto(built ? '/systems/synthetic/topology' : '/e2e/topology_fullscreen.harness.html?role=inspector&language=en&theme=light&topology=logical');
  await expect(page.locator('.logical-card')).toHaveCount(4);
  await expect(page.locator('.react-flow__node.draggable')).toHaveCount(0);
  await expect(page.locator('.resource-group-heading.movable')).toHaveCount(0);
  await expect(page.locator('.logical-group-resize')).toHaveCount(0);
  expect(api.writes).toHaveLength(0);
});

test('resize logical resource frames without moving cards; persist sizes across reload and clamp shrink', async ({ page, context }) => {
  const fixture = structuredClone(config);
  fixture.logical_processes = fixture.logical_processes!.slice(0, 4).map((p, index) => ({
    ...p, display_group: index < 2 ? 'Resource A' : 'Resource B',
  }));
  const api = await mockApi(context, 'administrator', 'en', 'dark', true, fixture);
  await page.goto(built ? '/systems/synthetic/topology' : '/e2e/topology_fullscreen.harness.html?role=administrator&language=en&theme=dark&topology=logical');
  await expect(page.locator('.logical-card')).toHaveCount(4);
  await page.getByRole('button', { name: 'Full screen', exact: true }).click();
  await settledViewport(page);
  const a = page.locator('.react-flow__node-resourceGroup').filter({ hasText: 'Resource A' });
  const b = page.locator('.react-flow__node-resourceGroup').filter({ hasText: 'Resource B' });
  const grip = a.locator('.logical-group-resize');
  const dims = (locator: ReturnType<Page['locator']>) => locator.evaluate(el => ({ width: (el as HTMLElement).offsetWidth, height: (el as HTMLElement).offsetHeight }));
  const cardPositions = () => page.locator('.react-flow__node-logical').evaluateAll(els => els.map(el => {
    const m = new DOMMatrixReadOnly(getComputedStyle(el).transform);
    return { x: m.m41, y: m.m42 };
  }));
  const drag = async (dx: number, dy: number) => {
    const box = (await grip.boundingBox())!;
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    await page.mouse.move(x,y); await page.mouse.down(); await page.mouse.move(x+dx,y+dy,{ steps: 12 }); await page.mouse.up();
  };
  const initial = await dims(a), other = await dims(b), positions = await cardPositions();
  await expect(grip).toBeVisible();
  await drag(80, 65);
  await expect.poll(() => api.writes.length).toBe(1);
  const resized = api.writes[0].config.logical_group_sizes!;
  expect(resized).toHaveLength(1);
  expect(resized[0]).toMatchObject({ kind: 'manual', cluster: null, name: 'resource a' });
  expect(resized[0].width).toBeGreaterThan(initial.width);
  expect(resized[0].height).toBeGreaterThan(initial.height);
  await expect.poll(() => dims(a)).toEqual({ width: resized[0].width, height: resized[0].height });
  expect(await dims(b)).toEqual(other);
  expect(await cardPositions()).toEqual(positions);
  expect(api.writes[0].config.logical_processes!.map(p => ({ ...p, grouped_position: undefined }))).toEqual(fixture.logical_processes!.map(p => ({ ...p, grouped_position: undefined })));
  expect(api.writes[0].config.logical_flows).toEqual(fixture.logical_flows);
  await page.screenshot({ path: 'test-results/topology-fullscreen/grouped-resize.png' });
  await page.reload();
  await expect.poll(() => dims(a)).toEqual({ width: resized[0].width, height: resized[0].height });
  expect(await cardPositions()).toEqual(positions);
  await page.getByRole('button', { name: 'Full screen', exact: true }).click();
  await settledViewport(page);
  await drag(-250, -180);
  await expect.poll(() => api.writes.length).toBe(2);
  await expect.poll(() => dims(a)).toEqual(initial);
  expect(await cardPositions()).toEqual(positions);
  expect(await dims(b)).toEqual(other);
  // Keyboard resizing is available without a pointer gesture.
  await grip.focus();
  await grip.press('ArrowRight');
  await expect.poll(() => api.writes.length).toBe(3);
  await expect.poll(() => dims(a)).toEqual({ width: api.writes[2].config.logical_group_sizes![0].width, height: initial.height });
  expect(api.writes[2].config.logical_group_sizes![0].width).toBeGreaterThan(initial.width);
  expect(await cardPositions()).toEqual(positions);
  expect(api.unexpected).toEqual([]);
});

test('same physical process names remain readable and host-specific in search and details', async ({ page, context }) => {
  const same = structuredClone(config);
  same.processes.find(p => p.id === 'process-0')!.name = 'Shared service';
  same.processes.find(p => p.id === 'process-8')!.name = 'Shared service';
  const api = await mockApi(context, 'inspector', 'en', 'light', false, same);
  await open(page, 'inspector');
  await page.getByRole('textbox', { name: 'Search this system' }).fill('Shared service');
  const matches = page.locator('.search-results button');
  await expect(matches).toHaveCount(2);
  await expect(matches.nth(0).locator('strong')).toHaveText('Shared service');
  await expect(matches.nth(1).locator('strong')).toHaveText('Shared service');
  await expect(matches.nth(0)).toContainText('Host 0');
  await expect(matches.nth(1)).toContainText('Host 1');
  await matches.nth(1).click();
  const details = page.getByRole('region', { name: 'Process details' });
  await expect(details.getByRole('heading', { name: 'Shared service' })).toBeVisible();
  await expect(details.locator('dd', { hasText: 'Host 1' })).toBeVisible();
  await page.screenshot({ path: '../test-results/pcs-clean-names.png' });
  expect(api.unexpected).toEqual([]);
});

for (const [role, theme] of [['administrator', 'light'], ['inspector', 'dark']]) {
  test(`${role}: compact log process choices and independent topology selections`, async ({ page, context }, info) => {
    const api = await mockApi(context, role, 'en', theme);
    await open(page, role, 'en', theme, 'logical');
    const logical = page.locator('.logical-details');
    const physical = page.locator('.process-details:not(.logical-details)');
    const switchMode = (mode: string) => page.getByRole('button', { name: mode + ' topology', exact: true }).click();
    await page.locator('.tree-process').filter({ hasText: /^Logical service 0 / }).click();
    const instances = logical.locator('.logical-instance-list input');
    await expect(instances).toHaveCount(4);
    await instances.nth(1).uncheck();
    await switchMode('Physical');
    await page.locator('.tree-process').filter({ hasText: /^Service 5$/ }).click();
    await expect(physical.getByRole('heading', { name: 'Service 5', exact: true })).toBeVisible();
    await switchMode('Logical');
    await expect(logical).toContainText('3 of 4 instances selected');
    await expect(instances.nth(1)).not.toBeChecked();
    await expect(page.locator('.logical-card.selected')).toHaveCount(1);
    await switchMode('Physical');
    await expect(physical.getByRole('heading', { name: 'Service 5', exact: true })).toBeVisible();
    await expect(page.locator('.tree-process.selected')).toHaveText('Service 5');
    await switchMode('Logical');

    // A topology handoff opens only its checked physical instances.
    await logical.getByRole('button', { name: 'Inspect selected history' }).click();
    const history = page.getByRole('group', { name: 'Configured processes', exact: true });
    await expect(history.getByRole('checkbox')).toHaveCount(3);
    await expect(history.getByRole('checkbox', { checked: true })).toHaveCount(3);
    await history.getByRole('button', { name: 'Show all configured processes' }).click();
    await expect(history.getByRole('checkbox')).toHaveCount(96);
    await expect(history.getByRole('checkbox', { checked: true })).toHaveCount(3);
    await history.locator('input[data-process-id="process-95"]').check();
    await history.getByRole('button', { name: 'Show only selected processes' }).click();
    await expect(history.getByRole('checkbox')).toHaveCount(4);
    await history.locator('input[data-process-id="process-95"]').click();
    await expect(history.getByRole('checkbox')).toHaveCount(3);
    await expect(history.getByRole('button', { name: 'Show all configured processes' })).toBeFocused();
    await history.screenshot({ path: info.outputPath('history-compact.png') });

    await page.getByRole('button', { name: 'Live monitor', exact: true }).click();
    const live = page.getByRole('group', { name: 'Processes to monitor', exact: true });
    await expect(live.getByRole('checkbox')).toHaveCount(0);
    await expect(live).toContainText('No processes selected');
    await live.getByRole('button', { name: 'Show all configured processes' }).click();
    await expect(live.getByRole('checkbox')).toHaveCount(96);
    await live.locator('input[data-process-id="process-95"]').check();
    await live.getByRole('button', { name: 'Show only selected processes' }).click();
    await expect(live.getByRole('checkbox')).toHaveCount(1);
    await expect(live.locator('input[data-process-id="process-95"]')).toBeChecked();
    await live.screenshot({ path: info.outputPath('live-compact.png') });

    const other = await context.newPage();
    await open(other, role, 'en', theme, 'logical');
    await expect(other.locator('.logical-details')).toHaveCount(0);
    await other.getByRole('button', { name: 'Physical topology', exact: true }).click();
    await expect(other.locator('.tree-process.selected')).toHaveCount(0);
    await other.getByRole('link', { name: 'Log history', exact: true }).click();
    await expect(other.getByRole('group', { name: 'Configured processes', exact: true }).getByRole('checkbox')).toHaveCount(0);
    await other.close();

    await page.getByRole('link', { name: 'Topology', exact: true }).click();
    await expect(logical).toContainText('3 of 4 instances selected');
    await logical.getByRole('button', { name: 'Synthetic transfer' }).click();
    await expect(logical.getByRole('heading', { name: 'Synthetic transfer' })).toBeVisible();
    await switchMode('Physical');
    await expect(physical.getByRole('heading', { name: 'Service 5', exact: true })).toBeVisible();
    await switchMode('Logical');
    await expect(logical.getByRole('heading', { name: 'Synthetic transfer' })).toBeVisible();
    expect(api.workspaceCount()).toBe(2);
    expect(api.unexpected).toEqual([]);
    expect(api.writes).toEqual([]);
  });
}


test('process search excludes resource-group and other metadata matches', async ({ page, context }, info) => {
  const fixture = structuredClone(config);
  for (const [index, name] of ['ldap', 'urdencoder_2_0_22', 'GUI'].entries()) {
    const process = fixture.processes[index + 1];
    Object.assign(process, { name, pcs_resource_group: 'mc-gui', description: 'gui documentation', tags: ['gui-tag'] });
    const logical = fixture.logical_processes!.find(group => group.instance_ids.includes(process.id))!;
    Object.assign(logical, { name, pcs_resource_group: 'mc-gui', pcs_resource: 'gui-resource', pcs_cluster: 'gui-cluster', display_group: 'mc-gui', description: 'gui documentation' });
  }
  const api = await mockApi(context, 'inspector', 'en', 'light', false, fixture);
  await open(page, 'inspector', 'en', 'light', 'logical');
  const explorer = page.getByRole('textbox', { name: 'Search this system' });
  await explorer.fill('gUi');
  const results = page.locator('.search-results button');
  await expect(results).toHaveCount(2);
  await expect(results.locator('strong')).toHaveText(['GUI', 'GUI']);
  const logicalSearch = page.getByLabel('Search logical processes', { exact: true });
  await logicalSearch.fill('gUi');
  const logicalResults = page.locator('.logical-results button');
  await expect(logicalResults).toHaveText(['GUI']);
  await page.locator('.search-results').screenshot({ path: info.outputPath('process-name-search.png') });
  await logicalSearch.fill('mc-gui');
  await expect(logicalResults).toHaveCount(0);
  await explorer.fill('mc-gui');
  await expect(page.locator('.search-count')).toHaveText('0 results in this system');
  await expect(results).toHaveCount(0);
  await explorer.fill('ldap');
  await expect(results.locator('strong')).toHaveText(['ldap', 'ldap']);
  await results.first().click();
  await expect(page.locator('.process-details').getByRole('heading', { name: 'ldap', exact: true })).toBeVisible();
  expect(api.unexpected).toEqual([]);
});


test('historical source access error names the host and file, without the system ID', async ({ page, context }) => {
  const api = await mockApi(context, 'inspector', 'en', 'light');
  await context.route('**/api/v1/projects/synthetic/collections/plan', async route => {
    expect(route.request().postDataJSON().process_ids).toEqual(['process-0']);
    await route.fulfill({ status: 422, json: { error: {
      code: 'SOURCE_PERMISSION_DENIED', message: 'The log-read account cannot access a configured source.',
      details: { source_failures: [{ host: 'Host 0', process: 'Service 0', path: '/logs/app.log.1' }] },
      request_id: 'synthetic-request',
    } } });
  });
  await open(page, 'inspector');
  await page.locator('.tree-process').filter({ hasText: /^Service 0$/ }).click();
  await page.getByRole('button', { name: 'Inspect this process history', exact: true }).click();
  await expect(page.locator('.history-heading:visible')).toContainText('Synthetic topology');
  await expect(page.locator('.history-heading:visible')).not.toContainText('(synthetic)');
  await page.getByRole('button', { name: 'Preview collection plan', exact: true }).click();
  const error = page.getByRole('alert');
  await expect(error).toContainText('Host: Host 0');
  await expect(error).toContainText('Process: Service 0');
  await expect(error).toContainText('File or pattern: /logs/app.log.1');
  await expect(error).not.toContainText('(synthetic)');
  expect(api.unexpected).toEqual([]);
});


test('new collection minimizes investigation tools and scrolls to review on the production route', async ({ page, context }) => {
  const api = await mockApi(context, 'inspector', 'en', 'light');
  const project_id = 'synthetic';
  const base = `/api/v1/projects/${project_id}`;
  const from = '2026-12-09T10:00:00.000000Z', to = '2026-12-09T11:00:00.000000Z';
  const coverage = [{ source_revision_id: 'fixture-source', process_id: 'process-0', remote_path: '/logs/app.log', status: 'completed', events: 1, bytes: 40, expanded_bytes: 40, error_code: null, checksum: 'fixture-checksum', byte_start: 0, byte_end: 40 }];
  const job = { project_id, investigation_id: 'review-job', job_id: 'review-job', workspace_id: 'test-workspace-1', process_ids: ['process-0'], from, to, status: 'completed', demo_mode: false, source_snapshot_revision: 1, source_count: 1, scanned_sources: 1, event_count: 1, parse_issue_count: 0, downloaded_bytes: 40, expanded_bytes: 40, coverage_status: 'complete_for_scanned_candidates', coverage, errors: [] };
  let queryCount = 0;
  await context.route('**/api/v1/projects/synthetic/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === base + '/collections') {
      const input = route.request().postDataJSON();
      expect(input.process_ids).toEqual(['process-0']);
      job.from = input.from; job.to = input.to; job.workspace_id = input.workspace_id;
      return route.fulfill({ status: 202, json: job });
    }
    if (path === base + '/investigations/review-job') return route.fulfill({ json: job });
    if (path === base + '/investigations/review-job/workspace') return route.fulfill({ json: { project_id, investigation_id: job.investigation_id, revision: 0, saved: false, title: '', notes: '', pinned: false, process_ids: job.process_ids, from: job.from, to: job.to, filter: { include: [], exclude: [], include_mode: 'all', case_sensitive: true }, per_process_filters: {}, layout: 'merged', collection_references: [job.investigation_id], availability: 'retained', source_snapshot_revision: 1 } });
    if (path === base + '/investigations/review-job/bookmarks') return route.fulfill({ json: { project_id, investigation_id: job.investigation_id, revision: 0, items: [] } });
    if (path === base + '/investigations/review-job/query') {
      queryCount++;
      const event = { schema_version: '1.0', project_id, event_id: 'fixture-event', process_id: 'process-0', server_id: 'host-0', process_name_snapshot: 'Service 0', server_name_snapshot: 'Host 0', raw_line: 'Collected synthetic log for review', timestamp_original: job.from, timestamp_utc: job.from, timestamp_us: 1, received_at: job.from, parse_status: 'parsed', metadata: {}, source: { source_revision_id: 'fixture-source', remote_path: '/logs/app.log', archive_member: null, member_ordinal: null, byte_start: 0, byte_end: 40, line_number: 1, content_sha256: 'fixture-checksum' } };
      return route.fulfill({ json: { project_id, items: [event], next_cursor: null, matched_count: 1, parse_issue_count: 0, source_snapshot_revision: 1, partial: false, coverage, availability: 'retained' } });
    }
    return route.fallback();
  });
  await page.addInitScript(() => {
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function(options) {
      if (this.matches('.history-results')) document.documentElement.dataset.reviewJumps = String(Number(document.documentElement.dataset.reviewJumps ?? 0) + 1);
      original.call(this, options);
    };
  });
  await open(page, 'inspector');
  await page.locator('.tree-process').filter({ hasText: /^Service 0$/ }).click();
  await page.getByRole('button', { name: 'Inspect this process history', exact: true }).click();
  const disclosure = page.locator('.investigation-disclosure:visible');
  await expect(disclosure).toHaveJSProperty('open', false);
  await disclosure.locator(':scope > summary').click();
  await expect(disclosure).toHaveJSProperty('open', true);
  await page.getByRole('button', { name: 'Collect sources', exact: true }).click();
  await expect(page.getByText('Collected synthetic log for review', { exact: true })).toBeInViewport();
  await expect(disclosure).toHaveJSProperty('open', false);
  await expect(page.locator('html')).toHaveAttribute('data-review-jumps', '1');
  await expect(page.locator('.history-result-summary')).not.toContainText('? synthetic');
  expect(queryCount).toBeGreaterThan(0);
  expect(api.unexpected).toEqual([]);
});


test('flow endpoint lists use each logical process once in alphabetical order from either topology', async ({ page, context }, info) => {
  const fixture = structuredClone(config);
  const groups = fixture.logical_processes!;
  for (const [index, name] of ['zeta', 'alpha', 'Alpha2', 'alpha10'].entries()) groups[index].name = name;
  const expectedLabels = ['alpha', 'Alpha2', 'alpha10', ...groups.slice(4).map(group => group.name), 'zeta'];
  groups.reverse();
  const api = await mockApi(context, 'administrator', 'en', 'light', true, fixture);
  await open(page, 'administrator', 'en', 'light', 'physical');
  const dialog = page.getByRole('dialog', { name: 'Add flow', exact: true });
  async function checkChoices() {
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('Choose logical processes, not individual host instances.');
    for (const label of ['Source', 'Target']) {
      const select = dialog.getByLabel(label, { exact: true });
      await expect(select.locator('option[value=""]')).toHaveText('Select a logical process');
      const options = select.locator('option:not([value=""])');
      await expect(options).toHaveText(expectedLabels);
      expect((await options.evaluateAll(elements => elements.map(element => (element as HTMLOptionElement).value))).sort()).toEqual(groups.map(group => group.id).sort());
      await expect(select.locator('option[value="logical-0"]')).toHaveCount(1);
      await expect(select.locator('option[value="process-0"], option[value="process-8"]')).toHaveCount(0);
    }
  }
  await systemAction(page, 'Add flow');
  await checkChoices();
  await expect(page.getByRole('button', { name: 'Logical topology', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect(api.writes).toHaveLength(0);
  await page.getByRole('button', { name: 'Add flow', exact: true }).click();
  await checkChoices();
  await dialog.getByLabel('Name', { exact: true }).fill('Logical-only transfer');
  await dialog.getByLabel('Source', { exact: true }).selectOption('logical-1');
  await dialog.getByLabel('Target', { exact: true }).selectOption('logical-0');
  await dialog.screenshot({ path: info.outputPath('logical-flow-endpoints.png') });
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(api.writes).toHaveLength(1);
  expect(api.writes[0].config.logical_flows!.find(flow => flow.name === 'Logical-only transfer')).toMatchObject({ source_id: 'logical-1', target_id: 'logical-0' });
  expect(api.writes[0].config.flows).toEqual(fixture.flows);
  expect(api.writes[0].config.logical_processes).toEqual(fixture.logical_processes);
  expect(api.unexpected).toEqual([]);
});


test('logical process membership checklist is alphabetical by process then host, without changing member order', async ({ page, context }, info) => {
  const fixture = structuredClone(config);
  const processes = fixture.processes;
  for (const [id, name] of [['process-0', 'zeta'], ['process-1', 'alpha'], ['process-2', 'Alpha2'], ['process-3', 'alpha10'], ['process-8', 'alpha']]) {
    processes.find(process => process.id === id)!.name = name;
  }
  const expected = ['alpha · Host 0', 'alpha · Host 1', 'Alpha2 · Host 0', 'alpha10 · Host 0',
    ...processes.filter(process => process.name.startsWith('Service ')).map(process => `${process.name} · ${fixture.servers.find(server => server.id === process.server_id)!.name}`),
    'zeta · Host 0'];
  processes.reverse();
  const api = await mockApi(context, 'administrator', 'en', 'light', true, fixture);
  await open(page, 'administrator', 'en', 'light', 'logical');
  const add = page.getByRole('dialog', { name: 'Add logical process', exact: true });
  await page.getByRole('button', { name: 'Add logical process', exact: true }).click();
  await expect(add.locator('.logical-instance-list label')).toHaveText(expected);
  await expect(add.locator('input[name="instance"]:checked')).toHaveCount(0);
  await add.locator('input[value="process-1"]').check();
  await add.locator('input[value="process-2"]').check();
  await add.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect(api.writes).toHaveLength(0);

  await page.getByLabel('Search logical processes', { exact: true }).fill('Logical service 0');
  await page.locator('.logical-results').getByRole('button', { name: 'Logical service 0', exact: true }).click();
  await page.getByRole('button', { name: 'Edit logical process', exact: true }).click();
  const edit = page.getByRole('dialog', { name: 'Edit logical process', exact: true });
  await expect(edit.locator('.logical-instance-list label')).toHaveText(expected);
  expect((await edit.locator('input[name="instance"]:checked').evaluateAll(elements => elements.map(element => (element as HTMLInputElement).value))).sort()).toEqual([...clustered].sort());
  await edit.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(edit).toHaveCount(0);
  expect(api.writes[0].config.logical_processes!.find(group => group.id === 'logical-0')!.instance_ids).toEqual(clustered);
  expect(api.writes[0].config.processes).toEqual(processes);

  await page.getByRole('button', { name: 'Add logical process', exact: true }).click();
  await expect(add.locator('.logical-instance-list label')).toHaveText(expected);
  await add.getByLabel('Name', { exact: true }).fill('Alphabetically selected instances');
  await add.locator('input[value="process-1"]').check();
  await add.locator('input[value="process-2"]').check();
  await add.screenshot({ path: info.outputPath('alphabetical-instance-list.png') });
  await add.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(add).toHaveCount(0);
  expect(api.writes[1].config.logical_processes!.find(group => group.name === 'Alphabetically selected instances')!.instance_ids).toEqual(['process-2', 'process-1']);
  expect(api.writes[1].config.processes).toEqual(processes);
  expect(api.unexpected).toEqual([]);
});
