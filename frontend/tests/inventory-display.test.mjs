import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyInventoryMapping } from '../src/inventory.ts';
import { inventoryCredentialOptions, inventoryLabels, inventoryMappingForPreview, namedSubsystemMapping } from '../src/inventoryDisplay.ts';

const ids = {
  subsystem: '11111111-1111-4111-8111-111111111111', server: '22222222-2222-4222-8222-222222222222',
  connection: '33333333-3333-4333-8333-333333333333', credential: '44444444-4444-4444-8444-444444444444',
  parser: '55555555-5555-4555-8555-555555555555', nextParser: '66666666-6666-4666-8666-666666666666',
};
const config = {
  project: { id: 'selected-system', name: 'Payments' },
  subsystems: [{ id: ids.subsystem, name: 'Payments services' }],
  servers: [{ id: ids.server, name: 'Original server name' }], processes: [],
  connections: [{ id: ids.connection, name: 'Saved log-reader connection', credential_ref: ids.credential }],
  parsers: [{ id: ids.parser, name: 'Original timestamp parser' }, { id: ids.nextParser, name: 'ISO UTC timestamps' }],
};
const t = source => source;
const host = { alias: 'host-import-key', name: 'Application host', address: '192.0.2.10', processes: [{ id: 'local-unit', name: 'Payments worker' }] };

test('credential choices show configured connection names and retain only explicitly available reference values', () => {
  const choices = inventoryCredentialOptions([...config.connections, { id: 'other-connection', name: 'Another connection', credential_ref: ids.credential }, { id: 'unavailable', name: 'Not configured', credential_ref: 'not-available' }], [ids.credential, ids.credential]);
  assert.deepEqual(choices, [{ id: ids.credential, name: 'Saved log-reader connection / Another connection' }]);
});

test('preview names resolve nested identifiers while preserving exact current and proposed parser/server choices', () => {
  const mapping = { ...emptyInventoryMapping(), parser_mapping: { [ids.parser]: ids.nextParser } };
  const records = [
    { kind: 'host', alias: host.alias, target_id: ids.server, changes: [{ field: 'server', after: { name: host.name, connection_id: ids.connection } }] },
    { kind: 'process', alias: host.alias, target_id: 'new-process-id', local_id: 'local-unit', changes: [] },
  ];
  const labels = inventoryLabels(config, { hosts: [host] }, { records }, mapping, inventoryCredentialOptions(config.connections, [ids.credential]), t);
  const values = { subsystem_id: ids.subsystem, server_id: ids.server, connection_id: ids.connection, credential_ref: ids.credential, log_source: { parser_id: ids.nextParser, active_path: '/var/log/unchanged.log' } };
  const result = labels.value(values);
  assert.deepEqual(result, { Subsystem: 'Payments services', Server: 'Application host', Connection: 'Saved log-reader connection', 'Saved SSH credentials': 'Saved log-reader connection', 'Log source': { Parser: 'ISO UTC timestamps', 'Active log path': '/var/log/unchanged.log' } });
  assert.ok(Object.values(ids).every(id => !JSON.stringify(result).includes(id)));
  assert.equal(labels.value(ids.server, 'server_id', true), 'Original server name');
  assert.equal(labels.value(ids.parser, 'parser_id', true), 'Original timestamp parser');
  assert.equal(labels.value(ids.nextParser, 'parser_id'), 'ISO UTC timestamps');
  assert.equal(labels.recordName(records[0]), 'Application host');
  assert.equal(labels.recordName(records[1]), 'Application host — Payments worker');
  assert.equal(values.server_id, ids.server);
});

test('unresolvable typed references use understandable labels without leaking identifiers or changing literal paths', () => {
  const labels = inventoryLabels(config, null, null, emptyInventoryMapping(), [], t);
  assert.equal(labels.reference('parser_id', 'unknown-parser'), 'Parser awaiting mapping');
  assert.equal(labels.reference('credential_ref', 'unresolved-secret-ref'), 'Credentials awaiting configuration');
  assert.equal(labels.reference('subsystem_id', 'foreign-system-subsystem'), 'New subsystem from import');
  assert.equal(labels.value({ active_path: '/var/log/55555555-5555-4555-8555-555555555555.log' })['Active log path'], '/var/log/55555555-5555-4555-8555-555555555555.log');
});

test('explicit named subsystem creation is staged atomically, keeps identifiers as values and drops unused drafts from preview', () => {
  const mapping = emptyInventoryMapping();
  const next = namedSubsystemMapping(config, mapping, 'host_to_subsystem', host.alias, '  New payments subsystem  ', 'new-stable-subsystem-id');
  assert.equal(next.host_to_subsystem[host.alias], 'new-stable-subsystem-id');
  assert.equal(next.new_subsystem_names['new-stable-subsystem-id'], 'New payments subsystem');
  assert.deepEqual(mapping, emptyInventoryMapping());
  const unused = { ...next, new_subsystem_names: { ...next.new_subsystem_names, 'unused-id': 'Unused draft' } };
  assert.deepEqual(inventoryMappingForPreview(unused).new_subsystem_names, { 'new-stable-subsystem-id': 'New payments subsystem' });
  assert.equal(unused.new_subsystem_names['unused-id'], 'Unused draft');
  const labels = inventoryLabels(config, null, null, next, [], t);
  assert.equal(labels.reference('subsystem_id', 'new-stable-subsystem-id'), 'New payments subsystem');
});

test('new subsystem names use the shared Unicode-casefold uniqueness and reject control characters', () => {
  assert.throws(() => namedSubsystemMapping(config, emptyInventoryMapping(), 'host_to_subsystem', host.alias, 'PAYMENTS SERVICES', 'new-id'), /already exists/);
  const unicode = { ...config, subsystems: [{ id: 'street', name: 'Straße' }] };
  assert.throws(() => namedSubsystemMapping(unicode, emptyInventoryMapping(), 'host_to_subsystem', host.alias, 'STRASSE', 'new-id'), /already exists/);
  assert.throws(() => namedSubsystemMapping(config, emptyInventoryMapping(), 'host_to_subsystem', host.alias, 'Unsafe\nname', 'new-id'), /control characters/);
});
