# System Inspector — Codex implementation package

**9 December 2026 alphabetical logical process checklist - installed at https://localhost:8445:**
Add/Edit logical process lists physical instances alphabetically by process
name, then by hostname. Existing membership and configured order are preserved.
Refresh with **Ctrl+F5**. Frontend-only, no restart or migration.
See [verification](progress/STATUS.md).

**9 December 2026 logical flow endpoint selectors - installed at https://localhost:8445:**
Add/Edit flow lists configured logical processes only, alphabetically with
natural numeric suffix order, from either perspective. Existing flows and
physical interchange are unchanged. Refresh with **Ctrl+F5**.
Frontend-only; no restart or migration. See [verification](progress/STATUS.md).

**9 December 2026 direct log review - installed at https://localhost:8445:**
Personal investigation workspace starts collapsed and minimizes on a new
collection. Completed and partial collections scroll to log review once
initial results are available; expand tools when needed. Refresh with
**Ctrl+F5**. Frontend-only update; no restart or database migration.
See [verification](progress/STATUS.md).

**9 December 2026 source access diagnostics and operator log ordering - installed at https://localhost:8445:**
History/live labels use System names instead of long IDs; inaccessible
configured log sources report host, process and attempted file/pattern.
New records in both operator logs place IDs after human-readable fields.
Existing log files are retained. Refresh with **Ctrl+F5**. No migration;
all durable database data, sessions, state/cache and other services were
preserved. See [verification](progress/STATUS.md).

**9 December 2026 compact process selection and name-only search - installed at https://localhost:8445:**
Log history and Live monitor show checked sources by default; the eye icon
reveals all configured processes. Logical and physical selections are retained
independently when switching perspectives. Process searches match display
names only, not PCS group metadata. Refresh with **Ctrl+F5**. No migration;
all 52 database table digests, sessions, state/cache and other services
were preserved. See [verification](progress/STATUS.md).

**9 December 2026 clean PCS physical process names — installed on https://localhost:8445:**
Schema 0018_process_server_names now permits identical process display names on
different servers. Updated PCS dumps omit the host prefix; reimport using the
same source to review and rename existing instances. Refresh with **Ctrl+F5**.
All 51 non-version tables matched before restart; original sessions/state/cache
and other services were preserved. See [verification](progress/STATUS.md).

**8 December 2026 partial historical retrieval - installed at https://localhost:8445:**
Missing configured log files now produce a process/host/path warning while
available sources continue collecting. Partial coverage is retained when the
collection is reopened. Refresh with **Ctrl+F5**. No migration was needed;
all 52 expected table digests and state/cache were preserved. See
[deployment verification](progress/STATUS.md).

