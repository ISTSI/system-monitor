# PCS Docker log inventory (local storage)

This is an administrator-operated, offline conversion tool for the
`ocf:heartbeat:docker` configuration format. It does not execute commands,
contact the cluster, use Docker, run as a service or install anything on a
target. The application remains read-only SFTP. This is the first incremental
PCS support slice; it reuses the existing project schema and canonical
Ansible inventory import.

## Prepare once per cluster

1. In an existing authorized administrative session, save the CIB XML using
   `pcs cluster cib <private-file.xml>` (PCS 0.11.9).
   Use the cluster's own constraint configuration and operational knowledge
   to confirm which nodes can host each service. Review **all** Docker
   resources, including stopped resources. Do not run this through the
   System Inspector SSH account.
2. Create a private local copy of the relevant application configuration
   directory (for example, the contents of `/opt/mc/etc`). Alternatively run
   the converter locally on an authorized node with that exact read-only
   configuration root as the snapshot. The CIB and application configuration
   can contain secrets; keep them on the administrative side, do not upload
   these raw files to System Inspector or share them with the agent.
3. Generate the placement draft with `python3 export_pcs_inventory.py --cib ./private-cib.xml --template demo --output ./placement.json` (replace demo with your stable cluster ID). The draft lists only Docker resource IDs and cluster nodes, with unresolved placement and account fields; it is not importable until reviewed. Alternatively copy [pcs-placement.example.json](pcs-placement.example.json) to a new
   local file. Set a stable, distinct cluster ID and a stable ID for each
   physical host. Use exact CIB node names as keys, approved SSH addresses,
   dedicated log-reader account names and proposed subsystem IDs. Leave
   `"nodes": null` for automatic static placement. An explicit list
   overrides it; `"nodes": []` excludes the resource. Use exact CIB node
   keys (including their domain suffixes). An optional resource, group or
   top-level `default_parser_id` reference overrides the default
   placeholder parser-review.
4. Review the conversion results against the actual cluster configuration.
   The generic resolver defaults to all members of an opt-out cluster
   and excludes simple direct resource/group -INFINITY node bans,
   including resource-discovery=never. Positive finite direct colocation
   scores are preferences rather than hard restrictions.
   Preferences, including positive INFINITY, do not restrict failover
   candidates. Complex or ambiguous placement retains possible historical
   sources (preserving independently understood direct bans) and records
   uncertainty in the review report. It does not claim confirmed eligibility.
   The converter does not run the Pacemaker scheduler or consult current
   status. Normal migration does not change the configured log-source set.

The supported logging convention is a sole literal absolute .conf path,
literal `-c /path/file.conf` or `--config=/path/file.conf` in the resource's
`run_cmd`, explicit Docker bind mounts (including compact `-v/path:dest`)
in `run_opts`, and one `file:<level>:<absolute-container-log-path>`
entry in the INI `[logging]` section's `type` value. Non-file destinations
such as syslog do not become processes. The converter maps both config and
log paths from container to host, including nonidentical bind paths.

Example configuration (synthetic):

```ini
[logging]
type=file:debug:/var/log/mc/receiver/vmail.log,syslog:info:local1
```

Explicit `rotated_patterns`, `archives` (path_pattern/member_patterns), and
`encoding` fields may be supplied in a resource's manifest record; paths
are host paths. Defaults are empty rotations/archives and UTF-8. Do not
guess rotation formats or assume a container's TZ environment proves UTC.
Select an existing timestamp parser suitable for actual application logs.

## Convert and import

Requires Python 3.9+ standard library (tested here with the project's
Python 3.13 environment). No dependencies or network are needed.

```bash
python3 export_pcs_inventory.py \
  --cib ./private-cib.xml \
  --manifest ./placement.json \
  --snapshot /path/to/private-config-copy \
  --config-root /opt/mc/etc \
  --log-root /var/log/mc \
  --output ./cluster-inventory.json
```

The snapshot path corresponds directly to the contents of the configured
host-side config root, not the entire filesystem. The output must be a
new file. Unsupported, ambiguous or inaccessible resource configuration
produces a sanitized review entry; the remaining verified log mappings
are exported. Invalid global input or exceeded limits still fail. No broad directory or
log scan, command execution, remote calls, or guessed source paths.
Named volumes, other logging formats and unsupported mount/attribute
syntax require explicit exclusion until supported or manual configuration
through the application's usual process editor. Multiple file destinations
are rejected instead of manufacturing multiple services.

In System Inspector as Administrator:

1. Select the intended System; choose **Import Ansible inventory files**.
2. Create or reuse a named inventory source for this cluster and upload
   the generated canonical JSON. Do not switch to the single-server JSON
   import format.
