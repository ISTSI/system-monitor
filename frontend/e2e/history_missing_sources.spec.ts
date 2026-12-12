import { expect, test } from '@playwright/test';
import type { components } from '../src/api/schema';

type Job = components['schemas']['HistoricalJobResponse'];
type Plan = components['schemas']['HistoricalPlanResponse'];
type Scope = components['schemas']['HistoricalScopeInput'];
const project_id = '11111111-2222-3333-4444-555555555555';
const missing = { source_revision_id: 'missing-source', process_id: 'missing', remote_path: '/logs/missing.log', status: 'failed', events: 0, bytes: 0, expanded_bytes: 0, error_code: 'SOURCE_NOT_FOUND', checksum: null, byte_start: 0, byte_end: 0 };
const good = { ...missing, source_revision_id: 'good-source', process_id: 'available', remote_path: '/logs/app.log', status: 'completed', events: 1, bytes: 40, expanded_bytes: 40, error_code: null, checksum: 'synthetic-checksum', byte_end: 40 };
for (const [theme, language, failure] of [['light', 'en', 'missing'], ['dark', 'en', 'missing'], ['light', 'pl', 'missing'], ['light', 'en', 'permission'], ['dark', 'en', 'complete']]) test(`per-source ${failure} warning and retained events in ${theme}/${language}`, async ({ page, context }, info) => {
  const denied = failure === 'permission';
  const complete = failure === 'complete';
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.addInitScript(() => {
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (options) {
      if (this.matches('.history-results')) document.documentElement.dataset.reviewJumps = String(Number(document.documentElement.dataset.reviewJumps ?? 0) + 1);
      original.call(this, options);
    };
  });
  const failedSource = complete ? { ...missing, status: 'completed', error_code: null, checksum: 'synthetic-empty-checksum' } : denied ? { ...missing, remote_path: '/logs/rotated.log.1', error_code: 'SOURCE_PERMISSION_DENIED', server_name: 'Snapshot host', process_name: 'Snapshot process' } : missing;
  const pl = language === 'pl';
  const problems: string[] = [];
  page.on('pageerror', e => problems.push(e.message));
  page.on('console', msg => { if (msg.type() === 'error') problems.push(msg.text()); });
  let job: Job | undefined;
  let collecting = false;
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'http://127.0.0.1:5194') { problems.push(`External request: ${url.origin}`); return route.abort(); }
    if (url.pathname === '/favicon.ico') return route.fulfill({ status: 204 });
    if (!url.pathname.startsWith('/api/v1/')) return route.fallback();
    const path = url.pathname.replace('/api/v1', '');
    const method = route.request().method();
    const base = `/projects/${project_id}`;
    if (path === '/auth/csrf') return route.fulfill({ json: { csrf_token: 'test' } });
    if (path === `${base}/bundle-investigations`) return route.fulfill({ json: { project_id, items: [] } });
    if (path === `${base}/investigations` && method === 'GET') return route.fulfill({ json: { project_id, items: job ? [job] : [] } });
    if (path === `${base}/collections/plan` || path === `${base}/collections`) {
      const scope = route.request().postDataJSON() as Scope;
      expect(scope.process_ids).toEqual(['available', 'missing']);
      if (path.endsWith('/plan')) {
        const plan: Plan = { project_id, demo_mode: false, process_ids: scope.process_ids, from: scope.from, to: scope.to, source_count: 2, estimated_bytes: 40, warnings: denied || complete ? [] : ['SOURCE_NOT_FOUND'], sources: [good, denied || complete ? { ...failedSource, error_code: null } : missing].map(source => ({ source_revision_id: source.source_revision_id, process_id: source.process_id, remote_path: source.remote_path, kind: 'plain', estimated_bytes: source.bytes, error_code: source.error_code })) };
        return route.fulfill({ json: plan });
      }
      job = { project_id, job_id: 'job', investigation_id: 'job', workspace_id: scope.workspace_id, process_ids: scope.process_ids, from: scope.from, to: scope.to, status: complete ? 'completed' : 'partial', demo_mode: false, source_snapshot_revision: 1, source_count: 2, scanned_sources: 2, event_count: 1, parse_issue_count: 0, downloaded_bytes: 40, expanded_bytes: 40, coverage_status: complete ? 'complete_for_scanned_candidates' : 'partial', coverage: [good, failedSource], errors: failedSource.error_code ? [failedSource.error_code] : [] };
      collecting = denied || complete;
      return route.fulfill({ status: 202, json: collecting ? { ...job, status: 'collecting', coverage_status: 'unknown_candidate_coverage', event_count: 0 } : job });
    }
    if (path === `${base}/investigations/job` && job) return route.fulfill({ json: collecting ? { ...job, status: 'collecting', coverage_status: 'unknown_candidate_coverage', event_count: 0 } : job });
    if (path === `${base}/jobs/job` && job) { collecting = false; return route.fulfill({ json: job }); }
    if (path === `${base}/investigations/job/workspace` && job) {
      const workspace: components['schemas']['SavedWorkspaceResponse'] = {
        project_id, investigation_id: 'job', revision: 0, saved: false, title: '', notes: '', pinned: false,
        process_ids: job.process_ids, from: job.from, to: job.to, filter: { include: [], exclude: [], include_mode: 'all', case_sensitive: true },
        per_process_filters: {}, layout: 'merged', collection_references: ['job'], availability: complete ? 'retained' : 'partial', source_snapshot_revision: 1,
      };
      return route.fulfill({ json: workspace });
    }
    if (path === `${base}/investigations/job/bookmarks`) return route.fulfill({ json: { project_id, investigation_id: 'job', items: [], revision: 0 } });
    if (path === `${base}/investigations/job/query` && job) {
      const query = route.request().postDataJSON(); expect(query.process_ids).toEqual(['available', 'missing']);
      const event = { schema_version: '1.0', project_id, event_id: 'event', process_id: 'available', server_id: 'available', process_name_snapshot: 'Process available', server_name_snapshot: 'Host available', raw_line: 'Successfully retrieved fixture log', timestamp_original: job.from, timestamp_utc: job.from, timestamp_us: 1, received_at: job.from, parse_status: 'parsed', metadata: {}, source: { source_revision_id: 'good-source', remote_path: good.remote_path, archive_member: null, member_ordinal: null, byte_start: 0, byte_end: 40, line_number: 1, content_sha256: 'synthetic-checksum' } };
      return route.fulfill({ json: { project_id, items: [event], next_cursor: null, matched_count: 1, parse_issue_count: 0, source_snapshot_revision: 1, partial: !complete, coverage: job.coverage, availability: complete ? 'retained' : 'partial' } });
    }
    problems.push(`${method} ${path}`); return route.abort();
  });
  await page.goto(`/e2e/history_missing_sources.harness.html?theme=${theme}&language=${language}`);
  const tools = page.locator('.investigation-disclosure');
  const summary = tools.locator(':scope > summary');
  await expect(tools).toHaveJSProperty('open', false);
  await expect(tools.locator('.investigation-disclosure-body')).toBeHidden();
  // If the user had expanded tools before a new collection, minimize them
  // when it is accepted. Do not unmount the tools or change the result query.
  await summary.click();
  await expect(tools).toHaveJSProperty('open', true);
  await page.getByRole('button', { name: pl ? 'Podgląd planu pobierania' : 'Preview collection plan' }).click();
  const plan = page.getByRole('region', { name: pl ? 'Plan pobierania' : 'Collection plan' });
  if (!denied && !complete) {
    await expect(plan.getByRole('status')).toContainText('Host missing: Process missing');
    await expect(plan.getByRole('status')).toContainText('/logs/missing.log');
  }
  const collect = page.getByRole('button', { name: pl ? 'Pobierz źródła' : 'Collect sources' });
  await expect(collect).toBeEnabled();
  await collect.click();
  const progress = page.getByRole('region', { name: pl ? 'Postęp pobierania' : 'Collection progress' });
  if (!complete) {
    const warning = progress.getByRole('status').filter({ hasText: denied ? 'SOURCE_PERMISSION_DENIED' : pl ? 'Nie znaleziono logu' : 'Log not found' });
    await expect(warning).toContainText(denied ? 'Snapshot host: Snapshot process' : 'Host missing: Process missing');
    await expect(warning).toContainText(failedSource.remote_path);
    await expect(warning).toContainText(denied ? 'Some log sources could not be collected.' : pl ? 'Niektóre źródła logów nie istnieją. Dostępne źródła są pobierane normalnie.' : 'Some log sources are missing. Available sources are collected normally.');
  }
  await expect(page.getByTestId('collection-state')).toHaveText(complete ? 'completed' : pl ? 'częściowe' : 'partial');
  await expect(page.getByTestId('match-count')).toContainText(pl ? '1 dopasowań' : '1 matches');
  await expect(page.getByText('Successfully retrieved fixture log', { exact: true })).toBeVisible();
  await expect(tools).toHaveJSProperty('open', false);
  await expect(page.getByText('Successfully retrieved fixture log', { exact: true })).toBeInViewport();
  await expect(page.locator('.history-result-summary')).not.toContainText(project_id);
  // Scroll position must reach the review panel automatically, or the
  // document's bottom if the panel is shorter than the viewport.
  await expect.poll(() => page.locator('.history-results').evaluate(panel => {
    const target = Math.max(0, Math.min(window.scrollY + panel.getBoundingClientRect().top, document.documentElement.scrollHeight - innerHeight));
    return Math.abs(window.scrollY - target);
  })).toBeLessThan(4);
  await expect(page.locator('html')).toHaveAttribute('data-review-jumps', '1');
  await page.screenshot({ path: info.outputPath('automatic-log-review.png') });
  await summary.click();
  await expect(tools).toHaveJSProperty('open', true);
  const correlation = tools.locator('input[placeholder="REQ-0042"]');
  await correlation.fill('draft-only');
  if (complete) {
    const other = await context.newPage();
    try {
      await other.goto('/e2e/history_missing_sources.harness.html?theme=light&language=en');
      await expect(other.locator('.investigation-disclosure')).toHaveJSProperty('open', false);
      await expect(tools).toHaveJSProperty('open', true);
      await expect(correlation).toHaveValue('draft-only');
    } finally { await other.close(); }
  }
  await summary.focus();
  await page.keyboard.press('Enter');
  await expect(correlation).toBeHidden();
  await summary.click();
  await expect(correlation).toHaveValue('draft-only');
  await summary.click();
  await expect(tools).toHaveJSProperty('open', false);
  await expect(page.locator('html')).toHaveAttribute('data-review-jumps', '1');
  await expect(page.getByTestId('match-count')).toContainText(pl ? '1 dopasowań' : '1 matches');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await progress.getByText(pl ? 'Pokrycie i błędy poszczególnych źródeł' : 'Per-source coverage and failures').click();
  if (failedSource.error_code) await expect(progress.getByText(failedSource.error_code, { exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath(`${theme}.png`), fullPage: true });
  expect(problems).toEqual([]);
});


