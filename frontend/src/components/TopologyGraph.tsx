import { useI18n } from '../i18n';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { ReactFlow, Controls, MiniMap, Handle, MarkerType, NodeResizer, Position, applyNodeChanges, useNodesInitialized, useReactFlow, useUpdateNodeInternals, type Connection as GraphConnection, type Node, type NodeChange, type NodeProps, type ReactFlowInstance } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { kindOf, parentId, type Config, type EntityKind, type Geometry, type Selection, type View } from '../topology';
import { Icon } from './Common';
import { snapTopologyPositions, TOPOLOGY_SNAP_GRID } from '../topology-grid';
import { logicalGeometry, originalConnectionProcess, processDisplayEndpoint, processHandleId, processHandlePosition, processScrollTarget, projectTopologyOverflow, visibleProcessRange, SERVER_PROCESS_ROW_STEP, SERVER_PROCESS_VIEWPORT_HEIGHT } from '../topology-overflow';
import './topology-overflow.css';

type ProcessRows = { key: string; serverId: string; serverName: string; rows: { id: string; name: string; description: string; selected: boolean; highlighted: boolean }[]; revealId?: string; reveal: number; onSelect: (id: string, additive?: boolean) => void };
type NodeData = { name: string; kind: EntityKind; description: string; editable: boolean; collapsed: boolean; minWidth: number; minHeight: number; processList?: ProcessRows; addChildDisabled: boolean; addChildNeedsParser: boolean; onAddChild?: () => void; onSelect: (additive?: boolean) => void; onCollapse: () => void; onResize: (geometry: { x: number; y: number; width: number; height: number }) => void };
type DiagramNode = Node<NodeData>;

function ServerProcesses({ data, editable }: { data: ProcessRows; editable: boolean }) {
  const { t } = useI18n();
  const scroll = useRef<HTMLDivElement>(null);
  const updateNodeInternals = useUpdateNodeInternals();
  const [position, setPosition] = useState({ top: 0, left: 12, right: 12, viewportTop: 58, height: SERVER_PROCESS_VIEWPORT_HEIGHT });
  const measure = useCallback(() => {
    const element = scroll.current;
    if (!element) return;
    const frame = element.closest<HTMLElement>('.diagram-node');
    const next = { top: element.scrollTop, left: element.offsetLeft, right: (frame?.clientWidth ?? element.offsetWidth + 24) - element.offsetLeft - element.clientWidth, viewportTop: element.offsetTop, height: element.clientHeight };
    setPosition(current => Object.entries(next).every(([key, value]) => current[key as keyof typeof current] === value) ? current : next);
  }, []);
  useLayoutEffect(() => {
    const element = scroll.current;
    if (!element) return;
    measure(); const observer = new ResizeObserver(measure); observer.observe(element);
    return () => observer.disconnect();
  }, [measure]);
  useLayoutEffect(() => { updateNodeInternals(data.serverId); }, [data.serverId, position, updateNodeInternals]);
  const revealRow = useCallback((index: number) => {
    const element = scroll.current;
    if (element) { element.scrollTop = processScrollTarget(index, element.scrollTop, element.clientHeight); measure(); }
  }, [measure]);
  const revealIndex = data.rows.findIndex(row => row.id === data.revealId);
  useLayoutEffect(() => { if (revealIndex >= 0) revealRow(revealIndex); }, [revealIndex, data.reveal, revealRow]);
  const visible = visibleProcessRange(position.top, position.height, data.rows.length);
  return <><div ref={scroll} data-testid="server-process-list" data-server-id={data.serverId} className="server-process-scroll nodrag nopan nowheel" role="region" aria-label={t('Processes on {name}', { name: data.serverName })} tabIndex={0} title={t('Scroll this server’s processes. Flows to offscreen processes remain at the list boundary.')} onScroll={measure} onWheel={event => event.stopPropagation()} onPointerDown={event => event.stopPropagation()} onKeyDown={event => {
    event.stopPropagation();
    if (event.target !== event.currentTarget) return;
    const element = event.currentTarget;
    const increments: Record<string, number> = { ArrowUp: -SERVER_PROCESS_ROW_STEP, ArrowDown: SERVER_PROCESS_ROW_STEP, PageUp: -element.clientHeight, PageDown: element.clientHeight, Home: -element.scrollHeight, End: element.scrollHeight };
    if (event.key in increments) { event.preventDefault(); element.scrollTop += increments[event.key]; }
  }}><div className="server-process-rows">{data.rows.map((row, index) => <button key={row.id} data-process-id={row.id} title={t('Select process {name}', { name: row.name })} className={`process-card ${row.selected ? 'selected' : ''} ${row.highlighted ? 'dependency-highlight' : ''}`} aria-label={t('Select process {name}', { name: row.name })} aria-pressed={row.selected} onFocus={() => revealRow(index)} onClick={event => { event.stopPropagation(); data.onSelect(row.id, event.ctrlKey || event.metaKey || event.shiftKey); }}><Icon kind="process" /><span><strong>{row.name}</strong><small>{row.description || t('Configured process')}</small></span><span className="access-state">{t('Not checked')}</span></button>)}</div></div><div className="server-process-count" aria-live="polite">{t('Showing {from}–{to} of {count} processes', { from: visible.from, to: visible.to, count: data.rows.length })}</div>{data.rows.map((row, index) => {
    const anchor = processHandlePosition(index, position.top, position.height);
    return <span key={row.id}>{(['target', 'source'] as const).map(side => <Handle key={side} id={processHandleId(row.id, side)} data-process-id={row.id} data-proxy={anchor.proxy ?? ''} type={side} position={side === 'target' ? Position.Left : Position.Right} style={{ top: position.viewportTop + anchor.y, ...(side === 'target' ? { left: position.left } : { right: position.right }) }} isConnectable={editable && anchor.proxy === null} isConnectableStart={editable && anchor.proxy === null} isConnectableEnd={editable && anchor.proxy === null} className={anchor.proxy ? 'server-process-proxy' : ''} title={anchor.proxy ? t('Flow endpoint for offscreen process {name}; scroll to reveal it.', { name: row.name }) : t('Flow endpoint for process {name}', { name: row.name })} />)}</span>;
  })}</>;
}

