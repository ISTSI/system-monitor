import { useI18n } from '../i18n';
import { useEffect, useRef, useState } from 'react';
import { csrf, message, request, write } from '../api/client';
import { emptyInventoryMapping, type ConflictResolution, type InventoryDiagnostic, type InventoryFormat, type InventoryMapping, type InventoryParsed, type InventoryPreview, type InventorySource, type InventoryUpload } from '../inventory';
import { inventoryCredentialOptions, inventoryHostName, inventoryLabels, inventoryMappingForPreview, namedSubsystemMapping, type InventoryOption } from '../inventoryDisplay';
import { formatUtcMicroseconds } from '../utcDateTime';
import type { Config, Topology } from '../topology';
import { ErrorNotice, Modal } from './Common';
import serverExample from '../../../examples/server-import/server.example.json?raw';
import './inventory.css';

const formatNames: Record<InventoryFormat, string> = { ini: 'Static INI / extensionless hosts', yaml: 'Static YAML / YML', canonical_json: 'Canonical inventory JSON', server_json: 'Single server JSON', static_zip: 'ZIP with static sources and companion variables' };
function display(value: unknown): string { return value === undefined ? '—' : typeof value === 'string' ? value : JSON.stringify(value, null, 2); }
function downloadServerExample() {
  const url = URL.createObjectURL(new Blob([serverExample], { type: 'application/json' }));
  const link = document.createElement('a'); link.href = url; link.download = 'server.example.json'; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function InventoryImport({ config, revision, initialFormat = 'ini', onClose, onCommitted }: { config: Config; revision: number; initialFormat?: InventoryFormat; onClose: () => void; onCommitted: (saved: Topology) => Promise<void> }) {
  const { t } = useI18n();
  const serverImport = initialFormat === 'server_json';
  const projectId = config.project.id; const base = `/projects/${encodeURIComponent(projectId)}/inventory`;
  const [sources, setSources] = useState<InventorySource[]>([]); const [sourceId, setSourceId] = useState(''); const [sourceName, setSourceName] = useState('');
  const [credentialRefs, setCredentialRefs] = useState<string[]>([]); const [jumpIds, setJumpIds] = useState<string[]>([]);
  const [file, setFile] = useState<File | null>(null); const [upload, setUpload] = useState<InventoryUpload | null>(null);
  const [format, setFormat] = useState<InventoryFormat>(initialFormat); const [sourceFiles, setSourceFiles] = useState<string[]>([]);
  const [parsed, setParsed] = useState<InventoryParsed | null>(null); const [mapping, setMapping] = useState<InventoryMapping>(emptyInventoryMapping);
  const [choices, setChoices] = useState<(Omit<ConflictResolution, 'choice'> & { choice: ConflictResolution['choice'] | '' })[]>([]);
  const [resolutionDirty, setResolutionDirty] = useState(false);
  const [preview, setPreview] = useState<InventoryPreview | null>(null); const [reviewed, setReviewed] = useState(false);
  const [busy, setBusy] = useState('Loading inventory sources'); const [error, setError] = useState(''); const [step, setStep] = useState(1);
  const alive = useRef(true); const generation = useRef(0); const heldUpload = useRef<InventoryUpload | null>(null); const heldPreview = useRef<InventoryPreview | null>(null); const abort = useRef<AbortController | null>(null);
  const commitStarted = useRef(false);
  const pendingCancel = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => {
    alive.current = true;
    void Promise.all([
      request<{ project_id: string; items: InventorySource[] }>(`${base}/sources`),
      Promise.allSettled((config.connections ?? []).map(async connection => {
        const access = await request<{ project_id: string; connection_id: string; config_revision: number; credential: { configured: boolean }; host_key: { approved: boolean } }>(`/projects/${encodeURIComponent(projectId)}/connections/${encodeURIComponent(connection.id)}/access`);
        return { connection, access };
      })),
    ]).then(([value, access]) => {
      if (!alive.current || value.project_id !== projectId) return;
      setSources(value.items);
      const available = access.flatMap(result => result.status === 'fulfilled' && result.value.access.project_id === projectId && result.value.access.config_revision === revision && result.value.access.credential.configured ? [result.value] : []);
      setCredentialRefs([...new Set(available.map(item => item.connection.credential_ref))]);
      setJumpIds(available.filter(item => item.access.host_key.approved && !item.connection.jump_connection_id).map(item => item.connection.id));
    }).catch((cause: unknown) => { if (alive.current) setError(message(cause)); }).finally(() => { if (alive.current) setBusy(''); });
    return () => { alive.current = false; generation.current += 1; abort.current?.abort(); const currentPreview = heldPreview.current; const currentUpload = heldUpload.current; heldPreview.current = null; heldUpload.current = null; if (currentPreview) void write(`${base}/previews/${encodeURIComponent(currentPreview.preview_id)}/cancel`).catch(() => {}); if (currentUpload) void write(`${base}/uploads/${encodeURIComponent(currentUpload.upload_id)}/cancel`).catch(() => {}); };
  }, [base, projectId, config.connections, revision]);
  function cancelHeldPreview() {
    const previous = heldPreview.current; heldPreview.current = null;
    if (previous) pendingCancel.current = pendingCancel.current.then(() => write(`${base}/previews/${encodeURIComponent(previous.preview_id)}/cancel`)).catch(() => {});
    setReviewed(false); return pendingCancel.current;
  }
  function releasePreview(preserveChoices = false) {
    const pending = cancelHeldPreview();
    setPreview(null); setResolutionDirty(false);
    if (!preserveChoices) setChoices([]);
    return pending;
  }
  function changeResolution(targetId: string, field: string, choice: string) {
    void cancelHeldPreview(); setResolutionDirty(true);
    setChoices(previous => {
      const remaining = previous.filter(item => item.target_id !== targetId || item.field !== field);
      return [...remaining, { target_id: targetId, field, choice: choice === 'keep' || choice === 'import' ? choice : '' }];
    });
  }
  function resolveAll(choice: ConflictResolution['choice']) {
    if (!preview) return;
    void cancelHeldPreview(); setResolutionDirty(true);
    setChoices(preview.records.flatMap(record => (record.resolution_fields ?? []).map(field => ({ target_id: record.target_id, field: field.field, choice }))));
  }
  function invalidateParse() { generation.current += 1; void releasePreview(); setParsed(null); setMapping(emptyInventoryMapping()); setError(''); }
  function invalidateUpload() {
    invalidateParse(); const previous = heldUpload.current; heldUpload.current = null;
    if (previous) pendingCancel.current = pendingCancel.current.then(() => write(`${base}/uploads/${encodeURIComponent(previous.upload_id)}/cancel`)).catch(() => {});
    setUpload(null); setSourceFiles([]);
  }
  function close() { if (!commitStarted.current) onClose(); }
  async function createSource() {
    setBusy('Creating source identity'); setError(''); const current = generation.current; const controller = new AbortController(); abort.current = controller;
    try { const source = await request<InventorySource>(`${base}/sources`, { method: 'POST', body: JSON.stringify({ name: sourceName.trim() }), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]) }); if (alive.current && current === generation.current && source.project_id === projectId) { invalidateUpload(); setFile(null); setSources(values => [...values, source]); setSourceId(source.id); setSourceName(''); setStep(2); } }
    catch (cause) { if (alive.current) setError(message(cause)); } finally { if (alive.current) setBusy(''); if (abort.current === controller) abort.current = null; }
  }
  async function uploadFile() {
    if (!file || !sourceId) return;
    invalidateUpload(); const current = generation.current; setBusy('Validating uploaded files'); setError(''); const controller = new AbortController(); abort.current = controller;
    try {
      if (file.size > 10 * 1024 * 1024) throw new Error('Inventory exceeds the 10 MiB upload limit.');
      if (!file.size) throw new Error('Choose a non-empty inventory file.');
      await pendingCancel.current;
      if (!alive.current || current !== generation.current) return;
      const token = await csrf();
      const response = await fetch(`/api/v1${base}/uploads?inventory_source_id=${encodeURIComponent(sourceId)}&expected_revision=${revision}`, { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'Content-Type': 'application/octet-stream', 'X-CSRF-Token': token, 'X-Inventory-Filename': encodeURIComponent(file.name) }, body: file, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(60000)]) });
      const value = await response.json() as InventoryUpload & { error?: { message?: string } };
      if (!response.ok) throw new Error(value.error?.message ?? 'The inventory upload was rejected.');
      if (value.project_id !== projectId || value.inventory_source_id !== sourceId || value.expected_revision !== revision) throw new Error('The uploaded inventory does not match this system, source and revision.');
      if (alive.current && current === generation.current) { heldUpload.current = value; setUpload(value); setFormat(serverImport ? 'server_json' : value.format ?? initialFormat); setSourceFiles(value.source_candidates.length === 1 ? value.source_candidates : []); }
      else void write(`${base}/uploads/${encodeURIComponent(value.upload_id)}/cancel`).catch(() => {});
    } catch (cause) { if (alive.current && current === generation.current) setError(message(cause)); }
    finally { if (alive.current && current === generation.current) setBusy(''); if (abort.current === controller) abort.current = null; }
  }
  async function parse() {
    if (!upload || !sourceFiles.length) return;
    invalidateParse(); const current = generation.current; setBusy('Parsing static inventory'); const controller = new AbortController(); abort.current = controller;
    try {
      const value = await request<InventoryParsed>(`${base}/parse`, { method: 'POST', body: JSON.stringify({ inventory_source_id: sourceId, upload_id: upload.upload_id, expected_revision: revision, format, source_files: sourceFiles }), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]) });
      if (alive.current && current === generation.current && value.project_id === projectId) { setParsed(value); setMapping({ ...emptyInventoryMapping(), tag_only_groups: value.groups.map(group => group.name).filter(name => name !== 'all' && name !== 'ungrouped') }); setStep(3); }
    } catch (cause) { if (alive.current && current === generation.current) setError(message(cause)); }
    finally { if (alive.current && current === generation.current) setBusy(''); if (abort.current === controller) abort.current = null; }
  }
  function mapField(field: 'group_to_subsystem' | 'host_to_subsystem' | 'credential_mapping' | 'parser_mapping', key: string, value: string) {
    void releasePreview(); setError(''); setMapping(previous => { const values = { ...previous[field] }; if (value.trim()) values[key] = value.trim(); else delete values[key]; return { ...previous, [field]: values }; });
  }
  function createSubsystem(field: 'group_to_subsystem' | 'host_to_subsystem', key: string, name: string): boolean {
    try {
      const next = namedSubsystemMapping(config, mapping, field, key, name, `subsystem-${crypto.randomUUID()}`);
      void releasePreview(); setError(''); setMapping(next); return true;
    } catch (cause) { setError(message(cause)); return false; }
  }
  async function preparePreview() {
    if (!upload || !parsed) return;
    const current = ++generation.current; setBusy('Preparing exact changes'); setError(''); const controller = new AbortController(); abort.current = controller;
    try {
      await releasePreview(true);
      if (!alive.current || current !== generation.current) return;
      const value = await request<InventoryPreview>(`${base}/preview`, { method: 'POST', body: JSON.stringify({ project_id: projectId, inventory_source_id: sourceId, upload_id: upload.upload_id, expected_revision: revision, format, source_files: sourceFiles, mapping: inventoryMappingForPreview({ ...mapping, conflict_resolutions: choices.filter((item): item is ConflictResolution => item.choice !== '') }) }), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]) });
      if (value.project_id !== projectId || value.inventory_source_id !== sourceId || value.expected_revision !== revision) throw new Error('The preview does not match this system, source and revision.');
      if (alive.current && current === generation.current) { heldPreview.current = value; setPreview(value); setReviewed(false); setResolutionDirty(false); setStep(4); }
      else void write(`${base}/previews/${encodeURIComponent(value.preview_id)}/cancel`).catch(() => {});
    } catch (cause) { if (alive.current && current === generation.current) setError(message(cause)); }
    finally { if (alive.current && current === generation.current) setBusy(''); if (abort.current === controller) abort.current = null; }
  }
  async function commit() {
    if (!preview || resolutionDirty || !reviewed || !preview.can_commit || commitStarted.current) return;
    commitStarted.current = true;
    setBusy('Committing reviewed inventory'); setError('');
    try { const saved = await write<Topology>(`${base}/commit`, { preview_id: preview.preview_id, expected_revision: preview.expected_revision }); heldPreview.current = null; heldUpload.current = null; await onCommitted(saved); onClose(); }
    catch (cause) { if (alive.current) setError(message(cause)); } finally { commitStarted.current = false; if (alive.current) setBusy(''); }
  }
  function order(path: string, delta: number) { invalidateParse(); setSourceFiles(previous => { const next = [...previous]; const index = next.indexOf(path); const target = index + delta; if (index >= 0 && target >= 0 && target < next.length) [next[index], next[target]] = [next[target], next[index]]; return next; }); }
  const resolutionCount = preview?.records.reduce((count, record) => count + (record.resolution_fields?.length ?? 0), 0) ?? 0;
  const source = sources.find(value => value.id === sourceId);
  const parserIds = [...new Set(parsed?.hosts.flatMap(host => host.processes.map(process => process.log_source.parser_id)) ?? [])];
  const ignored = upload?.files.filter(entry => !sourceFiles.includes(entry.path) && entry.role !== 'companion') ?? [];
  const credentials = inventoryCredentialOptions(config.connections ?? [], credentialRefs);
  const labels = inventoryLabels(config, parsed, preview, mapping, credentials, t);
  const subsystemOptions = [...config.subsystems.map(item => ({ id: item.id, name: item.name })), ...Object.entries(mapping.new_subsystem_names ?? {}).map(([id, name]) => ({ id, name }))];
  return <Modal title={t(serverImport ? "Import server JSON" : "Import Ansible inventory files")} onClose={close}><div className="inventory-wizard">
    <div className="inventory-target" aria-label={t("Inventory import target")}><strong>{config.project.name}</strong><span>{t("Revision")} {revision}</span><span>{t("Inventory source:")} <strong>{source?.name ?? t("Choose a source")}</strong></span><details><summary title={t("Show the technical identifiers for this import.")}>{t("Technical details")}</summary><p>{t("System")} <code>{projectId}</code></p>{sourceId && <p>{t("Inventory source:")} <code data-testid="inventory-source-id">{sourceId}</code></p>}</details></div>
    {(serverImport || format === 'server_json') && <section className="inventory-help" aria-label={t("Single server JSON format")}><p>{t("Keep server.id and each service id stable across exports. Select the same inventory source for repeat imports; other servers and omitted services are retained.")}</p><p>{t("Each service becomes a process with one file log source. Supply a parser ID from this system or map it before committing. Credentials and SSH trust are configured separately.")}</p><button title={t("Download a complete single-server JSON example for your export script.")} onClick={downloadServerExample}>{t("Download server JSON example")}</button></section>}
    <ol className="inventory-steps" aria-label={t("Inventory import steps")}>{[t("Source identity"), t("Upload and select"), t("Map inventory"), t("Review and commit")].map((name, index) => <li key={name} aria-current={step === index + 1 ? 'step' : undefined}><span>{index + 1}</span>{name}</li>)}</ol>
    {upload && parsed && step > 2 && <details className="inventory-help"><summary title={t("Show or hide the selected inventory files and their source details.")}>{t("Selected files and provenance:")} {upload.filename}</summary><p>{t("Format:")} {t(formatNames[format])}{t(". Source read order:")} {sourceFiles.join(' → ')}.</p><p>{t("Companion files (")}{parsed.provenance.companion_files.length}): {parsed.provenance.companion_files.join(', ') || t("none supplied")}.</p><p>{t("Ignored files (")}{parsed.provenance.ignored_files.length}): {parsed.provenance.ignored_files.join(', ') || t("none")}.</p></details>}
    {error && <ErrorNotice>{t(error)}</ErrorNotice>}<p className="inventory-status" role="status">{t(busy)}</p>
    {step === 1 && <section aria-label={t("Inventory source identity")}><h3>{t("Keep reimports attached to one source")}</h3><p>{t("Choose the source used for earlier imports even if the filename changed. Different inventories can have the same filename.")}</p><label>{t("Existing inventory source")}<select aria-label={t("Existing inventory source")} value={sourceId} disabled={!!busy} onChange={event => { invalidateUpload(); setFile(null); setSourceId(event.target.value); }}><option value="">{t("Choose a source or create one")}</option>{sources.map(value => <option key={value.id} value={value.id} title={value.id}>{value.name}</option>)}</select></label><div className="inventory-new-source"><label>{t("New inventory source name")}<input maxLength={128} value={sourceName} disabled={!!busy} onChange={event => setSourceName(event.target.value)} placeholder={t("For example, production static hosts")} /></label><button title={t("Create a stable inventory identity for imports and reimports.")} disabled={!!busy || !sourceName.trim()} onClick={() => { void createSource(); }}>{t("Create inventory source")}</button></div><p className="muted">{t("The target system comes from this page URL. Select another system before opening this wizard to import there.")}</p></section>}
    {step === 2 && <section aria-label={t("Inventory file selection")}><h3>{t(serverImport ? "Upload one server JSON file" : "Upload a static file or companion ZIP")}</h3><p>{t(serverImport ? "One file describes one server and its services. Upload limit: up to 10 MiB; deployment limits may be lower." : "Static INI, extensionless hosts, YAML and canonical JSON are supported directly. ZIP companion variables stay relative to the selected inventory root. Upload limit: up to 10 MiB; deployment limits may be lower.")}</p><label>{t(serverImport ? "Server JSON file" : "Inventory file or ZIP")}<input type="file" accept={serverImport ? ".json,application/json" : undefined} disabled={!!busy} onChange={event => { invalidateUpload(); setFile(event.target.files?.[0] ?? null); }} /></label><button title={t("Upload this inventory and list its supported source files.")} disabled={!!busy || !file} onClick={() => { void uploadFile(); }}>{t("Upload and inspect files")}</button>
      {upload && <><label>{t("Inventory format")}<select value={format} disabled={!!busy} onChange={event => { invalidateParse(); setFormat(event.target.value as InventoryFormat); }}>{Object.entries(formatNames).filter(([value]) => !serverImport || value === "server_json").map(([value, name]) => <option value={value} key={value}>{t(name)}</option>)}</select></label><p>{t("Detected:")} <strong>{upload.format ? t(formatNames[upload.format]) : t("ambiguous; choose a format")}</strong> · {upload.files.length} {t("uploaded files ·")} {sourceFiles.length} {t("selected sources ·")} {ignored.length} {t("ignored files")}</p><Warnings warnings={upload.warnings} />{upload.source_candidates.length === 0 && <p className="inventory-warning" role="alert">{t("No supported static source files were found. Scripts, plugins and unsupported files cannot be selected. Upload a static INI, YAML or canonical JSON inventory.")}</p>}
        <fieldset className="inventory-manifest"><legend>{t("Choose static source files in read order")}</legend>{upload.files.map(entry => { const index = sourceFiles.indexOf(entry.path); const candidate = upload.source_candidates.includes(entry.path); return <div className="inventory-file" key={entry.path}><label className="checkbox-label"><input type="checkbox" checked={index >= 0} disabled={!!busy || !candidate} onChange={event => { invalidateParse(); setSourceFiles(previous => event.target.checked ? [...previous, entry.path] : previous.filter(path => path !== entry.path)); }} /><span><code>{entry.path}</code><small>{entry.size} {t("bytes ·")} {entry.format ?? t(entry.role === 'companion' ? 'Companion' : entry.role === 'source' ? 'Source' : 'Ignored')}{!candidate ? entry.role === 'companion' ? t(" · companion variables") : t(" · ignored") : index < 0 ? t(" · ignored until selected") : t(" · source {number}", { number: index + 1 })}</small></span></label>{index >= 0 && <span className="inventory-order"><button title={t("Read this inventory source before the preceding source.")} aria-label={t("Read {path} earlier", { path: entry.path })} disabled={!!busy || index === 0} onClick={() => order(entry.path, -1)}>↑</button><button title={t("Read this inventory source after the following source.")} aria-label={t("Read {path} later", { path: entry.path })} disabled={!!busy || index === sourceFiles.length - 1} onClick={() => order(entry.path, 1)}>↓</button></span>}</div>; })}</fieldset><p className="muted">{t("Selected read order:")} {sourceFiles.length ? sourceFiles.join(' → ') : 'none'}{t(". Unselected source files and unsupported extras are ignored.")}</p></>}
      {!serverImport && <details className="inventory-help"><summary title={t("Show or hide supported inventory formats and conversion guidance.")}>{t("Supported static subset and complex inventories")}</summary><p>{t("Uploaded scripts, plugins, playbooks, Jinja, Vault and shell arguments never run. Resolve unsupported trusted inventories outside this application with")} <code>ansible-inventory -i ./trusted-inventory --list &gt; inventory.resolved.json</code>{t(", inspect for secrets, then upload canonical JSON.")}</p></details>}
    </section>}
    {step === 3 && parsed && <section aria-label={t("Inventory mappings")}><h3>{t("Assign each host to exactly one subsystem")}</h3><p><strong>{parsed.hosts.length} {t("hosts")}</strong> · <strong>{parsed.groups.length} {t("groups")}</strong> · <strong>{parsed.process_count} {t("process definitions found")}</strong>. {parsed.process_count === 0 && t("Host-only import is supported; add processes afterwards.")}</p><Warnings warnings={parsed.warnings} /><Warnings warnings={parsed.conflicts} />{parsed.omitted_variables.length > 0 && <div className="inventory-warning" role="note">{t("Secret fields omitted:")} {parsed.omitted_variables.map(item => `${item.name} (${item.count})`).join(', ')}{t(". Their values are never shown or activated.")}</div>}
      <p className="muted">{t("Choose a subsystem by name, or create one for this import. An explicit host assignment overrides group assignments. Unmapped groups may be kept as tags.")}</p>
      <fieldset className="inventory-group-mapping"><legend>{t("Groups to subsystems")}</legend>{parsed.groups.map(group => <div key={group.name}>
        <SubsystemPicker label={t("Subsystem for group {name}", { name: group.name })} options={subsystemOptions} value={mapping.group_to_subsystem[group.name] ?? ''} disabled={!!busy} fallback={t("No subsystem assignment")} onChange={value => mapField('group_to_subsystem', group.name, value)} onCreate={name => createSubsystem('group_to_subsystem', group.name, name)} />
        <label className="checkbox-label"><input type="checkbox" checked={mapping.tag_only_groups.includes(group.name)} disabled={!!busy} onChange={event => { void releasePreview(); setMapping(previous => ({ ...previous, tag_only_groups: event.target.checked ? [...previous.tag_only_groups, group.name] : previous.tag_only_groups.filter(name => name !== group.name) })); }} />{t("Keep")} {group.name} {t("as a tag")}</label><small>{group.hosts.length} {t("direct hosts · children:")} {group.children.join(', ') || t("none")}</small>
      </div>)}</fieldset>
      <div className="inventory-hosts">{parsed.hosts.map(host => <article className="inventory-host" key={host.alias}>
        <div className="inventory-host-heading"><h4>{inventoryHostName(host)}</h4><code>{host.address}:{host.port}</code><span>{host.user || t("SSH user not supplied")}</span></div>
        <p className="muted">{t("Groups:")} {host.groups.join(', ') || t("ungrouped")} · {host.processes.length} {t("process definitions")}</p>
        <div className="form-grid">
          <SubsystemPicker label={t("Subsystem for host {name}", { name: inventoryHostName(host) })} options={subsystemOptions} value={mapping.host_to_subsystem[host.alias] ?? ''} disabled={!!busy} fallback={typeof host.vars.inspector_subsystem === 'string' ? t("Proposed: {subsystem}", { subsystem: labels.reference('subsystem_id', host.vars.inspector_subsystem) }) : t("Use group mapping")} onChange={value => mapField('host_to_subsystem', host.alias, value)} onCreate={name => createSubsystem('host_to_subsystem', host.alias, name)} />
          <label>{t("Saved SSH credentials")}<select aria-label={t("Credential for host {name}", { name: inventoryHostName(host) })} value={mapping.credential_mapping[host.alias] ?? ''} disabled={!!busy} onChange={event => mapField('credential_mapping', host.alias, event.target.value)}><option value="">{t("Unresolved — configure separately")}</option>{credentials.map(option => <option key={option.id} value={option.id} title={option.id}>{option.name}</option>)}</select></label>
          <label>{t("Jump connection")}<select aria-label={t("Jump connection for host {name}", { name: inventoryHostName(host) })} value={mapping.jump_mapping[host.alias] ?? ''} disabled={!!busy} onChange={event => { void releasePreview(); setMapping(previous => ({ ...previous, jump_mapping: { ...previous.jump_mapping, [host.alias]: event.target.value || null } })); }}><option value="">{t("Direct connection")}</option>{config.connections?.filter(connection => jumpIds.includes(connection.id)).map(connection => <option key={connection.id} value={connection.id} title={connection.id}>{connection.name}</option>)}</select></label>
        </div>
        {host.processes.map(process => <div className="inventory-process" key={process.id}><strong>{process.name}</strong>{process.pcs_resource_name && <span>{t("PCS:")} {process.pcs_resource_name}</span>}{process.pcs_resource_group && <span>{t("PCS resource group")}: {process.pcs_resource_group}</span>}<code>{process.log_source.active_path}</code><span>{t("Parser:")} {labels.reference('parser_id', mapping.parser_mapping[process.log_source.parser_id] ?? process.log_source.parser_id)} · {process.log_source.encoding}</span><details><summary title={t("Show or hide log rotation and archive settings for this process.")}>{t("Log rotations and archive selectors")}</summary><pre>{display(labels.value(process.log_source))}</pre></details><details><summary title={t("Show the technical identifiers for this import.")}>{t("Technical details")}</summary><code>{process.id}</code><pre>{display(process.log_source)}</pre></details></div>)}
        <Warnings warnings={host.warnings} /><details><summary title={t("Show or hide the source of each inventory value for this host.")}>{t("Field provenance for")} {inventoryHostName(host)}</summary><p>{t("Host import key:")} <code>{host.alias}</code></p><pre>{display(host.provenance)}</pre></details>
      </article>)}</div>
      {parserIds.length > 0 && <fieldset className="inventory-parsers"><legend>{t("Resolve parser references inside this system")}</legend>{parserIds.map(id => <div key={id}><label>{t("Imported parser")}<strong>{labels.reference('parser_id', mapping.parser_mapping[id] ?? id)}</strong><select aria-label={t("Map parser for {name}", { name: parsed.hosts.flatMap(host => host.processes).find(process => process.log_source.parser_id === id)?.name ?? t("Imported process") })} value={mapping.parser_mapping[id] ?? ''} disabled={!!busy} onChange={event => mapField('parser_mapping', id, event.target.value)}><option value="">{config.parsers?.find(parser => parser.id === id)?.name ?? t("Choose a parser")}</option>{config.parsers?.map(parser => <option key={parser.id} value={parser.id} title={parser.id}>{parser.name}</option>)}</select></label><details><summary title={t("Show the technical identifiers for this import.")}>{t("Technical details")}</summary><code>{id}</code></details></div>)}</fieldset>}
      <p className="inventory-warning">{t("Imported SSH profiles remain unapproved. Dedicated log-read credentials, host-key trust and target/root approval must be configured separately. Ansible become/sudo and shell routing arguments never grant access.")}</p>
    </section>}
    {step === 4 && preview && <section aria-label={t("Exact inventory change preview")}><h3>{t("Review the stored changes")}</h3>{resolutionCount > 0 && <section className="inventory-resolution-actions" aria-label={t("Resolve manual edits")}><h4>{t("Resolve manual edits")}</h4><p>{t("Choose which value to keep for each conflict. Recalculate the preview before committing.")}</p><div className="form-actions"><button type="button" disabled={!!busy} onClick={() => resolveAll('keep')}>{t("Keep Inspector for all conflicts")}</button><button type="button" disabled={!!busy} onClick={() => resolveAll('import')}>{t("Use dump for all conflicts")}</button></div>{resolutionDirty && <p role="status">{t("Choices changed. Recalculate the preview before committing.")}</p>}</section>}<p>{config.project.name} · {t("Revision")} {preview.expected_revision} {t("· expires")} {formatUtcMicroseconds(preview.expires_us)} UTC</p><details><summary title={t("Show the technical identifiers for this import.")}>{t("Technical details")}</summary><code data-testid="inventory-preview-id">{preview.preview_id}</code></details><p>{t("Descriptions, diagram positions, flows and unrelated processes are preserved. Missing records remain in the system and require a separate lifecycle action.")}</p><Warnings warnings={preview.warnings} /><Warnings warnings={preview.conflicts} /><p className="inventory-counts">{['added', 'changed', 'unchanged', 'conflicting', 'unassigned', 'absent'].map(status => <span key={status}>{preview.records.filter(record => record.status === status).length} {t(status)}</span>)}</p>
      <div className="inventory-diff" data-testid="inventory-diff">{preview.records.map((record, index) => <article key={`${record.kind}:${record.alias}:${record.local_id ?? index}`}><div><strong data-testid="inventory-record-name">{labels.recordName(record)}</strong><span className={`inventory-record-state ${record.status}`}>{t(record.status)}</span></div><p>{t(record.kind === 'subsystem' ? 'Subsystem' : record.kind === 'host' ? 'Server' : 'Process')}</p>{record.message && <p className="inventory-warning">{t(record.message)}</p>}{record.resolution_fields?.map(field => {
        const choice = choices.find(item => item.target_id === record.target_id && item.field === field.field)?.choice ?? field.choice ?? '';
        const leaf = field.field.split('.').at(-1)!;
        const label = t("Resolve {field} for {name}", { field: labels.fieldName(field.field), name: labels.recordName(record) });
        return <div className="inventory-conflict-choice" key={field.field}><strong>{labels.fieldName(field.field)}</strong><div className="inventory-conflict-values"><div><span>{t("Current Inspector setting")}</span><pre>{field.before_present ? display(labels.value(field.before, leaf, true)) : t("Not set")}</pre></div><div><span>{t("Proposed dump setting")}</span><pre>{field.after_present ? display(labels.value(field.after, leaf)) : t("Not set")}</pre></div></div><label>{label}<select aria-label={label} value={choice} disabled={!!busy} onChange={event => changeResolution(record.target_id, field.field, event.target.value)}><option value="">{t("Choose resolution")}</option><option value="keep">{t("Keep Inspector setting")}</option><option value="import">{t("Use dump setting")}</option></select></label></div>;
      })}{record.changes.map(change => <div className="inventory-field-diff" key={change.field}><strong>{labels.fieldName(change.field)}</strong><div><span>{t("Current")}</span><pre>{display(labels.value(change.before, change.field, true))}</pre></div><div><span>{t("Proposed")}</span><pre>{display(labels.value(change.after, change.field))}</pre></div></div>)}<details><summary title={t("Show the technical identifiers and original field values for this change.")}>{t("Technical details")}</summary><pre>{display(record)}</pre></details></article>)}</div>
      {!preview.can_commit && <p className="inventory-warning" role="alert">{t("Resolve the listed conflicts or unassigned hosts, then create a fresh preview.")}</p>}<label className="checkbox-label inventory-confirm"><input type="checkbox" disabled={!!busy || resolutionDirty || !preview.can_commit} checked={reviewed} onChange={event => setReviewed(event.target.checked)} />{t("I reviewed these exact changes for")} {config.project.name}, {t("Revision")} {preview.expected_revision}</label></section>}
    <div className="inventory-actions"><button title={t("Close the wizard and discard its pending upload and preview.")} disabled={commitStarted.current} onClick={close}>{t("Cancel inventory import")}</button>{step > 1 && <button title={t("Return to the previous inventory import step.")} disabled={!!busy} onClick={() => { if (step === 4) { void releasePreview(); setStep(3); } else setStep(step - 1); }}>{t("Back")}</button>}{step === 1 && <button title={t("Choose files for this inventory source.")} className="primary" disabled={!!busy || !sourceId} onClick={() => setStep(2)}>{t("Continue to upload")}</button>}{step === 2 && <button title={t("Parse the selected static sources in the displayed order.")} className="primary" disabled={!!busy || !upload || !sourceFiles.length} onClick={() => { void parse(); }}>{t("Parse selected sources")}</button>}{step === 3 && <button title={t("Review the exact system changes proposed by these mappings.")} className="primary" disabled={!!busy || !parsed} onClick={() => { void preparePreview(); }}>{t("Preview exact changes")}</button>}{step === 4 && resolutionCount > 0 && <button type="button" disabled={!!busy || !resolutionDirty} onClick={() => { void preparePreview(); }}>{t("Recalculate preview")}</button>}{step === 4 && <button title={t("Apply the reviewed inventory changes to this system.")} className="primary" disabled={!!busy || resolutionDirty || !preview?.can_commit || !reviewed} onClick={() => { void commit(); }}>{t("Commit reviewed inventory")}</button>}</div>
  </div></Modal>;
}

