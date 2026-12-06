import assert from 'node:assert/strict';
import { test } from 'node:test';
import { logicalGeometry, originalConnectionProcess, processDisplayEndpoint, processHandleId, processHandlePosition, processScrollTarget, projectTopologyOverflow, visibleProcessRange, SERVER_PROCESS_FRAME_HEIGHT, SERVER_PROCESS_ROW_STEP, SERVER_PROCESS_VIEWPORT_HEIGHT } from '../src/topology-overflow.ts';

function fixture(count = 79) {
  const processes = Array.from({ length: count }, (_, index) => ({ id: `p-${index + 1}`, name: `Process ${index + 1}`, description: '', tags: [], server_id: 'host-many', pcs_resource_name: null }));
  processes.push({ id: 'p-other', name: 'Other process', description: '', tags: [], server_id: 'host-other', pcs_resource_name: null });
  const height = 65 + count * 88;
  const config = { schema_version: '2.0', project: { id: 'project-a', name: 'A', description: '', revision: 1, display_timezone: 'UTC' }, subsystems: [{ id: 'subsystem', name: 'Subsystem', description: '', tags: [] }], servers: [{ id: 'host-many', name: 'Many', description: '', tags: [], subsystem_id: 'subsystem' }, { id: 'host-other', name: 'Other', description: '', tags: [], subsystem_id: 'subsystem' }], processes, flows: [{ id: 'flow-original', name: 'Last to other', source_process_id: `p-${count}`, target_process_id: 'p-other', protocol: '', description: '' }], views: [] };
  const view = { id: 'view-a', name: 'A', flow_ids: ['flow-original'], nodes: [
    { element_id: 'subsystem', x: 0, y: 0, width: 540, height: height + 345, collapsed: false },
    { element_id: 'host-many', x: 20, y: 65, width: 490, height, collapsed: false },
    { element_id: 'host-other', x: 20, y: height + 85, width: 490, height: 240, collapsed: false },
    ...processes.map((process, index) => ({ element_id: process.id, x: 20, y: process.server_id === 'host-many' ? 55 + index * 88 : 55, width: 440, height: 72, collapsed: false })),
  ] };
  return { config, view };
}

test('79-process presentation caps only the overflow frame and compacts stacked layout without changing stored identities or geometry', () => {
  const { config, view } = fixture(); const original = structuredClone({ config, view });
  const projected = projectTopologyOverflow(config, view);
  const server = projected.displayed.get('host-many');
  assert.ok(server.height >= SERVER_PROCESS_FRAME_HEIGHT && server.height < SERVER_PROCESS_FRAME_HEIGHT + 8);
  assert.equal(projected.lists.get('host-many').processIds.length, 79);
  assert.deepEqual(projected.lists.get('host-many').processIds, config.processes.slice(0, 79).map(process => process.id));
  assert.equal(projected.lists.has('host-other'), false);
  assert.equal(projected.displayed.get('host-other').y, 65 + server.height + 20);
  assert.equal(projected.displayed.get('subsystem').height, projected.displayed.get('host-other').y + 240 + 20);
  assert.deepEqual({ config, view }, original);
});

test('named-view membership and existing small-server layouts remain authoritative', () => {
  const { config, view } = fixture();
  view.nodes = view.nodes.filter(node => !node.element_id.startsWith('p-') || ['p-1', 'p-2', 'p-3', 'p-4', 'p-5', 'p-other'].includes(node.element_id));
  const projected = projectTopologyOverflow(config, view);
  assert.equal(projected.lists.size, 0); assert.deepEqual(projected.nodes, view.nodes);
});

test('row order follows existing geometry instead of mutable process names or input array order', () => {
  const { config, view } = fixture(6);
  config.processes.reverse(); config.processes.forEach(process => { process.name = 'Renamed ' + process.id; });
  view.nodes.find(node => node.element_id === 'p-6').y = 20;
  const projected = projectTopologyOverflow(config, view);
  assert.deepEqual(projected.lists.get('host-many').processIds, ['p-6', 'p-1', 'p-2', 'p-3', 'p-4', 'p-5']);
});

