// TEST ONLY: real historical viewer, backed by synthetic API responses.
import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import HistoricalViewer from '../src/components/HistoricalViewer';
import { I18nProvider } from '../src/i18n';
import type { Config } from '../src/topology';
import '../src/theme/tokens.css';
import '../src/styles.css';

const params = new URLSearchParams(location.search);
document.documentElement.dataset.theme = params.get('theme') === 'dark' ? 'dark' : 'light';
const config: Config = {
  schema_version: '2.0', project: { id: '11111111-2222-3333-4444-555555555555', name: 'Synthetic system', description: '', revision: 1, display_timezone: 'UTC' },
  subsystems: [], servers: ['available', 'missing'].map(id => ({ id, name: `Host ${id}`, subsystem_id: 'group', description: '', tags: [] })),
  processes: ['available', 'missing'].map(id => ({ id, name: `Process ${id}`, server_id: id, pcs_resource_name: null, description: '', tags: [] })), flows: [], views: [],
};
function Harness() {
  const [investigationId, setInvestigationId] = useState<string>();
  return <HistoricalViewer projectId={config.project.id} config={config} workspaceId="synthetic-workspace" selection={{ ids: ['available', 'missing'], version: 0 }} archived={false} historicalDemoEnabled={false} investigationId={investigationId} onOpen={setInvestigationId} onCaptureChange={() => {}} />;
}
createRoot(document.getElementById('root')!).render(<I18nProvider language={params.get('language') === 'pl' ? 'pl' : 'en'}><Harness /></I18nProvider>);