**8 December 2026 operational logs - installed at https://localhost:8445:**
The local `monitor-logs/` folder contains `monitor-app.log` (committed
configuration changes) and `monitor-ssh.log` (SSH/SFTP attempts and results,
including operation reason, file paths and safe error codes). Both survive
runtime replacement and rotate automatically. See the
[operator instructions](deploy/local-mariadb/README.md#host-side-operational-log-files).

**7 December 2026 logical resource-group resizing - installed at https://localhost:8445:**
Administrators can resize group frames using the bottom-right grip or arrow
keys on the focused grip. Sizes save automatically, never clip member cards
and do not move them. No MariaDB migration is required. Refresh with **Ctrl+F5**.
All 52 expected database table digests and state/cache were preserved.
See [deployment verification](progress/STATUS.md).


**7 December 2026 logical topology editing - installed at https://localhost:8445:** Administrators
can drag logical cards in either free or grouped layout and move a full
resource group by its heading. Movement saves automatically and supports
Undo/Redo. Grouped positions remain separate from free-layout coordinates;
Inspectors remain read-only. The matching backend contract accepts optional
grouped coordinates without a MariaDB migration. Refresh with **Ctrl+F5**.
All 52 expected database table digests and retained state/cache were verified.
See [deployment verification](progress/STATUS.md).


**7 December 2026 inventory conflict resolution — installed at https://localhost:8445:** manual
connection/server/process field conflicts now have Keep Inspector / Use dump
choices in the import preview, including bulk choices and a fresh reviewed
preview before commit. Kept settings persist across an unchanged reimport.
Refresh with **Ctrl+F5**, then reopen the inventory wizard. No MariaDB
migration was needed; all 52 expected table digests and state/cache were
preserved. See [inventory guide](docs/10_ANSIBLE_IMPORT.md) and
[deployment verification](progress/STATUS.md).

**7 December 2026 PCS resource groups — installed at https://localhost:8445:** the offline PCS
exporter includes the actual CIB group ID in canonical Ansible process
records. The logical topology can group cards into matching resource group
frames and explorer sections, select their member sources, and retain
manual grouping overrides. Reimport a fresh dump into the same inventory
source to enrich older configurations. Refresh with **Ctrl+F5**. MariaDB
remains at `0017_logical_topology`; all 52 expected table digests, state/cache
and original sessions were preserved. See [PCS export guide](discover/PCS_EXPORT.md)
and [deployment verification](progress/STATUS.md).

**7 December 2026 regular logical layout and flow reversal — installed at https://localhost:8445:**
the logical diagram and details now use the available workspace height even
outside full screen. Add/Edit flow includes **Reverse direction / Odwróć kierunek**
between the endpoints; click Save to commit. Refresh with **Ctrl+F5**.
Frontend-only update, no service restart or migration. See [verification](progress/STATUS.md).

**7 December 2026 logical full-screen fix — installed at https://localhost:8445:**
the logical diagram now fills the browser viewport, including when a clustered
service is selected. Exit full screen restores the details and instance
selection. Refresh with **Ctrl+F5**. Frontend-only update; no restart or
migration. See [verification](progress/STATUS.md).

**7 December 2026 logical topology — installed at https://localhost:8445:**
the default application diagram now documents transfers between logical
processes independently of cluster nodes. The retained physical topology
documents placement and individual log sources. Exact PCS cluster/resource
matches group new instances; manual groups and shared flow metadata remain
revisioned configuration. The backend schema advances to
`0017_logical_topology`. All 48 pre-existing non-version tables remained
intact, and state/cache, original sessions and other services were preserved.
Refresh with **Ctrl+F5**; existing configurations open as a non-destructive
logical preview. Review groups/flows and choose **Save logical topology** to
materialize the new definitions. See [domain contract](docs/03_DOMAIN_AND_CONFIG.md)
and [deployment verification](progress/STATUS.md).

**6 December 2026 topology full-screen update — installed at https://localhost:8445:**
refresh with Ctrl+F5, then choose **Full screen / Pełny ekran** beside Hide details.
Click the same button or press Esc to restore the previous layout. The graph
retains its state, and Fit diagram uses the enlarged canvas. The frontend-only
update retained prior assets and did not restart services or change MariaDB.
See [deployment evidence](progress/STATUS.md).

**6 December 2026 log-root capacity update — installed at https://localhost:8445:**
the connection limit is 40 log roots (previously 20). The installed parser and
both project schemas accept 40 and reject 41. The 300-source synthetic browser
import also passed with 40 distinct roots per connection. The guarded backend-only
deployment preserved all 49 tables, original sessions, state/cache and the
frontend mount; no migration was needed. See [deployment evidence](progress/STATUS.md).

**6 December 2026 PCS cluster update — installed at https://localhost:8445:**
logical PCS service selection, cluster-aware history/live source selection and
explicit inventory log-root proposals are deployed. The synthetic real-API
300-source browser import and logical selection pass. All 49 database tables,
retained state/cache and unrelated services passed the guarded preservation
checks; schema remains `0016_optional_connection`. Refresh with Ctrl+F5.
See [deployment evidence](progress/STATUS.md) and [PCS exporter guide](discover/PCS_EXPORT.md).
**17 November 2026 topology sizing fix — installed at https://localhost:8445:**
the diagram panel is capped at 650 CSS pixels and long explorer trees scroll
independently. Narrow windows and 200% zoom retain reachable controls through
normal page scrolling. Six full-workspace source cases, eleven graph regressions
and four actual-served cases pass. The frontend update required no service
restart or schema change. Refresh existing pages with **Ctrl+F5**.
See [verification and rollback](progress/STATUS.md).

**17 November 2026 deployment to https://localhost:8445:** the current import and
topology updates, zoom-preserving selection and Delete shortcut are installed
with the matching backend. Four actual-served browser cases pass across both
roles and desktop sizes. Schema remains `0016_optional_connection`; consistent
database/state/cache backups and rollback files are retained. Refresh existing
pages with **Ctrl+F5**. See [deployment evidence](progress/STATUS.md).

**17 November 2026 Delete shortcut:** on **https://localhost:8445** and the
**https://localhost:8457** preview, an
Administrator can select one process in the diagram and press **Delete** to
open the existing impact preview and confirmation. Refresh existing pages.
Ordinary cards and scrollable rows are verified, including Cancel and Undo;
text editing and Inspector navigation are unaffected. The 8449 and 8444
installations are unchanged. See [verification](progress/STATUS.md).

**17 November 2026 zoom correction:** **https://localhost:8445** and the
**https://localhost:8457** preview serve the service-selection fix. Refresh the page to keep your current pan and
zoom when clicking processes. Both-role actual-served browser checks pass at
both desktop sizes. See
[verification and scope](progress/STATUS.md).

**17 November 2026 source update:** import mapping/review uses readable names,
imported processes appear immediately in the selected diagram, and servers
with more than five visible processes have an internal scroll pane. Synthetic
79-process browser checks pass at both desktop sizes. A separate synthetic
manual preview is available at **https://localhost:8457**. This follow-up is
also installed on **8445** with its matching named-subsystem backend update. See
[verification and scope](progress/STATUS.md).

**Import server JSON is installed at https://localhost:8445** following the
16 November 2026 deployment authorization. Refresh the page, then choose
**System → Import server JSON** as an Administrator. Generate one file per host
using the [JSON example](examples/server-import/server.example.json) and
[field guide](examples/server-import/README.md). Preview and merge its services
into the selected System, retaining other servers and stable identities on
reimport. The matching backend/frontend update keeps schema
`0016_optional_connection`, accounts, original sessions, configuration,
investigations and cache. See [deployment evidence](progress/STATUS.md).
Existing offline rc3 release archives are unchanged.

**19 October 2026 connection repair:** SSH host-key inspection now succeeds for
`192.168.1.137:2111` and `:2112` from both 8445 and 8449. A leftover release-test
bridge (`192.168.0.0/20`) diverted that traffic away from the VPN; that specific
network was removed. The 8445 cache is preserved in a private Linux volume,
and 8444 is restored with source matching its original image/schema. The 8445
System still needs its own saved passwords and verified host-key approvals.
See [repair evidence and verification](progress/STATUS.md).

The earlier Stage 08 **Help** deployment on **https://localhost:8445** followed
the 19 October 2026 authorization. Its frontend matched the verified rc3 build
and added nine searchable local chapters, preserving the backend, schema
`0016_optional_connection`, accounts, original sessions, configuration,
investigations and cache. The newer server JSON update above includes that Help
and its new import instructions. The 8449 and 8444 installations are unchanged.
Deployment checks are recorded in [status](progress/STATUS.md).

Stage 08 source and an offline release candidate are now available under
`dist/system-inspector-0.1.0-offline-rc3/`. This adds bundled English/Polish
**Help**, real application/proxy/MariaDB archives, verified manifests/checksums,
SBOM/notices, private operator tooling and tested two-system recovery/cold
restart. **The release gate remains open** for native Ubuntu/Rocky and strict
clean-host offline qualification. See [qualification](docs/18_RELEASE_QUALIFICATION.md),
[operator guide](docs/OFFLINE_OPERATIONS.md) and [status](progress/STATUS.md).
Building the candidate did not change retained installations; the subsequent
authorized 8445 frontend update is recorded above.

The earlier backend upgrade was installed at **https://localhost:8445**
following the explicit **“Deploy to 8445”** authorization on 18 October 2026.
Refresh existing pages. It includes the current topology, optional connections,
Remember me, investigation/pin controls, live event presentation, button help
and interrupted-monitor reminder correction. The backed-up upgrade applied
`0015_remember_login` and `0016_optional_connection`, preserving accounts,
settings, configuration, investigations, original sessions and cache. Both-role
installed browser checks pass in English and Polish. The 8449 preview and 8444
installation are unchanged. See [deployment evidence](progress/STATUS.md).
Stage 08 offline-release qualification remains a separate gate. Earlier
deployment entries below describe their original installation dates.

The Live monitor interrupted-session reminder fix is installed at
**https://localhost:8449**. Refresh existing pages, then use **Dismiss** to hide
the old-monitor reminder for this page. The notice now labels the system ID
clearly; starting a monitor remains explicit. Both-role installed browser checks
pass. Backend/schema `0016_optional_connection`, accounts, configuration and
retained investigations/cache are preserved. See [STATUS.md](progress/STATUS.md).

The optional-connection/topology-grid follow-up is installed at
**https://localhost:8449**, with schema `0016_optional_connection`. Refresh existing
pages. Servers can appear on the map without an SSH profile; Add server defaults
to **No connection**, with assignment and removal available as explicit edits.
Topology movement uses an invisible 8-pixel snap grid. The backed-up upgrade
preserves existing configuration, accounts and retained investigations/cache;
8445 and 8444 are unchanged.
See [verification and remaining gates](progress/STATUS.md).

The application includes the real backend, MariaDB migrations, local accounts, persistent appearance, independent system workspaces and the Stage 02 topology/configuration implementation. Administrators edit nested diagrams, documentation, flows and named views, with revision checks, undo/redo and explicit configuration import previews. Inspectors navigate a safe read-only projection. See [setup and scope](backend/README.md), [current verification status](progress/STATUS.md) and [incremental plan](progress/V3_SLICE_PLAN.md). Stage 03 adds the historical parser, safe archives, MariaDB event index and virtualised query/context viewer. Stage 04 adds encrypted passwords, explicit host-key and source/root approval, configured path checks, and bounded direct/single-jump SSH/SFTP historical collection. Stage 05 adds supervised live SFTP capture, scoped WebSockets, independent per-page controls, retained literal refiltering, split/merged panes and explicit recording. Stage 06 adds saved personal analysis, exact correlation traces, annotations, pinned context and previewed sanitized offline bundle exchange. Stage 07 adds the safe static Ansible file/ZIP setup wizard, system-scoped preview/reconciliation and parser draft diagnostics. Its verification is recorded in the status document; release qualification remains Stage 08. The original package description below is retained as the handoff baseline.

Short button hover descriptions are installed at **https://localhost:8449**.
Refresh existing pages, then hover a button for help in the selected UI language.
The frontend-only deployment preserves the backend, schema
`0015_remember_login`, accounts, settings, investigations and cache. Actual-served
browser and preservation checks pass; evidence is under
`verification/button-tooltips-preview/` and [STATUS.md](progress/STATUS.md).

The matching live/log event presentation is installed at **https://localhost:8449**.
Refresh existing pages for compact live rows with separate UTC time, process,
host and log-entry columns in merged and split panes. This frontend-only update
preserves the backend, schema `0015_remember_login`, accounts, configuration and
retained investigations/cache. Installed-browser and preservation checks are
recorded in `verification/live-events-preview/` and [STATUS.md](progress/STATUS.md).

The connection **Copy** action is deployed on the **https://localhost:8449**
preview. Refresh existing pages to load it. Copy in the connection list or edit
screen opens Add connection with the saved details and a fresh stable ID;
choose a unique name before saving. The preview's backend/schema and retained
configuration/investigations are preserved. Deployment checks are recorded in
[STATUS.md](progress/STATUS.md).

The reviewed events-view follow-up is installed at **https://localhost:8445**
with schema `0014_languages`. Refresh existing pages to load it. Accounts,
configuration and cached investigations are preserved; deployment and recovery
evidence is recorded in [STATUS.md](progress/STATUS.md).

The collection form takes its own UTC range before collection starts. **Filters**
in the events table changes only the display of retained logs; its date range
and process choices stay independent of the next collection's settings.
Clicking rows marks up to 100 entries; **Pin** saves them as one personal
investigation row with a description and **View** button. The popup groups logs
by process and offers **Save**, **Cancel** and **Modify**. Modify restores the
selection in the table; pressing **Pin** then offers an update or a new pin.
Pins retain the selected text/provenance after source
expiry and participate in previewed, redacted offline bundles. Group metadata
uses existing MariaDB analysis JSON; no new DDL is required. **Rows** and
**Viewport** appear at the right of the results footer, and process choices use
`server name: process name` with immutable IDs on hover. Preview rollout and
verification are tracked separately in [STATUS.md](progress/STATUS.md).

The pin editing and separate collection/display range follow-up is now deployed
at **https://localhost:8449**. Refresh existing pages. Accounts, configuration,
saved investigations and log cache are preserved; schema remains
`0015_remember_login`. The 8445 installation is unchanged. Backup, rollback and
actual-served browser checks are recorded in [STATUS.md](progress/STATUS.md).

The 18 October topology/login source follow-up adds frame **+** actions for
servers/processes, connection-root-based log-path suggestions, and opt-in
30-day **Remember me** authentication. It requires additive migration
`0015_remember_login`. Isolated API, migration and browser checks pass; this
follow-up is now available on the **8449 preview**, with its matching frontend,
backend and migrated schema. **Remember me** is visible on login; checked logins
last 30 days. The installed 8445 backend retains schema `0014_languages`.
See the latest entry
in [STATUS.md](progress/STATUS.md).

The separate-process-pane preview is updated at **https://localhost:8449**.
It includes **Show process** checkboxes beside Result layout in both layouts,
an always-visible Pane arrangement control (disabled in Merged), page size
below the results, and independent process pagination. The latest preview adds
the Filters dialog and described groups of pinned log rows. Its current backend
uses schema `0015_remember_login`; cached investigations are preserved.
Refresh to load it.

Stage 07 with the language follow-up is installed locally at
**https://localhost:8445**, with schema `0014_languages`, following the separate
deployment authorization on 18 October
2026. The backed-up upgrade preserved existing accounts, systems, security
settings and cached investigations. Inventory import/reimport and parser-draft
diagnostics are available alongside the Stage 06 investigation tools. See the
dated deployment entry in [STATUS.md](progress/STATUS.md). This local upgrade
does not complete Stage 08 offline-release qualification.

Personal appearance and language are under the logged-in user menu →
Preferences; Settings is Administrator-only. The earlier Preferences frontend
overlay is now included in the matching language package. Its original backend,
overlay and pre-migration recovery material remain available for rollback.

The language follow-up is deployed on 8445: English and Polish are bundled
offline. Administrators choose **Settings → Application default language**;
each user chooses **user menu → Preferences → Language**, including Application
default. Preferences persist in MariaDB and apply across that account's windows
without resetting investigations. The signed-out screen follows the shared
default. The authorized deployment applied `0014_languages`, installed the
matching backend/frontend, and passed actual installed-browser and preservation
checks. Refresh existing pages to load it. See the dated deployment entry in
[STATUS.md](progress/STATUS.md).

The timestamp/events-table UI follow-up is also installed on **8445** following
the separate **“Deploy”** authorization on 18 October 2026. Refresh to load UTC
timestamps in `YYYY-MM-DD HH:mm:ss` format, compact rows with context eyes,
optional columns and full-screen results. It uses a read-only frontend overlay;
the existing language backend, schema `0014_languages`, accounts, settings and
cached investigations are preserved. Previous frontend assets remain available
and the exact Compose rollback is retained under `.secrets/events-table-install`.

**Package version 3.0 · 17 October 2026**

A complete revised specification, reference-asset, configuration/deployment-template and synthetic-test package—not an implemented application, migration run or installer. No production credentials, populated database, dependencies or prebuilt images are included. The specified Linux-hosted web app works without runtime Internet access and reaches approved Linux hosts/jump hosts over LAN/VPN; Windows browsers are clients.

## This iteration

**Native Ansible inventory-file import** is now an explicit system-setup workflow: direct static INI/extensionless hosts files, YAML/YML, uploaded ZIP bundles with inventory-relative group_vars/host_vars, and canonical JSON. It includes target-system selection, group/subsystem and optional process/log mapping, safe preview and idempotent reconciliation. Ansible/plugin/script execution is forbidden. Ordinary supported static files require no Ansible installation or manual JSON conversion; complex unsupported semantics have a documented trusted canonical fallback. See [inventory import](docs/10_ANSIBLE_IMPORT.md).

**Several system configurations share one deployment and MariaDB database.** The same account can open System A in one browser window and System B in another and monitor both concurrently. Each page has its own selected system, process set, filters, pane/scroll state and live sessions. The system is encoded in the page URL; it is not a shared account “current system.” Browser close/stop/filter changes affect only the relevant workspace, while account logout/revocation intentionally affects all of that account's sessions. See [multiple systems and workspaces](docs/16_MULTI_SYSTEM_WORKSPACES.md).

The existing Project entity represents a System; keep `project_id` as the technical identifier. Do not create a second incompatible model or a separate backend/database per system. End-to-end scope checks cover HTTP, WebSockets, MariaDB foreign keys, SSH pools, caches, imports, investigations and downloads. A system-selector UI alone does not meet the requirement.

There are **56 numbered requirements and 120 future application acceptance targets**. These are implementation obligations, not passed application tests. Actual package verification is recorded in [VERIFICATION.md](VERIFICATION.md). [CHANGELOG.md](CHANGELOG.md) describes v3 and the retained history.

## Start or upgrade

For a **fresh build**, open the extracted directory as the Codex workspace and submit [CODEX_START_PROMPT.md](CODEX_START_PROMPT.md). It authorizes Stage 00 and Stage 01 only; proceed through the numbered prompts after each review gate.

For **existing v1/v2 code**, merge this package deliberately and submit [CODEX_UPGRADE_PROMPT.md](CODEX_UPGRADE_PROMPT.md). Read [the v3 upgrade guide](docs/17_UPGRADING_TO_V3.md); document 15 retains conditional v1 MariaDB/role/theme prerequisites. Never overwrite source, secrets, real progress or data merely by extracting the package over a repository. Repository guidance remains in `AGENTS.md` [S01 in SOURCES].

## Preserved architecture and functionality

| Layer | Decision |
|---|---|
| Browser | React/TypeScript/Vite, React Flow, TanStack Virtual; Cool Slate light and Graphite Dusk dark themes |
| Backend | Python 3.13, FastAPI/Pydantic/AsyncSSH, one ASGI worker and supervised bounded tasks |
| Authentication | Local Administrator/Inspector accounts; application-wide roles; per-resource ownership and explicit project/workspace scope |
| SSH | Agentless read-only SFTP, password authentication, strict host keys, direct or one jump hop; no terminal/sudo |
| Persistence | One MariaDB database, SQLAlchemy asyncio/asyncmy and Alembic; scoped raw-file cache on server disk |
| Deployment | App + HTTPS proxy + MariaDB images; Docker Compose plus required-to-test Rocky Podman/systemd path; configured DB endpoint |
| Verification target | Actual unit/API/MariaDB/SSH/browser tests, including two pages in one browser context and offline release checks |

Original functionality remains: subsystem → physical server → process diagrams, data transfers, click-through documentation, search, UI/config editing, historical UTC `[from,to)` queries, plain/ZIP/TAR.GZ logs, split/merged live viewers, literal include/exclude filters with viewport-sized matching history, saved investigations, correlation searches, notes/bookmarks/context, provenance/coverage, redacted bundles and parser/access tests. No runtime cloud/AI/telemetry/CDN dependency, remote agent or automatic process-health monitoring is added.

## Themes, roles and database remain unchanged in purpose

The two original references remain byte-for-byte unchanged: [Light — Cool Slate](assets/themes/light-cool-slate.png) and [Dark — Graphite Dusk](assets/themes/dark-graphite-dusk.png), with shared [tokens](assets/themes/tokens.json) and [CSS](assets/themes/tokens.css). Theme changes cannot reset live sessions. Working branding is configurable System Inspector; English is the initial UI language. Mockup green badges are not health telemetry.

Both roles change their own theme through the logged-in user menu → Preferences.
Administrator-only Settings contains the shared default for new accounts, the
signed-out screen and accounts following Application default.

Administrators manage all shared system definitions/settings, users, credentials/trust and inventory imports. Inspectors select systems and inspect approved topology/logs but cannot change shared configuration. Both roles keep their own investigations, notes/bookmarks and appearance. These remain global roles across systems, not new per-system ACLs or a multi-tenant isolation claim. Private ownership still applies. [Full role rules](docs/13_ROLES_AND_AUTHORIZATION.md).

[Deployment configuration](examples/deployment-policy.example.yaml) explicitly specifies MariaDB host/port/name/user/password-file/TLS/pool/timeouts. All systems use that endpoint; system selection never switches databases. The [MariaDB Docker templates](examples/deployment/README.md), persistent volume, separated runtime/migration credentials, offline image workflow and [existing verified-TLS endpoint example](examples/application.external-db.example.yaml) remain included. Actual application/container startup is still Codex implementation/testing work.

## Capacity and backward compatibility

Baseline **per system**: 10–20 hosts, 30–60 configured processes, at most ten per host and 10–20 MB per investigation. Test two systems/windows with up to five low-rate live sources each, ten total, on one 16 GB server. New default ceilings are 5 subscriptions/workspace, 10/system, 10/user and 10/deployment. Limits are bounded and enforced atomically; a rejected start must not evict an established monitor. Existing custom deployment limits are preserved and incompatibilities reported explicitly.

Single-system project YAML/JSON interchange remains **schema 2.0**, retaining v1 previewed conversion. Existing project IDs become the system IDs; event IDs remain unchanged and are addressed as `(project_id,event_id)`. New workspace-scoped live requests and WebSocket protocol 2 require coordinated frontend/backend changes. The upgrade guide covers actual data migration only when real code/data exists, with no arbitrary default-system backfill or production changes authorized here.

## Package map

| Location | Contents |
|---|---|
| `AGENTS.md`, `CODEX_*_PROMPT.md`, `prompts/` | Current fresh/upgrade workflows and nine staged gates |
| `docs/01`–`docs/14` | Updated requirements, architecture, domain/engine/API/UI/security, plan/tests, Ansible, deployment, roles and MariaDB |
| `docs/15`, `docs/16`, `docs/17` | Conditional v1 prerequisites; multi-system/workspace contract; incremental v3 upgrade |
| `contracts/` | Original compatible schemas plus scoped workspaces, inventory preview/commit, live envelopes and scope policy |
| `examples/systems/` | Two complete configs with intentionally repeated internal IDs/addresses and safe workspace examples |
| `examples/ansible/` | Direct files, optional process extension, companion variable tree and equivalent inventory ZIP |
| `examples/deployment/` | Retained MariaDB/app/proxy templates, initialization and protected secret generation |
| `assets/themes/` | Unchanged references and existing semantic theme tokens; no bundled font files |
| `fixtures/`, `tests/package/`, `tools/` | Original fixed log oracle plus collision data and package-only scope/inventory/budget checks |
| `VERIFICATION.md`, `verification/` | Actual package check results; runtime checks explicitly unexecuted |
| `progress/` | Initial templates only; preserve real implementation history on upgrade |

## Verify this handoff

```sh
python -m unittest discover -s tests/package -v
python tools/validate_package.py
python tools/validate_schemas.py
python tools/validate_deployment_examples.py
```

Use `python tools/validate_package.py --verify-handoff` before changing any delivered file to verify hashes. Omit the hash flag after Codex edits the repository. The JSON Schema/YAML and inventory-example checks need locally available `jsonschema`/`PyYAML`; nothing downloads them. Read [tooling scope](tools/README.md).

Passing these commands proves package consistency and the tested synthetic oracles only. It does **not** prove production authorization, MariaDB/FK migration behaviour, multi-window browser isolation, live SSH performance, real inventory import/commit or offline deployment. Those are explicit stage/release gates.

## PCS cluster log source configuration

The [PCS Docker exporter guide](discover/PCS_EXPORT.md) describes a standalone
operator workflow for local node logs. A reviewed eligible-node manifest and
replicated application logging configuration produce canonical inventory JSON.
Normal migration does not require a new import. The new topology PCS logical
service list opens the existing multi-source historical/live workflows; it
does not report active placement. Source changes only, no deployment.
