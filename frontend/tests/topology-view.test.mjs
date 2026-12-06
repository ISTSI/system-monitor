import assert from 'node:assert/strict';
import { test } from 'node:test';
import { materializeView, viewWithUnplacedItems } from '../src/topology-view.ts';

function fixture() {
  const nodes = [
    { element_id: 'subsystem', x: 48, y: 80, width: 540, height: 400, collapsed: false },
    { element_id: 'existing-server', x: 20, y: 65, width: 490, height: 240, collapsed: false },
    { element_id: 'existing-process', x: 20, y: 55, width: 440, height: 72, collapsed: false },
  ];
  return {
    schema_version: '2.0', project: { id: 'system-a', name: 'System A', revision: 1, description: '', display_timezone: 'UTC' },
    subsystems: [{ id: 'subsystem', name: 'Core' }], servers: [{ id: 'existing-server', name: 'Existing server', subsystem_id: 'subsystem' }],
    processes: [{ id: 'existing-process', name: 'Existing service', server_id: 'existing-server' }], flows: [],
    views: [{ id: 'overview', name: 'Operations', nodes, flow_ids: [] }],
  };
}

function addImportedServer(config, count = 79) {
  config.servers.push({ id: 'imported-server', name: 'Imported server', subsystem_id: 'subsystem' });
  for (let index = 0; index < count; index++) config.processes.push({ id: `imported-${index}`, name: `Imported service ${index}`, server_id: 'imported-server' });
}

test('79 imported processes appear in the current view without changing saved geometry', () => {
  const config = fixture(); addImportedServer(config);
  const original = structuredClone(config);
  const view = viewWithUnplacedItems(config, config.views[0]);
  assert.equal(view.id, 'overview'); assert.equal(view.nodes.length, 83);
  assert.deepEqual(config, original);
  assert.deepEqual(view.nodes.find(node => node.element_id === 'existing-server'), original.views[0].nodes[1]);
  assert.deepEqual(view.nodes.find(node => node.element_id === 'existing-process'), original.views[0].nodes[2]);
  assert.equal(view.nodes[0].x, 48); assert.equal(view.nodes[0].y, 80);
  const server = view.nodes.find(node => node.element_id === 'imported-server');
  const rows = view.nodes.filter(node => node.element_id.startsWith('imported-') && node.element_id !== 'imported-server');
  assert.equal(rows.length, 79); assert.equal(new Set(rows.map(row => row.y)).size, 79);
  for (const row of rows) assert.ok(row.y >= 50 && row.y + row.height <= server.height);
  assert.ok(server.y >= original.views[0].nodes[1].y + original.views[0].nodes[1].height);
  assert.deepEqual(viewWithUnplacedItems(config, config.views[0]), view);
});

test('entities deliberately placed only in another named view stay excluded', () => {
  const config = fixture(); addImportedServer(config, 1);
  config.views.push({ id: 'specialist', name: 'Specialist', nodes: [
    { ...config.views[0].nodes[0] },
    { element_id: 'imported-server', x: 20, y: 65, width: 490, height: 240, collapsed: false },
    { element_id: 'imported-0', x: 20, y: 55, width: 440, height: 72, collapsed: false },
  ], flow_ids: [] });
  assert.equal(viewWithUnplacedItems(config, config.views[0]), config.views[0]);
});

test('an unplaced child includes its required ancestors but no unrelated hidden children', () => {
  const config = fixture(); addImportedServer(config, 2);
  config.views.push({ id: 'specialist', name: 'Specialist', nodes: [
    { ...config.views[0].nodes[0] },
    { element_id: 'imported-server', x: 20, y: 65, width: 490, height: 240, collapsed: false },
    { element_id: 'imported-0', x: 20, y: 55, width: 440, height: 72, collapsed: false },
  ], flow_ids: [] });
  const view = viewWithUnplacedItems(config, config.views[0]);
  assert.ok(view.nodes.some(node => node.element_id === 'imported-server'));
  assert.ok(view.nodes.some(node => node.element_id === 'imported-1'));
  assert.equal(view.nodes.some(node => node.element_id === 'imported-0'), false);
});

test('adding imported processes to an existing server preserves its old rows and fits new rows', () => {
  const config = fixture(); config.views[0].nodes[0].collapsed = true;
  config.processes.push({ id: 'new-service', name: 'New service', server_id: 'existing-server' });
  const view = viewWithUnplacedItems(config, config.views[0]);
  const old = view.nodes.find(node => node.element_id === 'existing-process');
  const added = view.nodes.find(node => node.element_id === 'new-service');
  assert.ok(added.y >= old.y + old.height);
  assert.equal(view.nodes[0].collapsed, false); assert.equal(config.views[0].nodes[0].collapsed, true);
});

test('only an explicit layout edit materializes additions and keeps other named views unchanged', () => {
  const config = fixture(); config.views.push({ id: 'empty', name: 'Empty', nodes: [], flow_ids: [] }); addImportedServer(config);
  const view = viewWithUnplacedItems(config, config.views[0]);
  const next = materializeView(config, view);
  assert.deepEqual(next.views[0], view); assert.deepEqual(next.views[1], config.views[1]);
  assert.equal(config.views[0].nodes.length, 3);
  assert.equal(viewWithUnplacedItems(next, next.views[0]), next.views[0]);
});

test('the same local IDs in another system never share projection or mutations', () => {
  const a = fixture(); const b = fixture(); b.project.id = 'system-b'; addImportedServer(a);
  assert.equal(viewWithUnplacedItems(b, b.views[0]).nodes.length, 3);
  const shown = viewWithUnplacedItems(a, a.views[0]); shown.nodes[0].x = 999;
  assert.equal(b.views[0].nodes[0].x, 48); assert.equal(a.views[0].nodes[0].x, 48);
});
