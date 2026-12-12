import { casefold } from './logHighlight.ts';
import type { InventoryHost, InventoryMapping, InventoryParsed, InventoryPreview } from './inventory';
import type { Config, Connection } from './topology';

export type InventoryOption = { id: string; name: string };
type Translate = (source: string, values?: Record<string, string | number>) => string;
type PreviewRecord = InventoryPreview['records'][number];
const object = (value: unknown): Record<string, unknown> | null => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;

export function inventoryHostName(host: InventoryHost): string {
  return host.name ?? host.alias;
}

export function inventoryCredentialOptions(connections: Connection[], allowedRefs: string[]): InventoryOption[] {
  return [...new Set(allowedRefs)].map(id => ({ id, name: connections.filter(connection => connection.credential_ref === id).map(connection => connection.name).join(' / ') }))
    .filter(option => !!option.name).sort((a, b) => a.name.localeCompare(b.name));
}

export function namedSubsystemMapping(config: Config, mapping: InventoryMapping, field: 'host_to_subsystem' | 'group_to_subsystem', key: string, name: string, id: string): InventoryMapping {
  const trimmed = name.trim();
  if (!trimmed || Array.from(trimmed).length > 256 || /\p{Cc}/u.test(trimmed)) throw new Error('Enter a subsystem name of up to 256 characters without control characters.');
  const existing = [...config.subsystems, ...Object.entries(mapping.new_subsystem_names ?? {}).map(([id, name]) => ({ id, name }))];
  if (existing.some(option => casefold(option.name) === casefold(trimmed))) throw new Error('A subsystem with this name already exists. Choose it from the list.');
  return { ...mapping, [field]: { ...mapping[field], [key]: id }, new_subsystem_names: { ...mapping.new_subsystem_names, [id]: trimmed } };
}

export function inventoryMappingForPreview(mapping: InventoryMapping): InventoryMapping {
  const used = new Set([...Object.values(mapping.host_to_subsystem), ...Object.values(mapping.group_to_subsystem)]);
  return { ...mapping, new_subsystem_names: Object.fromEntries(Object.entries(mapping.new_subsystem_names ?? {}).filter(([id]) => used.has(id))) };
}

const fields: Record<string, string> = {
  server: 'Server', connection: 'Connection', name: 'Name', subsystem_id: 'Subsystem', connection_id: 'Connection',
  host: 'Host address', port: 'SSH port', username: 'SSH username', credential_ref: 'Saved SSH credentials',
  jump_connection_id: 'Jump connection', allowed_log_roots: 'Allowed log roots', server_id: 'Server',
  pcs_resource_name: 'PCS resource name', pcs_resource_group: 'PCS resource group', logical_process: 'Logical process', log_source: 'Log source', active_path: 'Active log path',
  rotated_patterns: 'Rotated file patterns', archives: 'Archives', path_pattern: 'Archive path pattern',
  member_patterns: 'Archive member patterns', parser_id: 'Parser', encoding: 'Encoding', allow_symlink: 'Allow symlinks', tags: 'Tags',
};

export function inventoryLabels(config: Config, parsed: InventoryParsed | null, preview: InventoryPreview | null, mapping: InventoryMapping, credentials: InventoryOption[], t: Translate) {
  const subsystems = new Map(config.subsystems.map(item => [item.id, item.name]));
  for (const [id, name] of Object.entries(mapping.new_subsystem_names ?? {})) subsystems.set(id, name);
  const servers = new Map(config.servers.map(item => [item.id, item.name]));
  const processes = new Map(config.processes.map(item => [item.id, item.name]));
  const connections = new Map(config.connections?.map(item => [item.id, item.name]) ?? []);
  const parsers = new Map(config.parsers?.map(item => [item.id, item.name]) ?? []);
  const credentialNames = new Map(credentials.map(item => [item.id, item.name]));
  const currentServers = new Map(servers); const currentProcesses = new Map(processes); const currentConnections = new Map(connections);
  const hosts = new Map(parsed?.hosts.map(host => [host.alias, host]) ?? []);
  for (const record of preview?.records ?? []) {
    const host = hosts.get(record.alias);
    if (record.kind === 'host' && host) {
      servers.set(record.target_id, inventoryHostName(host));
      for (const change of record.changes) if (change.field === 'server') {
        const after = object(change.after);
        if (typeof after?.connection_id === 'string' && !connections.has(after.connection_id)) connections.set(after.connection_id, inventoryHostName(host));
      }
    }
    if (record.kind === 'process') {
      const process = host?.processes.find(process => process.id === record.local_id);
      if (process) processes.set(record.target_id, process.name);
    }
  }
  function reference(field: string, id: unknown, current = false): string {
    if (id === null || id === undefined || id === '') return t('None');
    if (typeof id !== 'string') return t('Not assigned');
    switch (field) {
      case 'subsystem_id': return subsystems.get(id) ?? t('New subsystem from import');
      case 'server_id': return (current ? currentServers : servers).get(id) ?? t('Imported server');
      case 'connection_id': case 'jump_connection_id': return (current ? currentConnections : connections).get(id) ?? t('Connection awaiting configuration');
      case 'parser_id': return parsers.get(id) ?? t('Parser awaiting mapping');
      case 'credential_ref': return credentialNames.get(id) ?? t('Credentials awaiting configuration');
      case 'id': return subsystems.get(id) ?? (current ? currentServers : servers).get(id) ?? (current ? currentProcesses : processes).get(id) ?? (current ? currentConnections : connections).get(id) ?? parsers.get(id) ?? t('New item');
      default: return id;
    }
  }
  function value(input: unknown, field = '', current = false): unknown {
    if (['id', 'subsystem_id', 'server_id', 'connection_id', 'jump_connection_id', 'parser_id', 'credential_ref'].includes(field)) return reference(field, input, current);
    if (input === null || input === undefined) return t('None');
    if (Array.isArray(input)) return input.map(item => value(item, '', current));
    const record = object(input);
    if (record) return Object.fromEntries(Object.entries(record).map(([key, child]) => [t(fields[key] ?? key), value(child, key, current)]));
    return input;
  }
  function recordName(record: PreviewRecord): string {
    if (record.kind === 'subsystem') return subsystems.get(record.target_id) ?? t('New subsystem from import');
    const host = hosts.get(record.alias);
    if (record.kind === 'host') return (host && inventoryHostName(host)) ?? servers.get(record.target_id) ?? t('Imported server');
    const process = host?.processes.find(process => process.id === record.local_id);
    return [host ? inventoryHostName(host) : null, process?.name ?? processes.get(record.target_id) ?? t('Imported process')].filter(Boolean).join(' — ');
  }
  return { reference, value, recordName, fieldName: (field: string) => field.split('.').map(part => t(fields[part] ?? part)).join(' / ') };
}