3. Review subsystem mapping, retain the **pcs-cluster-<cluster-id>**
   group as a server tag, map the parser references, and preview/commit.
   Configure the approved log-read connections, credentials and verified
   SSH host keys for every included node via the ordinary access workflow.
4. Open **Logical topology**. Each logical process is scoped to the
   selected System, cluster tag and exact PCS resource name. Its configured
   physical sources are listed by host. The exporter also writes
   `pcs_resource_group` for each resource from its actual CIB parent group,
   independently of any placement defaults. The grouped logical diagram and
   explorer show these resource groups. The **Select resource group** control
   selects all their logical members; history/live expand to physical sources
   subject to the existing limits.

For example, the canonical `inspector_processes` record for each eligible
node can contain:

```json
{
  "id": "lipswriter-imsmob-2",
  "name": "node-a: lipswriter-imsmob-2",
  "pcs_resource_name": "lipswriter-imsmob-2",
  "pcs_resource_group": "mc-store-2",
  "log_source": {
    "active_path": "/var/log/mc/lipswriter-imsmob-2.log",
    "parser_id": "parser-review",
    "encoding": "utf-8",
    "rotated_patterns": [],
    "archives": [],
    "allow_symlink": false
  }
}
```

An explicit null group describes a standalone PCS resource. Earlier dumps
without the field cannot establish the group from the resource name alone;
regenerate the canonical dump from the operator-provided CIB and reimport
into the **same inventory source**. This adds the metadata without replacing
existing instance IDs or flows. Administrators may set a manual display group
or explicitly leave a logical process ungrouped; reimport retains that
choice. PCS group membership does not create a data-transfer relationship.

The physical topology, event/source IDs, original log positions, per-node
coverage, parser/approval checks and existing physical-source limits
remain authoritative. A logical selection submits the same physical
process IDs as a manual multi-selection. Logs on different hosts are not
deduplicated by text. A node without a log yet is not evidence of an
application failure; the existing live collector retries missing paths.
An unavailable source is not complete historical coverage. There is no
automatic PCS status polling or active-node badge. Both roles may
investigate the configured sources but only Administrators may import/edit.

## Lifecycle and limitations

- Keep cluster tag, source identity, host IDs, and resource IDs stable.
  A runtime move changes none of them. A service on node A and node B is
  one logical UI entry backed by two physical process records.
- A genuine configuration change requires a new reviewed export. Existing
  reconciliation retains absent hosts/processes and manual configuration;
  old node sources can still contain valuable historical logs. Separately
  review removal of an obsolete source if desired; never assume omission
  deletes it or that every configured source is still an eligible node.
- Existing standalone server imports remain supported. Prior imports may
  have different identities: review and reconcile duplicates manually
  rather than overwriting unrelated existing records. A host with
  multiple cluster tags is excluded from the logical view as ambiguous.
- This implementation targets local independent log storage and one
  configured resource log per node, with replicated config. Shared
  storage, multiple independently configured replicas on one node,
  automatic constraint evaluation, and real cluster integration have not
  been qualified.

### Troubleshooting template generation

Run the exporter in the directory containing the CIB, or pass its explicit
path. Check the filename, readability and size without printing the XML:

```bash
pwd
ls -l private-cib.xml placement.json
test -r private-cib.xml && wc -c < private-cib.xml
```

The converter reports missing/unreadable CIB files, invalid UTF-8/XML
(with line and column, not raw content), and output/destination errors
separately. If a placement file already exists, choose a new output
filename; the tool intentionally never overwrites reviewed manifests.
Do not change ownership or open permissions on the CIB just to make it
readable; use the authorized account that exported it.

If conversion reports an invalid SSH connection field, check every entry
under `nodes` in the placement manifest, including members on which no
test service is configured. The generated template intentionally leaves
`user` empty; replace it with the dedicated log-reader username (not the
administrator performing the export). Use the literal SSH hostname/IP in
`address` and a separate numeric `port` if necessary. Never include a password.

## Group-level placement defaults

If the administrator confirms that the whole PCS group can run on every
cluster node, add a top-level rule to the existing placement manifest:

```json
"group_defaults": {
  "mc-export": {
    "nodes": "all",
    "parser_id": "parser-review"
  }
}
```

The rule applies only to actual Docker primitives inside that CIB group.
It overrides automatic placement for resource `nodes: null` and supplies blank parser references;
explicit per-resource node lists (including the exclusion `[]`) and
nonblank parser IDs win. A group may also specify an explicit host list
rather than `"all"`. The parser-review ID is a placeholder that must be
mapped to a suitable configured parser on import; set different per-resource
parser IDs where actual timestamp formats differ. A group default is an
operator assumption, not a computed authorization or PCS scheduler decision.

