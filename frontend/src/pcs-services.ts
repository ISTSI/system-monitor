import type { Config } from './topology';

export type PcsService = {
  key: string;
  cluster: string;
  resource: string;
  sources: { id: string; host: string }[];
};

// Explicit Administrator-managed cluster tags, never a hostname heuristic.
// The caller supplies only the selected project's topology.
export function pcsServices(config: Config): PcsService[] {
  const servers = new Map(config.servers.map(server => [server.id, server]));
  const groups = new Map<string, PcsService>();
  for (const process of config.processes) {
    // Inspector topology intentionally omits log_source; do not depend on admin-only fields.
    if (!process.pcs_resource_name) continue;
    const server = servers.get(process.server_id);
    if (!server) continue;
    const clusters = server.tags.filter(tag => /^pcs-cluster-[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(tag));
    if (clusters.length !== 1) continue;
    const cluster = clusters[0].slice('pcs-cluster-'.length);
    const resource = process.pcs_resource_name;
    const key = JSON.stringify([config.project.id, cluster, resource]);
    const group = groups.get(key) ?? { key, cluster, resource, sources: [] };
    group.sources.push({ id: process.id, host: server.name });
    groups.set(key, group);
  }
  return Array.from(groups.values()).sort((a, b) => a.cluster.localeCompare(b.cluster) || a.resource.localeCompare(b.resource));
}