function TopologyNode({ data, selected }: NodeProps<DiagramNode>) {
  const { t } = useI18n();
  const process = data.kind === 'process';
  const addLabel = data.kind === 'server' ? t('Add process to {name}', { name: data.name }) : t('Add server to {name}', { name: data.name });
  return <div className={`diagram-node ${data.kind}-card ${data.processList ? 'server-process-frame' : ''} ${selected ? 'selected' : ''} ${data.collapsed ? 'collapsed' : ''}`}>
    <NodeResizer isVisible={selected && data.editable && !data.collapsed} minWidth={data.minWidth} minHeight={data.minHeight} maxHeight={data.processList ? data.minHeight : undefined} onResizeEnd={(_event, parameters) => data.onResize(parameters)} />
    {process ? <>
      <Handle type="target" position={Position.Left} isConnectable={data.editable} />
      <button title={t("Select this process and read its documentation.")} className={`process-card ${selected ? 'selected' : ''}`} aria-label={t("Select process {name}", { name: data.name })} aria-pressed={selected} onClick={event => { event.stopPropagation(); data.onSelect(event.ctrlKey || event.metaKey || event.shiftKey); }}><Icon kind="process" /><span><strong>{data.name}</strong><small>{data.description || t("Configured process")}</small></span><span className="access-state">{t("Not checked")}</span></button>
      <Handle type="source" position={Position.Right} isConnectable={data.editable} />
    </> : <><header className="node-header"><button title={t("Select this element and read its documentation.")} className="node-label nodrag" onClick={event => { event.stopPropagation(); data.onSelect(event.ctrlKey || event.metaKey || event.shiftKey); }} aria-label={data.kind === 'server' ? t('Select server {name}', { name: data.name }) : t('Select subsystem {name}', { name: data.name })}><Icon kind={data.kind === 'server' ? 'server' : 'system'} /><strong>{data.name}</strong></button><span className="node-frame-actions nodrag nopan" onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()} onKeyDown={event => event.stopPropagation()}>
      {data.onAddChild && <button type="button" className="node-add-button" aria-label={addLabel} title={data.addChildNeedsParser ? t('Add a parser profile before adding a process.') : addLabel} disabled={data.addChildDisabled} onClick={event => { event.stopPropagation(); data.onAddChild?.(); }}>+</button>}
      <button type="button" title={data.collapsed ? t("Show the elements inside this group.") : t("Hide the elements inside this group.")} className="collapse-button" aria-label={data.collapsed ? t('Expand {name}', { name: data.name }) : t('Collapse {name}', { name: data.name })} aria-expanded={!data.collapsed} onClick={event => { event.stopPropagation(); data.onCollapse(); }}><Icon kind={data.collapsed ? 'expand' : 'collapse'} /></button>
    </span></header>{data.processList && !data.collapsed && <ServerProcesses key={data.processList.key} data={data.processList} editable={data.editable} />}</>}
  </div>;
}

const nodeTypes = { topology: TopologyNode };

