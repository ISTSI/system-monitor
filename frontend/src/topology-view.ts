import { ancestors, parentId, type Config, type Geometry, type View } from './topology.ts';

/** Show entities which have never been placed, without changing a saved view. */
export function viewWithUnplacedItems(config: Config, view: View): View {
  const placed = new Set(config.views.flatMap(item => item.nodes.map(node => node.element_id)));
  const elements = [...config.subsystems, ...config.servers, ...config.processes];
  const needed = new Set(elements.filter(item => !placed.has(item.id)).flatMap(item => [...ancestors(config, item.id), item.id]));
  const present = new Set(view.nodes.map(node => node.element_id));
  if (![...needed].some(id => !present.has(id))) return view;
  const nodes = view.nodes.map(node => ({ ...node }));
  const added: string[] = [];
  const children = (id: string) => nodes.filter(node => parentId(config, node.element_id) === id);
  function append(node: Geometry) { nodes.push(node); present.add(node.element_id); added.push(node.element_id); }
  for (const subsystem of config.subsystems) if (needed.has(subsystem.id) && !present.has(subsystem.id)) {
    const right = Math.max(0, ...nodes.filter(node => !parentId(config, node.element_id)).map(node => node.x + node.width + 30));
    append({ element_id: subsystem.id, x: right, y: 0, width: 540, height: 320, collapsed: false });
  }
  for (const server of config.servers) if (needed.has(server.id) && !present.has(server.id)) {
    const y = Math.max(65, ...children(server.subsystem_id).map(node => node.y + node.height + 20));
    append({ element_id: server.id, x: 20, y, width: 490, height: 240, collapsed: false });
  }
  for (const process of config.processes) if (needed.has(process.id) && !present.has(process.id)) {
    const parent = nodes.find(node => node.element_id === process.server_id)!;
    const y = Math.max(55, ...children(process.server_id).map(node => node.y + node.height + 16));
    append({ element_id: process.id, x: 20, y, width: Math.max(220, parent.width - 40), height: 72, collapsed: false });
  }
  // Logical geometry stays valid for export/editing; the graph separately
  // projects large servers into a bounded, scrollable process viewport.
  for (const id of added) for (const ancestor of ancestors(config, id).reverse()) {
    const group = nodes.find(node => node.element_id === ancestor)!;
    const contained = children(ancestor);
    group.width = Math.max(group.width, ...contained.map(node => node.x + node.width + 20));
    group.height = Math.max(group.height, ...contained.map(node => node.y + node.height + 20));
    group.collapsed = false;
  }
  return { ...view, nodes };
}

/** Persist the displayed additions only as part of an explicit layout edit. */
export function materializeView(config: Config, view: View): Config {
  const next = structuredClone(config);
  const index = next.views.findIndex(item => item.id === view.id);
  if (index >= 0) next.views[index] = structuredClone(view);
  return next;
}