test('drag and resize updates return logical coordinates and never save a capped height over the original child positions', () => {
  const { config, view } = fixture(); const projected = projectTopologyOverflow(config, view);
  const other = projected.displayed.get('host-other'); const logicalOther = projected.logical.get('host-other');
  assert.deepEqual(logicalGeometry(projected, 'host-other', { x: other.x + 16, y: other.y + 24 }), { x: logicalOther.x + 16, y: logicalOther.y + 24 });
  const frame = projected.displayed.get('host-many');
  assert.deepEqual(logicalGeometry(projected, 'host-many', { width: frame.width + 24, height: frame.height + 80 }), { width: projected.logical.get('host-many').width + 24 });
  const group = projected.displayed.get('subsystem');
  assert.deepEqual(logicalGeometry(projected, 'subsystem', { height: group.height + 16 }), { height: projected.logical.get('subsystem').height + 16 });
});

test('dragging a later server across the old logical gap keeps its visual position stable on the next render', () => {
  const { config, view } = fixture(); const before = projectTopologyOverflow(config, view);
  const oldPosition = before.displayed.get('host-other');
  const moved = logicalGeometry(before, 'host-other', { y: oldPosition.y - 48 });
  const saved = structuredClone(view); saved.nodes.find(node => node.element_id === 'host-other').y = moved.y;
  const after = projectTopologyOverflow(config, saved);
  assert.equal(after.displayed.get('host-other').y, oldPosition.y - 48);
  assert.equal(after.displayed.get('host-many').y, before.displayed.get('host-many').y);
  const firstSaved = structuredClone(view); firstSaved.nodes.find(node => node.element_id === 'host-many').y += 48;
  const afterFirstMove = projectTopologyOverflow(config, firstSaved);
  assert.equal(afterFirstMove.displayed.get('host-other').y, oldPosition.y);
  assert.equal(afterFirstMove.displayed.get('host-many').y, before.displayed.get('host-many').y + 48);
});

test('cross-server flow endpoints and new connections resolve to original process IDs with scoped server handles', () => {
  const { config, view } = fixture(); const projected = projectTopologyOverflow(config, view);
  const source = processDisplayEndpoint(config, projected.lists, 'p-79', 'source');
  const target = processDisplayEndpoint(config, projected.lists, 'p-other', 'target');
  assert.deepEqual(source, { nodeId: 'host-many', handleId: processHandleId('p-79', 'source') });
  assert.deepEqual(target, { nodeId: 'p-other' });
  assert.equal(originalConnectionProcess(config, projected.lists, source.nodeId, source.handleId, 'source'), 'p-79');
  assert.equal(originalConnectionProcess(config, projected.lists, target.nodeId, null, 'target'), 'p-other');
  assert.equal(originalConnectionProcess(config, projected.lists, 'host-many', processHandleId('p-other', 'source'), 'source'), undefined);
  assert.equal(originalConnectionProcess(config, projected.lists, 'host-many', processHandleId('p-79', 'target'), 'source'), undefined);
  assert.equal(config.flows[0].source_process_id, 'p-79');
});

test('offscreen flow endpoints remain bounded proxies and selected rows reveal the nearest matching viewport', () => {
  assert.deepEqual(processHandlePosition(78, 0), { y: SERVER_PROCESS_VIEWPORT_HEIGHT - 4, proxy: 'below' });
  const lastViewport = processScrollTarget(78, 0);
  assert.equal(lastViewport, 74 * SERVER_PROCESS_ROW_STEP);
  assert.deepEqual(processHandlePosition(78, lastViewport), { y: SERVER_PROCESS_VIEWPORT_HEIGHT - 32, proxy: null });
  assert.deepEqual(processHandlePosition(0, lastViewport), { y: 4, proxy: 'above' });
  assert.equal(processScrollTarget(0, lastViewport), 0);
  assert.equal(processScrollTarget(3, 0), 0);
});

test('visible row range reports intersecting rows truthfully during partial wheel movement and skips an empty gap', () => {
  assert.deepEqual(visibleProcessRange(0, SERVER_PROCESS_VIEWPORT_HEIGHT, 79), { from: 1, to: 5 });
  assert.deepEqual(visibleProcessRange(263, SERVER_PROCESS_VIEWPORT_HEIGHT, 79), { from: 4, to: 9 });
  assert.deepEqual(visibleProcessRange(66, SERVER_PROCESS_VIEWPORT_HEIGHT, 79), { from: 2, to: 6 });
  assert.deepEqual(visibleProcessRange(5328, SERVER_PROCESS_VIEWPORT_HEIGHT, 79), { from: 75, to: 79 });
});
