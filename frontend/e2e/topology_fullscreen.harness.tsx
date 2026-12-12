// TEST ONLY: mount the real workspace with synthetic API responses supplied by Playwright.
import { createRoot } from 'react-dom/client';
import { useState } from 'react';
import SystemWorkspace from '../src/components/SystemWorkspace';
import { I18nProvider } from '../src/i18n';
import '../src/theme/tokens.css';
import '../src/styles.css';

const params = new URLSearchParams(location.search);
document.documentElement.dataset.theme = params.get('theme') === 'dark' ? 'dark' : 'light';
function Workspace() {
  const [section, setSection] = useState<'topology' | 'logs'>('topology');
  return <SystemWorkspace projectId="synthetic" session={{ user_id: 'test', username: 'test', display_name: 'Test', role: params.get('role') === 'inspector' ? 'inspector' : 'administrator', must_change_password: false }} branding="System Inspector" historicalDemoEnabled={false} section={section} navigate={target => setSection(target.endsWith('/topology') ? 'topology' : 'logs')} />;
}
createRoot(document.getElementById('root')!).render(
  <I18nProvider language={params.get('language') === 'pl' ? 'pl' : 'en'}>
    <div className="application topology-application">
      <header className="topbar">TEST ONLY · Synthetic workspace</header>
      <Workspace />
    </div>
  </I18nProvider>,
);