To test just that group, add `--only-group mc-export` to the conversion
command. Other resources are intentionally outside this export's scope.
Without that option all Docker resources listed in the manifest are
considered using explicit overrides or automatic placement.
An existing manifest can be reused; use a fresh CIB on genuine configuration changes.

For an application using a different logging format, an administrator can
add a verified literal host-side `"active_path": "/var/log/mc/example/app.log"`
to its resource entry. This explicit override skips automatic configuration
parsing for that resource and must remain inside the approved log root.
Do not use an inferred filename, directory, wildcard, environment variable,
or a container-only path. Runtime SSH access still requires the usual
approvals. Unsupported automatic log mapping is not silently guessed.

Conversion reports all selected resource-level problems together in a
review sidecar without including raw configuration data. Default exports
retain successfully mapped sources; the `--strict` option retains the old
all-or-nothing resource review behavior.

## Automatic placement (generic default)

Precedence is explicit resource node list (including exclusion), explicit
group node rule, then the CIB-based automatic resolver. Blank parser
references default to parser-review automatically; optionally set
`default_parser_id` to a specific reference. Verify and map
each parser against real log timestamps before collecting.

For example, leave these fields as they were in the generated manifest:

```json
"burn-iso-rimage221": {
  "nodes": null,
  "parser_id": ""
}
```