function FitMeasuredDiagram({ fitKey, measuredKey, onReady }: { fitKey: string; measuredKey: string; onReady: (key: string) => void }) {
  const initialized = useNodesInitialized(); const { fitView } = useReactFlow();
  useEffect(() => {
    if (!initialized || measuredKey === fitKey) return;
    let active = true;
    const frame = requestAnimationFrame(() => { void fitView({ padding: .12, duration: 150 }).then(() => { if (active) onReady(fitKey); }); });
    return () => { active = false; cancelAnimationFrame(frame); };
  }, [initialized, fitKey, measuredKey, fitView, onReady]);
  return null;
}

export default function TopologyGraph({ config, view, editable, selection, selectedIds, highlighted, reveal, saving, onSelect, onMultiSelect, onGeometry, onCollapse, onConnect, onAddChild, onDelete, showFlows = true }: {
  showFlows?: boolean; config: Config; view: View; editable: boolean; selection: Selection | null; selectedIds: string[]; highlighted: Set<string>; reveal: number; saving: boolean;
  onSelect: (selection: Selection, additive?: boolean) => void; onMultiSelect: (ids: string[]) => void;
  onGeometry: (id: string, geometry: Partial<Geometry>, moved?: { id: string; position: { x: number; y: number } }[]) => void; onCollapse: (id: string) => void; onConnect: (source: string, target: string) => void;
  onAddChild: (parent: { kind: 'subsystem' | 'server'; id: string }) => void;
  onDelete?: (selection: Selection) => void;
}) {
  const { t } = useI18n();
  const instance = useRef<ReactFlowInstance<DiagramNode> | null>(null);
  const [nodes, setNodes] = useState<DiagramNode[]>([]);
  const fitKey = `${config.project.id}:${view.id}:${view.nodes.length}`;
  const [measuredKey, setMeasuredKey] = useState('');
  const projection = useMemo(() => projectTopologyOverflow(config, view), [config, view]);
  const virtualProcesses = useMemo(() => new Set([...projection.lists.values()].flatMap(list => list.processIds)), [projection]);
  const displayIds = useCallback((ids: string[]) => [...new Set(ids.map(id => processDisplayEndpoint(config, projection.lists, id, 'source').nodeId))], [config, projection]);
  const focusTargets = useRef({ config, displayIds, selection }); focusTargets.current = { config, displayIds, selection };
  const [theme, setTheme] = useState<'light' | 'dark'>(() => document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
  useEffect(() => {
    const observer = new MutationObserver(() => setTheme(document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);

  const collapsed = useMemo(() => new Set(view.nodes.filter(item => item.collapsed).map(item => item.element_id)), [view]);
  const hidden = useMemo(() => {
    const result = new Set<string>();
    for (const geometry of view.nodes) {
      let parent = parentId(config, geometry.element_id);
      while (parent) { if (collapsed.has(parent)) result.add(geometry.element_id); parent = parentId(config, parent); }
    }
    return result;
  }, [config, view, collapsed]);

  useEffect(() => {
    const elements = [...config.subsystems, ...config.servers, ...config.processes];
    const ordered = [...projection.nodes].sort((left, right) => {
      const depth = (id: string) => config.processes.some(item => item.id === id) ? 2 : config.servers.some(item => item.id === id) ? 1 : 0;
      return depth(left.element_id) - depth(right.element_id);
    });
    setNodes(ordered.flatMap(geometry => {
      const item = elements.find(element => element.id === geometry.element_id);
      if (!item || virtualProcesses.has(item.id)) return [];
      const kind = kindOf(config, item.id);
      const isGroup = kind !== 'process';
      const children = projection.nodes.filter(node => parentId(config, node.element_id) === item.id);
      const list = projection.lists.get(item.id);
      const selectedFlow = selection?.kind === 'flow' ? config.flows.find(flow => flow.id === selection.id) : undefined;
      const revealId = selection?.kind === 'process' ? selection.id : selectedFlow ? [selectedFlow.source_process_id, selectedFlow.target_process_id].find(id => list?.processIds.includes(id)) : undefined;
      return [{ id: item.id, type: 'topology', parentId: parentId(config, item.id), extent: parentId(config, item.id) ? 'parent' as const : undefined,
        position: { x: geometry.x, y: geometry.y }, width: geometry.width, height: isGroup && geometry.collapsed ? 58 : geometry.height,
        style: { width: geometry.width, height: isGroup && geometry.collapsed ? 58 : geometry.height }, hidden: hidden.has(item.id),
        className: highlighted.has(item.id) ? 'dependency-highlight' : '', selected: selectedIds.includes(item.id),
        draggable: editable && !saving, connectable: (kind === 'process' || !!list) && editable && !saving, dragHandle: isGroup ? '.node-header' : undefined,
        data: { name: item.name, kind, description: item.description, editable: editable && !saving, collapsed: geometry.collapsed,
          minWidth: Math.max(isGroup ? 280 : 220, ...children.map(node => node.x + node.width + 15)), minHeight: list ? geometry.height : Math.max(isGroup ? 100 : 65, ...children.map(node => node.y + node.height + 15)),
          processList: list ? { key: `${config.project.id}:${view.id}:${item.id}`, serverId: item.id, serverName: item.name, rows: list.processIds.map(id => {
            const process = elements.find(element => element.id === id)!;
            return { id, name: process.name, description: process.description, selected: selectedIds.includes(id), highlighted: highlighted.has(id) };
          }), revealId, reveal, onSelect: (id: string, additive?: boolean) => onSelect({ kind: 'process', id }, additive) } : undefined,
          addChildDisabled: saving || kind === 'server' && !config.parsers?.length,
          addChildNeedsParser: kind === 'server' && !config.parsers?.length,
          onAddChild: editable && (kind === 'subsystem' || kind === 'server') ? () => onAddChild({ kind, id: item.id }) : undefined,
          onSelect: (additive?: boolean) => onSelect({ kind, id: item.id }, additive), onCollapse: () => onCollapse(item.id), onResize: (updated: { x: number; y: number; width: number; height: number }) => onGeometry(item.id, logicalGeometry(projection, item.id, updated)) },
      }];
    }));
  }, [config, view, projection, virtualProcesses, editable, saving, selectedIds, selection, reveal, highlighted, hidden, onSelect, onCollapse, onGeometry, onAddChild]);

  useEffect(() => {
    // Selection updates details; only a new reveal request moves the viewport.
    const { config, displayIds, selection } = focusTargets.current;
    if (reveal && selection && instance.current) {
      const flow = selection.kind === 'flow' ? config.flows.find(flow => flow.id === selection.id) : undefined;
      const targets = flow ? [flow.source_process_id, flow.target_process_id] : [selection.id];
      const frame = requestAnimationFrame(() => { void instance.current?.fitView({ nodes: displayIds(targets).map(id => ({ id })), padding: .8, duration: 200, maxZoom: 1.3 }); });
      return () => cancelAnimationFrame(frame);
    }
  }, [reveal]);

  const edges = config.flows.filter(flow => showFlows && view.flow_ids.includes(flow.id)).map(flow => ({
    id: flow.id, source: processDisplayEndpoint(config, projection.lists, flow.source_process_id, 'source').nodeId, target: processDisplayEndpoint(config, projection.lists, flow.target_process_id, 'target').nodeId,
    sourceHandle: processDisplayEndpoint(config, projection.lists, flow.source_process_id, 'source').handleId, targetHandle: processDisplayEndpoint(config, projection.lists, flow.target_process_id, 'target').handleId, label: flow.name,
    hidden: hidden.has(flow.source_process_id) || hidden.has(flow.target_process_id),
    selected: selection?.kind === 'flow' && selection.id === flow.id,
    markerEnd: { type: MarkerType.ArrowClosed, color: 'var(--si-flow)' },
    className: highlighted.has(flow.source_process_id) && highlighted.has(flow.target_process_id) ? 'dependency-edge' : '',
    style: { stroke: 'var(--si-flow)', strokeWidth: 2 }, labelStyle: { fill: 'var(--si-text)', fontSize: 11 }, labelBgStyle: { fill: 'var(--si-surface)' },
  }));
  function connect(connection: GraphConnection) {
    if (!editable || !connection.source || !connection.target) return;
    const source = originalConnectionProcess(config, projection.lists, connection.source, connection.sourceHandle, 'source');
    const target = originalConnectionProcess(config, projection.lists, connection.target, connection.targetHandle, 'target');
    if (source && target) onConnect(source, target);
  }
  function nodeClick(event: MouseEvent, node: DiagramNode) { onSelect({ kind: kindOf(config, node.id), id: node.id }, event.shiftKey || event.ctrlKey || event.metaKey); }
  function deleteKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'Delete' || event.defaultPrevented || event.repeat || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || saving || !onDelete || document.querySelector('dialog:modal:not(.topology-area)')) return;
    if (selection?.kind !== 'process' || selectedIds.length !== 1 || selectedIds[0] !== selection.id) return;
    const target = event.target;
    if (target instanceof HTMLElement && (target.isContentEditable || target.closest('input,textarea,select,[role="textbox"]'))) return;
    event.preventDefault(); event.stopPropagation(); onDelete(selection);
  }
  const changeNodes = useCallback((changes: NodeChange<DiagramNode>[]) => {
    const next = applyNodeChanges(changes, nodes);
    setNodes(next);
    // Selection is synchronized only from an actual node-selection change.
    // Mirroring store selection notifications back into controlled props can
    // replay an older selection while React Flow measures replacement nodes.
    if (changes.some(change => change.type === 'select')) onMultiSelect([...next.filter(node => node.selected).map(node => node.id), ...selectedIds.filter(id => virtualProcesses.has(id))]);
  }, [nodes, selectedIds, virtualProcesses, onMultiSelect]);

  function persistPositions(moved: { id: string; position: { x: number; y: number } }[]) {
    if (!editable || saving || !moved.length) return;
    const positions = snapTopologyPositions(instance.current?.getNodes() ?? nodes, moved);
    if (!positions.length) return;
    setNodes(current => current.map(node => ({ ...node, position: positions.find(item => item.id === node.id)?.position ?? node.position })));
    const logical = positions.map(item => ({ id: item.id, position: logicalGeometry(projection, item.id, item.position) as { x: number; y: number } }));
    onGeometry(logical[0].id, logical[0].position, logical);
  }

  return <div className="graph-shell" onKeyDownCapture={deleteKey}><div className="graph-navigation"><button title={t("Zoom and pan to show the whole diagram.")} onClick={() => { void instance.current?.fitView({ padding: .15, duration: 150 }); }}>{t("Fit diagram")}</button><button title={t("Zoom and pan to the selected elements.")} disabled={!selectedIds.length} onClick={() => { void instance.current?.fitView({ nodes: displayIds(selectedIds).map(id => ({ id })), padding: .35, maxZoom: 1.3, duration: 150 }); }}>{t("Fit selection")}</button><span>{t("Shift + drag to select · Ctrl + scroll to zoom")}</span></div><div className="reactflow-canvas" aria-label={t("Interactive topology diagram")} aria-busy={view.nodes.length > 0 && measuredKey !== fitKey}>
    <div className="topology-flow-host"><ReactFlow<DiagramNode> nodes={nodes} edges={edges} nodeTypes={nodeTypes} onInit={value => { instance.current = value; }} onNodesChange={changeNodes} onNodeClick={nodeClick} onPaneClick={() => onMultiSelect([])} onNodeDragStop={(_event, node, moved) => persistPositions(moved.length ? moved : [node])} onEdgeClick={(_event, edge) => onSelect({ kind: 'flow', id: edge.id })} onConnect={connect} nodesDraggable={editable && !saving} nodesConnectable={editable && !saving} edgesReconnectable={false} deleteKeyCode={null} selectionKeyCode="Shift" multiSelectionKeyCode={['Meta', 'Control']} selectionOnDrag snapToGrid snapGrid={TOPOLOGY_SNAP_GRID} onKeyUp={event => { if (event.key.startsWith('Arrow') && event.target instanceof HTMLElement && event.target.classList.contains('react-flow__node')) persistPositions(instance.current?.getNodes().filter(node => node.selected) ?? []); }} minZoom={.15} maxZoom={2} colorMode={theme} ariaLabelConfig={{ 'controls.ariaLabel': t('Diagram controls'), 'controls.zoomIn.ariaLabel': t('Zoom in'), 'controls.zoomOut.ariaLabel': t('Zoom out'), 'controls.fitView.ariaLabel': t('Fit diagram'), 'controls.interactive.ariaLabel': t('Toggle diagram interaction'), 'minimap.ariaLabel': t('Diagram minimap'), 'handle.ariaLabel': t('Connection handle'), 'node.a11yDescription.default': t('Press Enter or Space to select a node. Use the arrow keys to move it. Escape cancels movement.'), 'node.a11yDescription.keyboardDisabled': t('Press Enter or Space to select a node.'), 'edge.a11yDescription.default': t('Press Enter or Space to select a flow.'), 'node.a11yDescription.ariaLiveMessage': ({ direction, x, y }) => t('Moved selected node {direction}. New position, x: {x}, y: {y}', { direction: t(direction), x, y }) }} proOptions={{ hideAttribution: false }}>
      <FitMeasuredDiagram fitKey={fitKey} measuredKey={measuredKey} onReady={setMeasuredKey} /><Controls showInteractive={false} /><MiniMap pannable zoomable maskColor="color-mix(in srgb, var(--si-canvas) 65%, transparent)" nodeColor={node => node.data.kind === 'process' ? 'var(--si-accent)' : 'var(--si-header)'} />
    </ReactFlow></div>
  </div></div>;
}
