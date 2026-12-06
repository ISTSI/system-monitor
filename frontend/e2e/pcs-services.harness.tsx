import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import PcsServices from '../src/components/PcsServices';
import { I18nProvider } from '../src/i18n';
import type { Config } from '../src/topology';
import '../src/theme/tokens.css';
import '../src/styles.css';

const base = { description: '', tags: [] };
const inspector = new URLSearchParams(location.search).get("role") === "inspector";
const config: Config = {
  schema_version: '2.0', project: { id: 'synthetic', name: 'Synthetic PCS', description: '', revision: 1, display_timezone: 'UTC' },
  subsystems: [], views: [], flows: [],
  servers: ['a', 'b', 'c'].map(id => ({ ...base, id, name: 'Node ' + id.toUpperCase(), subsystem_id: 'subsystem', tags: ['pcs-cluster-' + (id === 'c' ? 'other' : 'main')] })),
  processes: ['a', 'b', 'c'].map(id => ({ ...base, id: 'source-' + id, name: 'Receiver ' + id, server_id: id, pcs_resource_name: 'receiver-vmail', log_source: inspector ? undefined : { active_path: '/logs/vmail.log', rotated_patterns: [], archives: [], parser_id: 'parser', encoding: 'utf-8', allow_symlink: false } })),
};

function Harness() {
  const [action, setAction] = useState('');
  const [canMonitor, setCanMonitor] = useState(true);
  return <I18nProvider language="en"><main style={{padding: 16}}>
    <h1>TEST ONLY synthetic services</h1>
    <button onClick={() => setCanMonitor(false)}>Disable monitor</button>
    <PcsServices config={config} canMonitor={canMonitor} onHistory={ids => setAction('history:' + ids.join(','))} onMonitor={ids => setAction('monitor:' + ids.join(','))} />
    <output>{action}</output>
  </main></I18nProvider>;
}

createRoot(document.getElementById('root')!).render(<Harness />);
