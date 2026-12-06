// TEST ONLY: real diagram, synthetic model and callback observations. No API.
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import TopologyGraph from '../src/components/TopologyGraph';
import { I18nProvider } from '../src/i18n';
import { defaultGeometry, type Config, type Selection } from '../src/topology';
import '../src/theme/tokens.css';
import '../src/styles.css';

const compact = new URLSearchParams(window.location.search).get('rows') === 'compact';
const lastA = compact ? 4 : 79;
const lastB = compact ? 4 : 8;
const config: Config = {
  schema_version: '2.0', project: { id: 'test-only-overflow', name: 'Synthetic process lists', description: '', revision: 1, display_timezone: 'UTC' },
  subsystems: [{ id: 'subsystem', name: 'Synthetic subsystem', description: '', tags: [] }],
  servers: [{ id: 'host-a', name: 'Server A', subsystem_id: 'subsystem', connection_id: null, description: '', tags: [] }, { id: 'host-b', name: 'Server B', subsystem_id: 'subsystem', connection_id: null, description: '', tags: [] }],
  processes: [
    ...Array.from({ length: lastA }, (_, index) => ({ id: `a-${index + 1}`, name: `Service A ${index + 1}`, description: 'Synthetic log process', tags: [], pcs_resource_name: null, server_id: 'host-a' })),
    ...Array.from({ length: lastB }, (_, index) => ({ id: `b-${index + 1}`, name: `Service B ${index + 1}`, description: 'Synthetic log process', tags: [], pcs_resource_name: null, server_id: 'host-b' })),
  ],
  flows: [{ id: 'last-to-last', name: 'Last service flow', source_process_id: `a-${lastA}`, target_process_id: `b-${lastB}`, protocol: 'synthetic', description: '' }, { id: 'first-to-first', name: 'First service flow', source_process_id: 'a-1', target_process_id: 'b-1', protocol: 'synthetic', description: '' }],
  views: [],
};
const view = { id: 'test-view', name: 'Synthetic overview', nodes: defaultGeometry(config), flow_ids: config.flows.map(flow => flow.id) };

function Harness() {
  const [selection, setSelection] = useState<Selection | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [reveal, setReveal] = useState(0);
  const [connections, setConnections] = useState<string[]>([]);
  const [geometry, setGeometry] = useState('');
  const [editable, setEditable] = useState(true);
  function select(value: Selection, additive = false) { setSelection(value); setSelectedIds(previous => additive ? previous.includes(value.id) ? previous.filter(id => id !== value.id) : [...previous, value.id] : [value.id]); }
  return <I18nProvider language="en"><main style={{ padding: 12 }}><p>TEST ONLY synthetic topology. No backend, credentials or SSH.</p><nav style={{ display: 'flex', gap: 8 }}>
    <button onClick={() => { select({ kind: 'process', id: `a-${lastA}` }); setReveal(value => value + 1); }}>Reveal last A</button>
    <button onClick={() => { select({ kind: 'process', id: 'a-1' }); setReveal(value => value + 1); }}>Reveal first A</button>
    <button onClick={() => { document.documentElement.dataset.theme = 'light'; }}>Light test theme</button>
    <button onClick={() => { document.documentElement.dataset.theme = 'dark'; }}>Dark test theme</button>
    <button onClick={() => setEditable(value => !value)}>Toggle test editing</button>
  </nav><output data-testid="selected-processes">{selectedIds.join(',')}</output><output data-testid="connections">{connections.join(',')}</output><output data-testid="geometry">{geometry}</output>
    <TopologyGraph config={config} view={view} editable={editable} selection={selection} selectedIds={selectedIds} highlighted={new Set()} reveal={reveal} saving={false} onSelect={select} onMultiSelect={setSelectedIds} onGeometry={(id, updated, moved) => setGeometry(JSON.stringify({ id, updated, moved }))} onCollapse={() => {}} onConnect={(source, target) => setConnections(values => [...values, `${source}->${target}`])} onAddChild={() => {}} />
  </main></I18nProvider>;
}

createRoot(document.getElementById('root')!).render(<Harness />);
