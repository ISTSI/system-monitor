import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { ReactFlow, Controls, MiniMap, Handle, Position, MarkerType, applyNodeChanges, type Node, type NodeProps, type NodeChange, type Connection, type ReactFlowInstance } from '@xyflow/react';
import { useI18n } from '../i18n';
import type { Config, LogicalProcess, LogicalFlow } from '../topology';
import { ErrorNotice, Icon, Modal } from './Common';
import SafeMarkdown from './SafeMarkdown';
import { message } from '../api/client';
import { casefold } from '../logHighlight';
import './logical-topology.css';

type LogicalNode = Node<{ name: string; count: number; cluster: string | null; editable: boolean; highlighted: boolean }>;
function LogicalCard({ data, selected }: NodeProps<LogicalNode>) {
  const { t } = useI18n();
  return <div title={data.name} className={`logical-card ${selected ? 'selected' : ''} ${data.highlighted ? 'dependency-highlight' : ''}`}>
    <Handle type="target" position={Position.Left} isConnectable={data.editable} />
    <Icon kind="process" /><div><strong>{data.name}</strong><small>{data.count === 1 ? t("1 configured instance") : t("{count} configured instances", { count: data.count })}</small>{data.cluster && <small>{data.cluster}</small>}</div>
    <Handle type="source" position={Position.Right} isConnectable={data.editable} />
  </div>;
}
const nodeTypes = { logical: LogicalCard };
type Props = {
  config: Config; materialized?: boolean; editable: boolean; saving: boolean; canMonitor: boolean; detailsOpen: boolean;
  commit: (next: Config, flags?: { confirmed_deletions?: boolean }) => Promise<void>;
  onHistory: (ids: string[]) => void; onMonitor: (ids: string[]) => void;
  onPhysical: (id: string) => void; flowRequest: { version: number; source?: string; target?: string };
  onFlowRequestHandled: () => void; focusRequest: { id: string; version: number; flow: boolean }; onFocusHandled: () => void;
};
export default function LogicalTopology({ config, materialized, editable, saving, canMonitor, detailsOpen, commit, onHistory, onMonitor, onPhysical, flowRequest, onFlowRequestHandled, focusRequest, onFocusHandled }: Props) {
  const { t } = useI18n();
  const groups = useMemo(() => config.logical_processes ?? [], [config.logical_processes]);
  const flows = useMemo(() => config.logical_flows ?? [], [config.logical_flows]);
  const [selected, setSelected] = useState<string[]>([]);
  const [excluded, setExcluded] = useState<string[]>([]);
  const [flowId, setFlowId] = useState('');
  const [direction, setDirection] = useState<'upstream' | 'downstream' | ''>('');
  const [groupDraft, setGroupDraft] = useState<Partial<LogicalProcess> | null>(null);
  const [flowDraft, setFlowDraft] = useState<Partial<LogicalFlow> | null>(null);
  const [remove, setRemove] = useState<{ kind: 'group' | 'flow'; id: string; name: string } | null>(null);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const diagram = useRef<ReactFlowInstance<LogicalNode> | null>(null);
  const [theme, setTheme] = useState<'light' | 'dark'>(() => document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
  useEffect(() => {
    const observer = new MutationObserver(() => setTheme(document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);
  const selectedGroups = groups.filter(g => selected.includes(g.id));
  const selectedGroup = selectedGroups.length === 1 ? selectedGroups[0] : undefined;
  const selectedFlow = flows.find(f => f.id === flowId);
  const ids = new Set(selectedGroups.flatMap(g => g.instance_ids));
  const instances = config.processes.filter(p => ids.has(p.id));
  const chosen = instances.filter(p => !excluded.includes(p.id)).map(p => p.id);
  const groupById = new Map(groups.map(g => [g.id, g]));
  const serverById = new Map(config.servers.map(s => [s.id, s]));
  const highlighted = useMemo(() => {
    if (!direction) return new Set<string>();
    const found = new Set(selected);
    let changed = true;
    while (changed) {
      changed = false;
      for (const f of flows) {
        const from = direction === 'upstream' ? f.target_id : f.source_id;
        const to = direction === 'upstream' ? f.source_id : f.target_id;
        if (found.has(from) && !found.has(to)) { found.add(to); changed = true; }
      }
    }
    return found;
  }, [direction, flows, selected]);
  const graphNodes = useMemo<LogicalNode[]>(() => groups.map(g => ({
    id: g.id, type: 'logical', position: { x: g.x, y: g.y }, selected: selected.includes(g.id),
    data: { name: g.name, count: g.instance_ids.length, cluster: g.pcs_cluster, editable: editable && !saving, highlighted: highlighted.has(g.id) },
    draggable: editable && !saving,
  })), [groups, selected, editable, saving, highlighted]);
  const [nodes, setNodes] = useState(graphNodes);
  useEffect(() => { setNodes(graphNodes); }, [graphNodes]);
  useEffect(() => {
    if (flowRequest.version && editable) {
      setFlowDraft({ source_id: flowRequest.source, target_id: flowRequest.target });
      onFlowRequestHandled();
    }
  }, [flowRequest, editable, onFlowRequestHandled]);
  useEffect(() => {
    if (focusRequest.id && focusRequest.version) {
      const flow = focusRequest.flow ? flows.find(f => f.id === focusRequest.id) : undefined;
      setSelected(focusRequest.flow ? [] : [focusRequest.id]); setFlowId(flow?.id ?? ''); setExcluded([]);
      const targetIds = flow ? [flow.source_id, flow.target_id] : [focusRequest.id];
      requestAnimationFrame(() => { void diagram.current?.fitView({ nodes: targetIds.map(id => ({ id })), padding: .4, maxZoom: 1.25 }); });
      onFocusHandled();
    }
  }, [focusRequest, onFocusHandled, flows]);
  const connections = new Map<string, LogicalFlow[]>();
  for (const flow of flows) {
    const key = JSON.stringify([flow.source_id, flow.target_id]);
    const group = connections.get(key) ?? []; group.push(flow); connections.set(key, group);
  }
  const edges = [...connections.values()].map(pair => {
    const f = pair[0], active = pair.some(item => item.id === flowId);
    return { id: f.id, source: f.source_id, target: f.target_id, label: pair.length === 1 ? f.name : t("{count} transfers", { count: pair.length }), markerEnd: { type: MarkerType.ArrowClosed, color: 'var(--si-flow)' }, selected: active, style: { stroke: 'var(--si-flow)', strokeWidth: active ? 3 : 1.8 }, labelStyle: { fill: 'var(--si-text)', fontSize: 12 }, labelBgStyle: { fill: 'var(--si-surface)' } };
  });
  function select(id: string, additive: boolean) {
    setFlowId(''); setSelected(current => additive ? current.includes(id) ? current.filter(value => value !== id) : [...current, id] : [id]); setExcluded([]);
  }
  async function persist(next: Config, deletion = false) {
    setError('');
    try { await commit(next, { confirmed_deletions: deletion }); return true; }
    catch (cause) { setError(message(cause)); return false; }
  }
  function nextConfig() { const next = structuredClone(config); next.logical_processes ??= []; next.logical_flows ??= []; return next; }
  async function saveGroup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!groupDraft || !editable) return;
    const form = new FormData(event.currentTarget);
    const instance_ids = form.getAll('instance').map(String);
    const next = nextConfig();
    const item: LogicalProcess = {
      id: groupDraft.id ?? `logical-${crypto.randomUUID()}`,
      name: String(form.get('name')).trim(), description: String(form.get('description')),
      instance_ids, pcs_cluster: groupDraft.pcs_cluster ?? null, pcs_resource: groupDraft.pcs_resource ?? null,
      x: groupDraft.x ?? (groups.length % 5) * 280, y: groupDraft.y ?? Math.floor(groups.length / 5) * 130,
    };
    next.logical_processes = [...next.logical_processes!.filter(g => g.id !== item.id).map(g => ({ ...g, instance_ids: g.instance_ids.filter(pid => !instance_ids.includes(pid)) })), item];
    // Explicitly detached instances become standalone, even if they have PCS metadata.
    const detached = (groupDraft.instance_ids ?? []).filter(id => !instance_ids.includes(id));
    for (const id of detached) {
      const p = config.processes.find(p => p.id === id)!;
      let name = p.name, n = 2;
      while (next.logical_processes.some(g => casefold(g.name) === casefold(name))) name = p.name.slice(0, 240) + ' (' + n++ + ')';
      const index = next.logical_processes.length;
      next.logical_processes.push({ id: `logical-${crypto.randomUUID()}`, name, description: p.description, instance_ids: [id], pcs_cluster: null, pcs_resource: null, x: index % 5 * 280, y: Math.floor(index / 5) * 130 });
    }
    if (await persist(next)) { setGroupDraft(null); select(item.id, false); }
  }
  async function saveFlow(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!flowDraft || !editable) return;
    const form = new FormData(event.currentTarget);
    const item: LogicalFlow = { id: flowDraft.id ?? `logical-flow-${crypto.randomUUID()}`, name: String(form.get('name')).trim(), description: String(form.get('description')), protocol: String(form.get('protocol')), source_id: String(form.get('source')), target_id: String(form.get('target')) };
    const next = nextConfig(); next.logical_flows = [...next.logical_flows!.filter(f => f.id !== item.id), item];
    if (await persist(next)) { setFlowDraft(null); setSelected([]); setFlowId(item.id); }
  }
  async function deleteItem() {
    if (!remove || !editable) return;
    const next = nextConfig();
    if (remove.kind === 'group') {
      next.logical_processes = next.logical_processes!.filter(g => g.id !== remove.id);
      next.logical_flows = next.logical_flows!.filter(f => f.source_id !== remove.id && f.target_id !== remove.id);
    } else next.logical_flows = next.logical_flows!.filter(f => f.id !== remove.id);
    if (await persist(next, true)) { setRemove(null); setSelected([]); setFlowId(''); }
  }
  function onConnect(connection: Connection) {
    if (editable && connection.source && connection.target) setFlowDraft({ source_id: connection.source, target_id: connection.target });
  }
  return <div className="logical-topology">
    <div className="logical-toolbar">
      <label>{t("Search logical processes")} <input value={search} onChange={e => setSearch(e.target.value)} /></label>
      {editable && <><button disabled={saving} onClick={() => setGroupDraft({})}>{t("Add logical process")}</button><button disabled={saving || !groups.length} onClick={() => setFlowDraft({ source_id: selectedGroup?.id })}>{t("Add flow")}</button></>}
      <button disabled={!selectedGroups.length} onClick={() => { void diagram.current?.fitView({ nodes: selectedGroups.map(g => ({ id: g.id })), padding: .3, maxZoom: 1.25 }); }}>{t("Fit selection")}</button><span className="muted">{t("Possible transfers, not observed causality")}</span>
    </div>
    {search.trim() && <div className="logical-results">{groups.filter(g => [g.name, g.description, g.pcs_resource, g.pcs_cluster].some(v => v && casefold(v).includes(casefold(search)))).map(g => <button key={g.id} onClick={() => { select(g.id, false); void diagram.current?.fitView({ nodes: [{ id: g.id }], padding: .4, maxZoom: 1.25 }); }}>{g.name}</button>)}{flows.filter(f => [f.name, f.description, f.protocol].some(v => casefold(v).includes(casefold(search)))).map(f => <button key={f.id} onClick={() => { setSelected([]); setFlowId(f.id); }}>{f.name}</button>)}</div>}
    {materialized === false && groups.length > 0 && <div className="notice logical-conversion"><span>{t("Preview of converted legacy topology. Review the groups and transfers; original instance relationships are retained.")}</span>{editable && <button disabled={saving} onClick={() => { void persist(nextConfig()); }}>{t("Save logical topology")}</button>}</div>}
    {error && <ErrorNotice>{error}</ErrorNotice>}
    {groups.length ? <div className="logical-canvas" aria-label={t("Logical topology")}>
      <ReactFlow<LogicalNode> onInit={instance => { diagram.current = instance; }} colorMode={theme} nodes={nodes} edges={edges} nodeTypes={nodeTypes} nodesConnectable={editable && !saving}
        onNodesChange={(changes: NodeChange<LogicalNode>[]) => setNodes(current => applyNodeChanges(changes, current))}
        onNodeClick={(event, node) => select(node.id, event.ctrlKey || event.metaKey || event.shiftKey)}
        onEdgeClick={(_event, edge) => { setSelected([]); setFlowId(edge.id); }}
        onConnect={onConnect} onNodeDragStop={(_event, node, dragged) => {
          if (!editable || saving) return;
          const next = nextConfig();
          const positions = new Map([node, ...dragged].map(n => [n.id, n.position]));
          next.logical_processes = next.logical_processes!.map(g => positions.has(g.id) ? { ...g, x: Math.max(-10000000, Math.min(10000000, positions.get(g.id)!.x)), y: Math.max(-10000000, Math.min(10000000, positions.get(g.id)!.y)) } : g);
          void persist(next).then(ok => { if (!ok) setNodes(graphNodes); });
        }}
        onPaneClick={() => { setSelected([]); setFlowId(''); }}
        fitView minZoom={.1} maxZoom={2} deleteKeyCode={null} nodesDraggable={editable && !saving}>
        <Controls /><MiniMap pannable zoomable />
      </ReactFlow>
    </div> : <p className="muted">{t("Configure physical instances or add a logical process to begin.")}</p>}
    {detailsOpen && (selectedGroups.length > 0 || selectedFlow) && <section className="process-details logical-details">
      {selectedGroup && <><div className="details-title"><Icon kind="process" /><h3>{selectedGroup.name}</h3>{editable && <><button disabled={saving} onClick={() => setGroupDraft(selectedGroup)}>{t("Edit logical process")}</button>{!selectedGroup.instance_ids.length && <button disabled={saving} onClick={() => setRemove({ kind: 'group', id: selectedGroup.id, name: selectedGroup.name })}>{t("Delete empty logical process")}</button>}</>}</div>{selectedGroup.description && <SafeMarkdown text={selectedGroup.description} />}</>}
      {selectedGroups.length > 0 && <><p className="muted">{t("{count} of {total} instances selected", { count: chosen.length, total: instances.length })} · {t("Configured placement only")}</p>

        <div className="history-entry"><button className="primary" disabled={!chosen.length} onClick={() => onHistory(chosen)}>{t("Inspect selected history")}</button><button className="primary" disabled={!chosen.length || !canMonitor} onClick={() => onMonitor(chosen)}>{t("Monitor selected")}</button>
</div>

        <div className="logical-instance-list">{instances.map(p => <div key={p.id}><label><input type="checkbox" checked={!excluded.includes(p.id)} onChange={e => setExcluded(current => e.target.checked ? current.filter(id => id !== p.id) : [...current, p.id])} /> <strong>{p.name}</strong> · {serverById.get(p.server_id)?.name} {p.log_source && <code>{p.log_source.active_path}</code>}</label><button onClick={() => onPhysical(p.id)}>{t("Show physical placement")}</button></div>)}</div>
        <div className="dependency-toolbar">          <button aria-pressed={direction === 'upstream'} onClick={() => setDirection(direction === 'upstream' ? '' : 'upstream')}>{t("Highlight upstream")}</button><button aria-pressed={direction === 'downstream'} onClick={() => setDirection(direction === 'downstream' ? '' : 'downstream')}>{t("Highlight downstream")}</button><button disabled={!highlighted.size} onClick={() => { setSelected([...highlighted]); setExcluded([]); }}>{t("Add highlighted neighbours")}</button></div>
        <div className="related-flows"><strong>{t("Related flows")}</strong>{flows.filter(f => selected.includes(f.source_id) || selected.includes(f.target_id)).map(f => <button key={f.id} onClick={() => { setFlowId(f.id); setSelected([]); }}>{f.name} →</button>)}</div></>}
      {selectedFlow && <><div className="details-title"><h3>{selectedFlow.name}</h3>{editable && <><button disabled={saving} onClick={() => setFlowDraft(selectedFlow)}>{t("Edit selected")}</button><button disabled={saving} onClick={() => setRemove({ kind: 'flow', id: selectedFlow.id, name: selectedFlow.name })}>{t("Delete selected")}</button></>}</div><p>{groupById.get(selectedFlow.source_id)?.name} → {groupById.get(selectedFlow.target_id)?.name} · {selectedFlow.protocol || t("Unspecified")}</p><SafeMarkdown text={selectedFlow.description} />{(connections.get(JSON.stringify([selectedFlow.source_id, selectedFlow.target_id])) ?? []).filter(f => f.id !== selectedFlow.id).map(f => <button key={f.id} onClick={() => setFlowId(f.id)}>{f.name}</button>)}</>}
    </section>}
    {groupDraft && <Modal title={t(groupDraft.id ? "Edit logical process" : "Add logical process")} onClose={() => setGroupDraft(null)}><form onSubmit={saveGroup}><label>{t("Name")}<input name="name" required maxLength={256} defaultValue={groupDraft.name} /></label><label>{t("Description")}<textarea name="description" defaultValue={groupDraft.description} /></label><p className="muted">{t("Selected instances move from their previous logical groups. Existing groups and flows remain, even when empty.")}</p><div className="logical-instance-list">{config.processes.map(p => <label key={p.id}><input type="checkbox" name="instance" value={p.id} defaultChecked={groupDraft.instance_ids?.includes(p.id)} />{p.name} · {serverById.get(p.server_id)?.name}</label>)}</div>{error && <ErrorNotice>{error}</ErrorNotice>}<div className="form-actions"><button type="button" onClick={() => setGroupDraft(null)}>{t("Cancel")}</button><button className="primary" disabled={saving}>{t("Save")}</button></div></form></Modal>}
    {flowDraft && <Modal title={t(flowDraft.id ? "Edit flow" : "Add flow")} onClose={() => setFlowDraft(null)}><form onSubmit={saveFlow}><label>{t("Name")}<input name="name" required maxLength={256} defaultValue={flowDraft.name} /></label><label>{t("Source")}<select name="source" aria-label={t("Source")} required defaultValue={flowDraft.source_id ?? ''}><option value="" disabled>{t("Select a process")}</option>{groups.map(g => <option value={g.id} key={g.id}>{g.name}</option>)}</select></label><label>{t("Target")}<select name="target" aria-label={t("Target")} required defaultValue={flowDraft.target_id ?? ''}><option value="" disabled>{t("Select a process")}</option>{groups.map(g => <option value={g.id} key={g.id}>{g.name}</option>)}</select></label><label>{t("Protocol")}<input name="protocol" defaultValue={flowDraft.protocol} /></label><label>{t("Description")}<textarea name="description" defaultValue={flowDraft.description} /></label>{error && <ErrorNotice>{error}</ErrorNotice>}<div className="form-actions"><button type="button" onClick={() => setFlowDraft(null)}>{t("Cancel")}</button><button className="primary" disabled={saving}>{t("Save")}</button></div></form></Modal>}
    {remove && <Modal title={t("Confirm deletion")} onClose={() => setRemove(null)}><p>{remove.name}</p>{remove.kind === 'group' && <><p>{t("Related flows will also be deleted:")}</p><ul>{flows.filter(f => f.source_id === remove.id || f.target_id === remove.id).map(f => <li key={f.id}>{f.name}</li>)}</ul></>}{error && <ErrorNotice>{error}</ErrorNotice>}<div className="form-actions"><button onClick={() => setRemove(null)}>{t("Cancel")}</button><button className="danger" disabled={saving} onClick={() => void deleteItem()}>{t("Delete")}</button></div></Modal>}
  </div>;
}