No special group rule is required for an unconstrained Docker resource, in
a group or standalone. Remove any old group override if you want the
resolver to use CIB constraints for that group. A finite or positive
INFINITY location score is a preference in an ordinary symmetric
(opt-out) cluster; a simple static -INFINITY node constraint on the
resource or its group is a hard exclusion. This follows the
[Pacemaker location constraint semantics in the RHEL 9 guide](https://docs.redhat.com/en/documentation/red_hat_enterprise_linux/9/html/configuring_and_managing_high_availability_clusters/assembly_determining-which-node-a-resource-runs-on-configuring-and-managing-high-availability-clusters).

Conservative review cases include opt-in/asymmetric clusters, rules,
resource sets, relevant colocation and ticket constraints, hard
constraints on sibling group members, nonstandard group colocation,
exclusive or other unsupported discovery restrictions, temporary/move constraints, complex wrappers,
combined prohibitive numeric scores and all-node bans. Patterns, tags
and unrecognized constraint references that cannot be scoped may require
an uncertain-placement warning for all automatic selections. Ordinary order constraints alone do
not restrict node placement. No runtime placement, node availability or
current log contents are used. This is a static subset and not a
Pacemaker scheduler or a guarantee that a service can start on a
particular node. For historic logs on previously eligible nodes, keep
an explicit approved node list if the current constraint set has changed.

Complex cases retain all cluster members as possible historical sources
when no independent direct bans can be determined; otherwise the known
hard bans remain effective in the default mode.
Review the sidecar and override or exclude where desired. Use --strict
to require a static or explicit placement and a parser reference.
The output retains separate source identities and all existing application
access checks.

## Review output and partial export

With `--output cluster-inventory.json`, the default conversion produces
two new files:

- `cluster-inventory.json`: canonical inventory containing all cluster
  hosts and successfully resolved log sources; use this in the existing
  import wizard.
- `cluster-inventory.review.json`: local report with per-resource status,
  candidate node names, placement provenance, parser reference, errors
  and warnings. Inspect it before importing, particularly the
  uncertain_all_members entries. Do not upload it as an inventory.

The report identifies partial inventories explicitly. Resource-level
logging configuration errors do not block other resources; no invented
paths, timestamps or service records are emitted. If no log sources can
be resolved, the output is explicitly host-only. Global input failures
and source/byte ceilings remain fatal; neither output overwrites an
existing file. A candidate node is not approved access or proof that PCS
can run the resource on that node.

For missing paths, inspect the unresolved report entries:

```bash
jq -r '.resources[] | select(.status == "unresolved") | [.resource_id, .reason] | @tsv' cluster-inventory.review.json
```

Confirm the application's actual logging settings, then supply the
verified literal host-side active_path or add support for the observed
format. Re-run with a new output filename, reusing the same source
identity for later import.

## Gathering log-path evidence from real deployments

The exporter reads only logging-related declarations in application
configuration, not the entire file as strict INI. Repeated keys and
unrelated application syntax no longer prevent finding a single literal
logging destination. Supported declarations include the original
`[logging] type=file:level:/absolute/path` convention, literal logging
filename keys, common Log4j 1/2 property and XML file appenders, Logback
XML file entries and explicit CUPS/OpenLDAP/MariaDB log directives.
MariaDB --defaults-extra-file and OpenLDAP -f can locate their config.
No includes, scripts, variable substitutions, Java startup commands,
remote paths or XML entities are evaluated. Multiple conflicting paths
remain unresolved.

If the configuration is unreadable or no supported file declaration is
found, the default conversion checks exact file metadata under the
configured log bind mounts using the resource ID and config filename
stem as candidate basenames. It considers only literal .log names
or explicitly mounted .log files, plus the conventional CUPS error_log.
Exact matching does not enumerate directories or read file contents,
does not follow symlinks, and requires one unique
regular file. Ambiguous matches and same-host matches claimed by
different services are not imported as inferred sources. The review
report marks these `existing_exact_name_candidate` and asks the operator
to verify association before importing; these are not claims of
configured destinations. Explicit contradictory declarations are never
overridden by name matching.

The default log metadata root is the live local `--log-root` directory.
To examine a private offline mirror, pass `--log-snapshot /path/to/mirror`.
Use `--no-name-fallback` to disable local filename/dedicated-mount
proposals, or `--strict` for explicit configuration only. Nothing changes host permissions; if an authorized
account cannot access either the configuration or the log metadata,
that resource stays unresolved. The local review includes the actual
mapped config path, application family and log mount roots for unresolved
resources when derivable from the CIB.

### Combine evidence gathered on multiple nodes

Run the exporter using the same private CIB configuration/manifest on
each authorized node (choose distinct filenames). Only transfer the
sanitized inventory/review output, not application configs or logs.
A later conversion can incorporate successful path evidence from the
other nodes with repeatable `--reuse-review` options:

```bash
python3 export_pcs_inventory.py \
  --cib private-cib.xml --manifest placement.json \
  --snapshot /opt/mc/etc --log-snapshot /var/log/mc \
  --reuse-review node-a.review.json \
  --reuse-review node-b.review.json \
  --output cluster-inventory-merged.json
```

Reports include a configuration fingerprint (excluding runtime status).
Only reports from the same cluster and identical CIB configuration are
accepted. Paths must still match the resource's configured bind mounts
and approved log root. Conflicting prior/local candidates require review;
a current explicit configuration declaration wins, with a conflict
warning. Reused paths are labelled `reused_review_evidence` and require
operator review. Older reports without the new fingerprint/provenance
cannot be reused. No SSH, privileged commands or remote writes occur.

For a resource with **no identifiable configuration argument**, a further
limited metadata fallback may examine its single exclusive Docker log
directory if no exact-name match was found. Exclusivity is checked against
all Docker resources in the CIB, including overlapping parent/child mounts.
The log root itself and shared mounts are never enumerated. Up to 256 direct
entries are checked; no recursion, file reads, symlinks, archives or obvious
rotations. Exactly one plain .log file is required. The report marks
`dedicated_mount_candidate`; ambiguous directories require a verified
active_path. CUPS additionally checks the documented error_log convention
(see [CUPS log types](https://openprinting.github.io/cups/doc/man-cupsd-logs.html)),
without importing access_log and page_log as separate services. Existing
same-host candidate collision checks apply to all inferred paths.

Resources without any explicit supported file-log bind are reported as
such. Docker daemon internal files, logging sockets, stdout/journal and
unapproved mounts are not added as a workaround.

## Large PCS inventories

The generated canonical host variables now include
`inspector_log_roots: ["/var/log/mc"]` (or the explicit --log-root).
This is the operator-selected confined root proposal, not a grant of
access. The updated importer validates coverage, rejects unused or
unsafe roots, and enforces the 40-root connection limit. An
existing successfully generated v4 inventory can be adapted without
another cluster export:

```bash
jq '._meta.hostvars |= with_entries(.value.inspector_log_roots = ["/var/log/mc"])' cluster-inventory-v4.json > cluster-inventory-import.json
```

Use a new output filename and inspect the proposal in the normal
Administrator import preview. This requires the updated application
source; the older deployed importer does not understand the extension.

### Physical process names

The PCS exporter uses the exact resource ID as the physical process display
name on every configured node. No host alias is prepended. Names are unique
within the owning server (Unicode casefold); other servers may have the same
name. The host is still recorded separately. Reuse the original inventory
source, unchanged cluster/host/resource IDs, and preview the reimport to
rename previously exported prefixed instances without replacing them.
Existing manual names follow normal conflict reconciliation. Historical
event/name snapshots are never rewritten. The new application schema
`0018_process_server_names` is required before importing duplicate physical
names; earlier installed builds may reject them.