for (const [theme, language] of [['light', 'en'], ['dark', 'pl']]) test(`denied source alert names the host and actual file without the long System ID (${theme}/${language})`, async ({ page, context }, info) => {
  const pl = language === 'pl';
  const problems: string[] = [];
  page.on('pageerror', error => problems.push(error.message));
  const requests: string[] = [];
  await context.route('**/api/v1/**', async route => {
    const path = new URL(route.request().url()).pathname.replace('/api/v1', '');
    const base = `/projects/${project_id}`;
    if (path === '/auth/csrf') return route.fulfill({ json: { csrf_token: 'test' } });
    if ([`${base}/investigations`, `${base}/bundle-investigations`].includes(path)) return route.fulfill({ json: { project_id, items: [] } });
    if ([`${base}/collections/plan`, `${base}/collections`].includes(path)) {
      requests.push(path);
      expect(route.request().postDataJSON().process_ids).toEqual(['available', 'missing']);
      return route.fulfill({ status: 422, json: { error: {
        code: 'SOURCE_PERMISSION_DENIED', message: 'The log-read account cannot access a configured source.',
        details: { source_failures: [{ host: 'Host available', process: 'Process available', path: '/logs/app.log.3.gz' }] }, request_id: 'synthetic-request',
      } } });
    }
    problems.push(path); return route.abort();
  });
  await page.goto(`/e2e/history_missing_sources.harness.html?theme=${theme}&language=${language}`);
  const header = page.locator('.history-heading');
  await expect(header).toContainText('Synthetic system');
  await expect(header).not.toContainText(project_id);
  const alert = page.getByRole('alert');
  await page.getByRole('button', { name: pl ? 'Podgląd planu pobierania' : 'Preview collection plan' }).click();
  await expect(alert).toContainText('Synthetic system');
  await expect(alert).not.toContainText(project_id);
  await expect(alert).toContainText('Host available');
  await expect(alert).toContainText('Process available');
  await expect(alert).toContainText('/logs/app.log.3.gz');
  await expect(alert).toContainText(pl ? 'Plik lub wzorzec' : 'File or pattern');
  await alert.screenshot({ path: info.outputPath('source-denied.png') });
  await page.getByRole('button', { name: pl ? 'Pobierz źródła' : 'Collect sources' }).click();
  await expect(alert).toContainText('/logs/app.log.3.gz');
  expect(requests).toEqual([`/projects/${project_id}/collections/plan`, `/projects/${project_id}/collections`]);
  expect(problems).toEqual([]);
});
