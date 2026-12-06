import type { Config, Geometry, View } from './topology';

export const SERVER_PROCESS_LIMIT = 5;
export const SERVER_PROCESS_ROW_HEIGHT = 64;
export const SERVER_PROCESS_ROW_GAP = 8;
export const SERVER_PROCESS_ROW_STEP = SERVER_PROCESS_ROW_HEIGHT + SERVER_PROCESS_ROW_GAP;
export const SERVER_PROCESS_VIEWPORT_HEIGHT = SERVER_PROCESS_LIMIT * SERVER_PROCESS_ROW_STEP - SERVER_PROCESS_ROW_GAP;
export const SERVER_PROCESS_FRAME_HEIGHT = SERVER_PROCESS_VIEWPORT_HEIGHT + 96;

export type ServerProcessList = { serverId: string; processIds: string[] };
export type TopologyProjection = { nodes: Geometry[]; lists: Map<string, ServerProcessList>; logical: Map<string, Geometry>; displayed: Map<string, Geometry> };

// React Flow positions child wrappers beside, rather than inside, their parent
// DOM node. Overflow servers therefore render their process rows in the server
// component and use process-specific server handles for the existing flows.
export function projectTopologyOverflow(config: Config, view: View): TopologyProjection {
  const logical = new Map(view.nodes.map(node => [node.element_id, node]));
  const nodes = view.nodes.map(node => ({ ...node }));
  const displayed = new Map(nodes.map(node => [node.element_id, node]));
  const lists = new Map<string, ServerProcessList>();
  for (const server of config.servers) {
    const frame = displayed.get(server.id);
    if (!frame) continue;
    const ids = new Set(config.processes.filter(process => process.server_id === server.id).map(process => process.id));
    const rows = view.nodes.filter(node => ids.has(node.element_id)).sort((left, right) => left.y - right.y || left.x - right.x);
    if (rows.length <= SERVER_PROCESS_LIMIT) continue;
    lists.set(server.id, { serverId: server.id, processIds: rows.map(row => row.element_id) });
    // Remove complete grid steps so snapping continues to agree with logical
    // canvas coordinates. At most seven extra pixels belong to the footer.
    frame.height -= Math.floor((frame.height - SERVER_PROCESS_FRAME_HEIGHT) / 8) * 8;
  }
  for (const subsystem of config.subsystems) {
    const frame = displayed.get(subsystem.id);
    const originalFrame = logical.get(subsystem.id);
    if (!frame || !originalFrame) continue;
    const children = config.servers.filter(server => server.subsystem_id === subsystem.id).flatMap(server => {
      const original = logical.get(server.id); const projected = displayed.get(server.id);
      return original && projected ? [{ original, projected }] : [];
    });
    if (!children.some(child => lists.has(child.original.element_id))) continue;
    for (const child of children) {
      const removed = children.reduce((total, above) => {
        const horizontalOverlap = above.original.x < child.original.x + child.original.width && child.original.x < above.original.x + above.original.width;
        return above !== child && lists.has(above.original.element_id) && horizontalOverlap && above.original.y + Math.min(above.original.height, above.projected.height) <= child.original.y
          ? total + above.original.height - above.projected.height : total;
      }, 0);
      // A drag may overlap the original, very tall logical box while remaining
      // inside the compact diagram. Do not reintroduce that removed space on
      // the next render. Deep preexisting overlaps stay at their saved positions.
      if (child.original.y - removed >= 0) child.projected.y -= removed;
    }
    const originalBottom = Math.max(70, ...children.map(child => child.original.y + child.original.height));
    const projectedBottom = Math.max(70, ...children.map(child => child.projected.y + child.projected.height));
    frame.height = Math.max(projectedBottom + 15, originalFrame.height - originalBottom + projectedBottom);
  }
  return { nodes, lists, logical, displayed };
}

export function logicalGeometry(projection: TopologyProjection, id: string, update: Partial<Geometry>): Partial<Geometry> {
  const before = projection.logical.get(id); const rendered = projection.displayed.get(id);
  if (!before || !rendered) return update;
  const value = { ...update };
  for (const field of ['x', 'y', 'width', 'height'] as const) if (update[field] !== undefined) value[field] = before[field] + update[field]! - rendered[field];
  if (projection.lists.has(id)) delete value.height;
  return value;
}

export function processHandleId(processId: string, side: 'source' | 'target'): string { return `${side}:process:${processId}`; }

export function processDisplayEndpoint(config: Config, lists: Map<string, ServerProcessList>, processId: string, side: 'source' | 'target'): { nodeId: string; handleId?: string } {
  const process = config.processes.find(item => item.id === processId);
  return process && lists.get(process.server_id)?.processIds.includes(processId)
    ? { nodeId: process.server_id, handleId: processHandleId(processId, side) }
    : { nodeId: processId };
}

export function originalConnectionProcess(config: Config, lists: Map<string, ServerProcessList>, nodeId: string, handleId: string | null | undefined, side: 'source' | 'target'): string | undefined {
  const list = lists.get(nodeId);
  return list ? list.processIds.find(id => processHandleId(id, side) === handleId) : config.processes.some(process => process.id === nodeId) ? nodeId : undefined;
}

export function processScrollTarget(index: number, scrollTop: number, viewportHeight = SERVER_PROCESS_VIEWPORT_HEIGHT): number {
  const top = index * SERVER_PROCESS_ROW_STEP; const bottom = top + SERVER_PROCESS_ROW_HEIGHT;
  return top < scrollTop ? top : bottom > scrollTop + viewportHeight ? bottom - viewportHeight : scrollTop;
}

export function processHandlePosition(index: number, scrollTop: number, viewportHeight = SERVER_PROCESS_VIEWPORT_HEIGHT): { y: number; proxy: 'above' | 'below' | null } {
  const center = index * SERVER_PROCESS_ROW_STEP + SERVER_PROCESS_ROW_HEIGHT / 2 - scrollTop;
  return { y: Math.max(4, Math.min(viewportHeight - 4, center)), proxy: center < 0 ? 'above' : center > viewportHeight ? 'below' : null };
}

export function visibleProcessRange(scrollTop: number, viewportHeight: number, count: number): { from: number; to: number } {
  const first = Math.floor(scrollTop / SERVER_PROCESS_ROW_STEP) + (scrollTop % SERVER_PROCESS_ROW_STEP >= SERVER_PROCESS_ROW_HEIGHT ? 1 : 0);
  const end = Math.ceil((scrollTop + viewportHeight) / SERVER_PROCESS_ROW_STEP);
  return { from: Math.min(count, first + 1), to: Math.min(count, end) };
}
