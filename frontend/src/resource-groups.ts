import type { LogicalProcess, LogicalGroupIdentity, LogicalGroupSize } from './topology.ts';
import { casefold } from './logHighlight.ts';

export type ResourceSection = { id: string; identity: LogicalGroupIdentity; name: string | null; cluster: string | null; members: LogicalProcess[] };

// These are visual sections, never domain objects or flow endpoints. The
// project, cluster and exact CIB group ID fence similarly named groups.
export function resourceSections(projectId: string, processes: LogicalProcess[]): ResourceSection[] {
  const sections = new Map<string, ResourceSection>();
  for (const process of processes) {
    const manual = process.display_group;
    const imported = manual === undefined && process.pcs_cluster && process.pcs_resource_group;
    const name = manual !== undefined ? manual : imported ? process.pcs_resource_group! : null;
    const cluster = imported ? process.pcs_cluster : null;
    const identity: LogicalGroupIdentity = { kind: manual ? 'manual' : imported ? 'pcs' : 'ungrouped', cluster, name: manual ? casefold(manual) : name };
    const key = JSON.stringify([projectId, identity.kind, identity.cluster, identity.name]);
    const id = '__resource-group__' + key;
    const section = sections.get(id) ?? { id, identity, name, cluster, members: [] };
    section.members.push(process);
    sections.set(id, section);
  }
  return [...sections.values()].sort((a, b) => Number(!a.name) - Number(!b.name) || (a.cluster ?? '').localeCompare(b.cluster ?? '') || (a.name ?? '').localeCompare(b.name ?? '')).map(section => ({
    ...section, members: [...section.members].sort((a, b) => a.name.localeCompare(b.name)),
  }));
}

export const MAX_LOGICAL_GROUP_SIZE = 20000512;
export function groupSizeKey(identity: LogicalGroupIdentity) {
  return JSON.stringify([identity.kind, identity.cluster, identity.name]);
}
export function groupedLogicalLayout(sections: ResourceSection[], sizes: LogicalGroupSize[] = []) {
  const sizeByKey = new Map(sizes.map(size => [groupSizeKey(size), size]));
  const frames: { section: ResourceSection; x: number; y: number; width: number; height: number; minWidth: number; minHeight: number }[] = [];
  const positions = new Map<string, { x: number; y: number }>();
  let y = 0, rowHeight = 0, rowWidth = 0;
  sections.forEach((section, index) => {
    const columns = Math.min(3, section.members.length);
    const minWidth = 4 + columns * 284;
    const minHeight = 46 + Math.ceil(section.members.length / columns) * 124;
    const size = sizeByKey.get(groupSizeKey(section.identity));
    const width = Math.max(minWidth, size?.width ?? 0);
    const height = Math.max(minHeight, size?.height ?? 0);
    const x = index % 2 === 0 ? 0 : rowWidth + 48;
    frames.push({ section, x, y, width, height, minWidth, minHeight });
    section.members.forEach((process, i) => positions.set(process.id, { x: x + 24 + i % columns * 284, y: y + 58 + Math.floor(i / columns) * 124 }));
    rowHeight = Math.max(rowHeight, height);
    if (index % 2 === 0) rowWidth = width;
    else { y += rowHeight + 48; rowHeight = 0; }
  });
  // Once edited, absolute grouped coordinates are independent of the free
  // diagram. Keep saved cards stationary across rename, reload and imports.
  const saved = sections.flatMap(section => section.members.flatMap(p => p.grouped_position ? [p.grouped_position] : []));
  if (saved.length) {
    let nextY = Math.max(...saved.map(p => p.y)) + 200;
    for (const frame of frames) {
      const members = frame.section.members;
      const existing = members.flatMap(p => p.grouped_position ? [p.grouped_position] : []);
      const x = existing.length ? Math.min(...existing.map(p => p.x)) : 24;
      const y = existing.length ? Math.max(...existing.map(p => p.y)) + 124 : nextY;
      let index = 0;
      for (const p of members) {
        positions.set(p.id, p.grouped_position ?? { x: x + index % 3 * 284, y: y + Math.floor(index / 3) * 124 });
        if (!p.grouped_position) index++;
      }
      const points = members.map(p => positions.get(p.id)!);
      frame.x = Math.min(...points.map(p => p.x)) - 24;
      frame.y = Math.min(...points.map(p => p.y)) - 58;
      frame.minWidth = Math.max(...points.map(p => p.x)) - frame.x + 264;
      frame.minHeight = Math.max(...points.map(p => p.y)) - frame.y + 112;
      const size = sizeByKey.get(groupSizeKey(frame.section.identity));
      frame.width = Math.max(frame.minWidth, size?.width ?? 0);
      frame.height = Math.max(frame.minHeight, size?.height ?? 0);
      nextY = Math.max(nextY, frame.y + frame.height + 106);
    }
  }
  return { frames, positions };
}
