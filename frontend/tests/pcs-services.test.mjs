import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pcsServices } from '../src/pcs-services.ts';

const server = (id, tags) => ({ id, name: id, tags });
const process = (id, server_id, pcs_resource_name = 'app') => ({ id, server_id, pcs_resource_name, log_source: { active_path: '/logs/app.log' } });

test('groups only explicitly tagged hosts in the same cluster, never cross-system or untagged hosts', () => {
  const config = { project: { id: 'system-a' },
    servers: [server('a', ['pcs-cluster-main']), server('b', ['pcs-cluster-main']), server('c', ['pcs-cluster-other']), server('d', []), server('e', ['pcs-cluster-main', 'pcs-cluster-other'])],
    processes: [process('p1', 'a'), process('p2', 'b'), process('p3', 'c'), process('p4', 'd'), process('p5', 'e'), process('p6', 'a', null)] };
  const groups = pcsServices(config);
  assert.deepEqual(groups.map(v => [v.cluster, v.sources.map(s => s.id)]), [['main', ['p1', 'p2']], ['other', ['p3']]]);
  assert.notEqual(groups[0].key, pcsServices({ ...config, project: { id: 'system-b' } })[0].key);
  assert.equal(config.processes.length, 6);
  const inspectorProjection = { ...config, processes: config.processes.map(process => { const projected = { ...process }; delete projected.log_source; return projected; }) };
  assert.deepEqual(pcsServices(inspectorProjection), groups);
});