function SubsystemPicker({ label, options, value, disabled, fallback, onChange, onCreate }: { label: string; options: InventoryOption[]; value: string; disabled: boolean; fallback: string; onChange: (value: string) => void; onCreate: (name: string) => boolean }) {
  const { t } = useI18n();
  const [creating, setCreating] = useState(false); const [name, setName] = useState('');
  return <div className="inventory-subsystem-picker"><label>{label}<select aria-label={label} value={creating ? '__create__' : value} disabled={disabled} onChange={event => { const next = event.target.value; setCreating(next === '__create__'); if (next !== '__create__') onChange(next); }}><option value="">{fallback}</option>{options.map(option => <option key={option.id} value={option.id} title={option.id}>{option.name}</option>)}<option value="__create__">{t("Create a new subsystem…")}</option></select></label>{creating && <div className="inventory-new-subsystem"><label>{t("New subsystem name")}<input aria-label={t("New subsystem name for {target}", { target: label })} maxLength={256} value={name} disabled={disabled} onChange={event => setName(event.target.value)} /></label><button title={t("Stage this named subsystem for the import preview.")} disabled={disabled || !name.trim()} onClick={() => { if (onCreate(name)) { setCreating(false); setName(''); } }}>{t("Use new subsystem")}</button><p className="muted">{t("The new subsystem is created only when you commit the reviewed import.")}</p></div>}</div>;
}

function Warnings({ warnings }: { warnings: InventoryDiagnostic[] }) {
  const { t } = useI18n(); return warnings?.length ? <ul className="inventory-warnings">{warnings.map((warning, index) => <li key={index}>{warning.message ?? warning.code ?? t("Inventory diagnostic")}{Object.keys(warning).some(key => key !== 'message' && key !== 'code') && <details><summary title={t("Show or hide additional inventory diagnostic information.")}>{t("Diagnostic details")}</summary><pre>{display(warning)}</pre></details>}</li>)}</ul> : null; }
