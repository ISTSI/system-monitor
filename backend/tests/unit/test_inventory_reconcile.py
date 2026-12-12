"""Pure import reconciliation edges; database authorization uses MariaDB tests."""

import copy
import json
from pathlib import Path

import pytest

from inspector.errors import DomainError
from inspector.inventory import identity, reconcile
from inspector.inventory_parser import parse_inventory
from inspector.persistence.inventory_models import InventoryHostMapping, InventoryProcessMapping
from inspector.project_config import empty_project

ROOT = Path(__file__).resolve().parents[3]
SOURCE = "inventory-source"


def mapping(**changes):
    return (
        dict(
            group_to_subsystem={"application": "subsystem-app"},
            host_to_subsystem={},
            tag_only_groups=[],
            credential_mapping={},
            jump_mapping={},
            parser_mapping={},
            preserve_existing_documentation=True,
            preserve_existing_layout=True,
            delete_missing_hosts=False,
        )
        | changes
    )


def config():
    value = empty_project("system-a", "System A", "", 1)
    sample = json.loads((ROOT / "examples/project.example.json").read_text(encoding="utf-8"))
    value["parsers"] = sample["parsers"]
    return value


def parsed(*, processes=False, address="192.0.2.10", subsystem=None):
    variables = {"ansible_host": address, "ansible_user": "reader"}
    if subsystem is not None:
        variables["inspector_subsystem"] = subsystem
    if processes:
        sample = json.loads((ROOT / "examples/project.example.json").read_text(encoding="utf-8"))
        source = copy.deepcopy(sample["processes"][0]["log_source"])
        variables["inspector_processes"] = [
            {"id": "app-local", "name": "Application", "log_source": source}
        ]
    return parse_inventory(
        "inventory.yaml",
        json.dumps({"application": {"hosts": {"node": variables}}}).encode(),
        "yaml",
    )


def merge(value, normalized, selected=None, hosts=(), processes=(), credentials=()):
    return reconcile(
        value,
        normalized,
        SOURCE,
        selected or mapping(),
        list(hosts),
        list(processes),
        set(credentials),
    )


def rows(document):
    hosts = [
        InventoryHostMapping(project_id="system-a", source_id=SOURCE, **item)
        for item in document["host_baselines"]
    ]
    processes = [
        InventoryProcessMapping(project_id="system-a", source_id=SOURCE, **item)
        for item in document["process_baselines"]
    ]
    return hosts, processes


def test_manual_connection_conflicts_resolve_per_field_and_keep_is_persistent():
    normalized = parsed(processes=True)
    first = merge(config(), normalized)
    current = copy.deepcopy(first["config"])
    connection = current["connections"][0]
    connection.update(port=2222, username="operator-read")
    hosts, processes = rows(first)
    incoming = parsed(processes=True, address="192.0.2.20")
    blocked = merge(current, incoming, hosts=hosts, processes=processes)
    assert not blocked["can_commit"]
    host = next(r for r in blocked["records"] if r["kind"] == "host")
    assert {f["field"] for f in host["resolution_fields"]} == {
        "connection.port",
        "connection.username",
    }
    assert all(f["choice"] is None for f in host["resolution_fields"])
    selected = mapping(
        conflict_resolutions=[
            dict(target_id=host["target_id"], field="connection.port", choice="keep"),
            dict(target_id=host["target_id"], field="connection.username", choice="import"),
        ]
    )
    resolved = merge(current, incoming, selected, hosts, processes)
    assert resolved["can_commit"]
    actual = resolved["config"]["connections"][0]
    assert (actual["host"], actual["port"], actual["username"]) == ("192.0.2.20", 2222, "reader")
    assert resolved["config"]["processes"] == current["processes"]
    assert resolved["config"]["logical_processes"] == current["logical_processes"]
    assert (
        resolved["host_baselines"][0]["baseline"]["_kept"]["connection.port"]["current"]["value"]
        == 2222
    )
    hosts, processes = rows(resolved)
    repeat = merge(resolved["config"], incoming, hosts=hosts, processes=processes)
    assert repeat["can_commit"] and repeat["config"] == resolved["config"]
    assert repeat["host_baselines"] == resolved["host_baselines"]
    assert all(r["status"] == "unchanged" for r in repeat["records"])
    changed_input = copy.deepcopy(incoming)
    changed_input["hosts"][0]["port"] = 2200
    changed = merge(resolved["config"], changed_input, hosts=hosts, processes=processes)
    assert not changed["can_commit"]
    assert changed["records"][0]["resolution_fields"][0]["field"] == "connection.port"
    use_dump = mapping(
        conflict_resolutions=[
            dict(target_id=host["target_id"], field="connection.port", choice="import")
        ]
    )
    replaced = merge(resolved["config"], changed_input, use_dump, hosts, processes)
    assert replaced["can_commit"] and replaced["config"]["connections"][0]["port"] == 2200
    assert "_kept" not in replaced["host_baselines"][0]["baseline"]


def test_conflict_choices_are_scoped_to_actual_conflicting_fields():
    normalized = parsed(processes=True)
    first = merge(config(), normalized)
    hosts, processes = rows(first)
    server = first["config"]["servers"][0]
    for choices in (
        [dict(target_id=server["id"], field="connection.port", choice="import")],
        [dict(target_id="another-project", field="connection.port", choice="keep")],
        [dict(target_id=server["id"], field="connection.port", choice="keep")] * 2,
    ):
        with pytest.raises(DomainError) as error:
            merge(
                first["config"], normalized, mapping(conflict_resolutions=choices), hosts, processes
            )
        assert error.value.code == "INVALID_MAPPING"


def test_process_log_source_conflict_is_resolved_as_one_definition():
    normalized = parsed(processes=True)
    first = merge(config(), normalized)
    hosts, processes = rows(first)
    current = copy.deepcopy(first["config"])
    process = current["processes"][0]
    process["log_source"]["active_path"] = "/var/log/inspector-demo/ingest/manual.log"
    blocked = merge(current, normalized, hosts=hosts, processes=processes)
    assert not blocked["can_commit"]
    choice = mapping(
        conflict_resolutions=[dict(target_id=process["id"], field="log_source", choice="keep")]
    )
    resolved = merge(current, normalized, choice, hosts, processes)
    assert resolved["can_commit"]
    assert resolved["config"]["processes"] == current["processes"]
    process["log_source"]["active_path"] = "/outside/approved/roots.log"
    unsafe = merge(current, normalized, choice, hosts, processes)
    assert not unsafe["can_commit"]


def test_resource_group_reimport_preserves_metadata_when_omitted_and_manual_override():
    normalized = parsed(processes=True)
    host = normalized["hosts"][0]
    host["groups"].append("pcs-cluster-test")
    # Tag-only grouping retains the cluster identity on the server.
    selected = mapping(tag_only_groups=["pcs-cluster-test"])
    normalized["groups"].append(dict(name="pcs-cluster-test", hosts=["node"], children=[], vars={}))
    host["processes"][0].update(pcs_resource_name="app-local", pcs_resource_group="mc-store-2")
    first = merge(config(), normalized, selected)
    assert first["can_commit"]
    assert first["config"]["processes"][0]["pcs_resource_group"] == "mc-store-2"
    logical = first["config"]["logical_processes"][0]
    assert logical["pcs_resource_group"] == "mc-store-2"
    logical["display_group"] = "Manual group"
    sizes = [
        {"kind": "manual", "cluster": None, "name": "manual group", "width": 840, "height": 480}
    ]
    first["config"]["logical_group_sizes"] = sizes
    hosts, processes = rows(first)
    del host["processes"][0]["pcs_resource_group"]
    again = merge(first["config"], normalized, selected, hosts, processes)
    assert again["can_commit"]
    assert again["config"] == first["config"]
    assert all(r["status"] == "unchanged" for r in again["records"])
    hosts, processes = rows(again)
    host["processes"][0]["pcs_resource_group"] = "mc-store-3"
    changed = merge(again["config"], normalized, selected, hosts, processes)
    assert changed["can_commit"]
    assert changed["config"]["logical_processes"][0] == {
        **logical,
        "pcs_resource_group": "mc-store-3",
    }
    hosts, processes = rows(changed)
    host["processes"][0]["pcs_resource_group"] = None
    standalone = merge(changed["config"], normalized, selected, hosts, processes)
    assert standalone["can_commit"]
    assert "pcs_resource_group" not in standalone["config"]["logical_processes"][0]
    assert standalone["config"]["logical_processes"][0]["display_group"] == "Manual group"
    assert standalone["config"]["logical_group_sizes"] == sizes


@pytest.mark.parametrize("bad_group", ["", "two words", ["group"], "x" * 129])
def test_resource_group_rejects_invalid_literal_metadata(bad_group):
    sample = json.loads((ROOT / "examples/project.example.json").read_text(encoding="utf-8"))
    data = {
        "_meta": {
            "hostvars": {
                "node": {
                    "ansible_host": "192.0.2.10",
                    "ansible_user": "reader",
                    "inspector_processes": [
                        {
                            "id": "app",
                            "name": "App",
                            "pcs_resource_name": "app",
                            "pcs_resource_group": bad_group,
                            "log_source": sample["processes"][0]["log_source"],
                        }
                    ],
                }
            }
        }
    }
    with pytest.raises(DomainError) as error:
        parse_inventory("group.json", json.dumps(data).encode(), "canonical_json")
    assert error.value.code == "INVALID_PROCESSES"


def test_tag_only_change_is_visible_in_exact_preview_and_preserves_manual_tags():
    normalized = parsed()
    first = merge(config(), normalized)
    assert first["can_commit"]
    hosts, processes = rows(first)
    current = copy.deepcopy(first["config"])
    current["servers"][0]["tags"] = ["manual-tag"]
    second = merge(current, normalized, mapping(tag_only_groups=["application"]), hosts, processes)
    assert second["can_commit"]
    record = next(item for item in second["records"] if item["kind"] == "host")
    assert record["status"] == "changed"
    assert any(
        change["before"] == ["manual-tag"] and change["after"] == ["application", "manual-tag"]
        for change in record["changes"]
    )
    assert second["config"]["servers"][0]["tags"] == ["application", "manual-tag"]


def test_explicit_named_new_subsystem_is_previewed_and_does_not_change_legacy_mapping():
    normalized = parsed()
    selected = mapping(new_subsystem_names={"subsystem-app": "Application services"})
    document = merge(config(), normalized, selected)
    assert document["can_commit"]
    assert document["config"]["subsystems"] == [
        dict(id="subsystem-app", name="Application services", description="", tags=[])
    ]
    added = next(item for item in document["records"] if item["kind"] == "subsystem")
    assert added["changes"] == [dict(field="name", before=None, after="Application services")]
    assert merge(config(), normalized)["config"]["subsystems"][0]["name"] == "subsystem-app"


@pytest.mark.parametrize(
    "changes",
    [
        {"new_subsystem_names": {"unmapped": "Unmapped"}},
        {"new_subsystem_names": {"subsystem-app": " "}},
        {"new_subsystem_names": {"subsystem-app": "Invalid\nname"}},
        {"new_subsystem_names": {"subsystem-app": "x" * 257}},
    ],
)
def test_named_subsystem_mapping_rejects_unused_or_invalid_names_without_echo(changes):
    with pytest.raises(DomainError) as error:
        merge(config(), parsed(), mapping(**changes))
    assert error.value.code == "INVALID_MAPPING"
    assert "Invalid\nname" not in error.value.message


def test_named_subsystem_mapping_cannot_rename_existing_subsystem():
    value = config()
    value["subsystems"] = [dict(id="subsystem-app", name="Existing name", description="", tags=[])]
    with pytest.raises(DomainError) as error:
        merge(value, parsed(), mapping(new_subsystem_names={"subsystem-app": "Replace name"}))
    assert error.value.code == "INVALID_MAPPING"
    assert value["subsystems"][0]["name"] == "Existing name"


def test_removing_previously_imported_tag_is_visible_and_keeps_unrelated_tag():
    normalized = parsed()
    first = merge(config(), normalized, mapping(tag_only_groups=["application"]))
    hosts, processes = rows(first)
    first["config"]["servers"][0]["tags"].append("manual-tag")
    second = merge(first["config"], normalized, mapping(), hosts, processes)
    assert second["can_commit"]
    record = next(item for item in second["records"] if item["kind"] == "host")
    assert record["status"] == "changed"
    assert second["config"]["servers"][0]["tags"] == ["manual-tag"]
    assert any(
        "application" in str(change["before"]) and change["after"] == ["manual-tag"]
        for change in record["changes"]
    )


@pytest.mark.parametrize("kind", ["server", "connection"])
def test_unmapped_predictable_identity_collision_never_adopts_manual_entity(kind):
    normalized = parsed()
    first = merge(config(), normalized)
    original = copy.deepcopy(first["config"])
    target = original["servers" if kind == "server" else "connections"][0]
    target["name"] = "Manually owned entity"
    # No provenance mappings exist: knowing a deterministic identifier is not import ownership.
    second = merge(original, normalized)
    assert not second["can_commit"]
    assert any(item["code"] == "IDENTITY_COLLISION" for item in second["conflicts"])
    assert second["config"] == original


def test_unmapped_process_identity_collision_preserves_manual_process():
    normalized = parsed(processes=True)
    first = merge(config(), normalized)
    assert first["can_commit"]
    hosts, _processes = rows(first)
    current = copy.deepcopy(first["config"])
    current["processes"][0]["name"] = "Manually owned process"
    second = merge(current, normalized, hosts=hosts)
    assert not second["can_commit"]
    assert any(item["code"] == "IDENTITY_COLLISION" for item in second["conflicts"])
    assert second["config"]["processes"] == current["processes"]


def test_explicit_host_mapping_resolves_subsystem_variable_conflict_only():
    normalized = parse_inventory(
        "hosts.yaml",
        b"east: {hosts: {node: null}, vars: {inspector_subsystem: s-east}}\nwest: {hosts: {node: null}, vars: {inspector_subsystem: s-west}}",
        "yaml",
    )
    assert normalized["conflicts"][0]["key"] == "inspector_subsystem"
    result = merge(
        config(), normalized, mapping(group_to_subsystem={}, host_to_subsystem={"node": "chosen"})
    )
    assert result["can_commit"]
    assert result["config"]["servers"][0]["subsystem_id"] == "chosen"
    normalized["conflicts"].append(
        {"code": "STATIC_VARIABLE_CONFLICT", "alias": "node", "key": "ansible_user", "values": []}
    )
    blocked = merge(
        config(), normalized, mapping(group_to_subsystem={}, host_to_subsystem={"node": "chosen"})
    )
    assert not blocked["can_commit"]
    assert any(item["key"] == "ansible_user" for item in blocked["conflicts"])


def test_explicit_unique_group_mapping_resolves_subsystem_proposal_conflict():
    normalized = parse_inventory(
        "hosts.yaml",
        b"east: {hosts: {node: null}, vars: {inspector_subsystem: s-east}}\nwest: {hosts: {node: null}, vars: {inspector_subsystem: s-west}}",
        "yaml",
    )
    result = merge(config(), normalized, mapping(group_to_subsystem={"east": "chosen"}))
    assert result["can_commit"]
    assert result["config"]["servers"][0]["subsystem_id"] == "chosen"


def test_reimport_does_not_mutate_inputs_or_documentation_processes_and_layout():
    normalized = parsed(processes=True)
    first = merge(config(), normalized)
    hosts, processes = rows(first)
    current = copy.deepcopy(first["config"])
    current["servers"][0]["description"] = "Keep manual documentation"
    current["processes"][0]["description"] = "Keep process notes"
    current["processes"][0]["tags"] = ["manual-process-tag"]
    manual = copy.deepcopy(current["processes"][0])
    manual.update(id="separate-manual-process", name="Separate process")
    current["processes"].append(manual)
    # Match committed runtime state: manually added physical instances receive a logical group.
    from inspector.logical_topology import materialize

    current = materialize(current)
    before = copy.deepcopy(current)
    normalized_before = copy.deepcopy(normalized)
    second = merge(current, normalized, hosts=hosts, processes=processes)
    assert second["can_commit"]
    assert second["config"] == current == before
    assert normalized == normalized_before
    assert all(item["status"] == "unchanged" for item in second["records"])


def test_absent_host_and_processes_are_retained_without_manufactured_deletion():
    first = merge(config(), parsed(processes=True))
    hosts, processes = rows(first)
    normalized = parsed()
    second = merge(first["config"], normalized, hosts=hosts, processes=processes)
    assert second["can_commit"]
    assert second["config"]["processes"] == first["config"]["processes"]
    assert any(
        item["kind"] == "process" and item["status"] == "absent" for item in second["records"]
    )
    normalized["hosts"] = []
    third = merge(second["config"], normalized, hosts=hosts, processes=processes)
    assert third["can_commit"]
    assert third["config"] == second["config"]
    assert any(
        item["kind"] == "host"
        and item["target_id"] == identity(SOURCE, "node", "server")
        and item["status"] == "absent"
        and not item["changes"]
        for item in third["records"]
    )
    assert all(item["status"] == "absent" and not item["changes"] for item in third["records"])


@pytest.mark.parametrize(
    "changes",
    [
        {"credential_mapping": {"node": "foreign-credential"}},
        {"jump_mapping": {"node": "foreign-jump"}},
        {"parser_mapping": {"old-parser": "foreign-parser"}},
        {"host_to_subsystem": {"foreign-host": "s-one"}},
        {"group_to_subsystem": {"foreign-group": "s-one"}},
        {"credential_mapping": {"foreign-host": "credential"}},
    ],
)
def test_mapping_references_must_resolve_in_inventory_and_selected_project(changes):
    with pytest.raises(DomainError) as error:
        merge(config(), parsed(), mapping(**changes))
    assert error.value.code == "INVALID_MAPPING"
    assert "foreign" not in error.value.message


def test_process_log_source_schema_error_has_no_uploaded_value():
    normalized = parsed(processes=True)
    normalized["hosts"][0]["processes"][0]["log_source"]["malicious"] = "never echo this"
    with pytest.raises(DomainError) as error:
        merge(config(), normalized)
    assert error.value.code == "INVALID_LOG_SOURCE"
    assert "never echo this" not in error.value.message


def test_wildcard_directory_patterns_propose_only_the_confined_literal_root():
    normalized = parsed(processes=True)
    source = normalized["hosts"][0]["processes"][0]["log_source"]
    source["active_path"] = "/var/log/apps/instance-a/app.log"
    source["rotated_patterns"] = ["/var/log/apps/*/app.log.[0-9]"]
    source["archives"] = [
        {"path_pattern": "/var/log/apps/*/archive/*.zip", "member_patterns": ["logs/*.log"]}
    ]
    result = merge(config(), normalized)
    assert result["can_commit"], result["conflicts"]
    assert result["config"]["connections"][0]["allowed_log_roots"] == ["/var/log/apps"]
    assert result["config"]["processes"][0]["log_source"] == source
    assert "NO_APPROVAL" in {item["code"] for item in result["warnings"]}


@pytest.mark.parametrize("root_count", [25, 40, 41])
def test_large_inventory_explicit_root_proposals_preserve_bound_and_reimport(root_count):
    sample = json.loads((ROOT / "examples/project.example.json").read_text(encoding="utf-8"))
    base_source = sample["processes"][0]["log_source"]
    processes = [
        {
            "id": f"svc-{i}",
            "name": f"Service {i}",
            "log_source": {
                **base_source,
                "active_path": f"/var/log/cluster/app-{i}/active.log",
                "rotated_patterns": [],
                "archives": [],
            },
        }
        for i in range(root_count)
    ]
    variables = {
        "ansible_host": "192.0.2.20",
        "ansible_user": "reader",
        "inspector_processes": processes,
    }

    def normalized():
        return parse_inventory(
            "inventory.json",
            json.dumps(
                {"_meta": {"hostvars": {"node": variables}}, "application": {"hosts": ["node"]}}
            ).encode(),
            "canonical_json",
        )

    direct = merge(config(), normalized())
    if root_count <= 40:
        assert direct["can_commit"]
        assert set(direct["config"]["connections"][0]["allowed_log_roots"]) == {
            f"/var/log/cluster/app-{i}" for i in range(root_count)
        }
        hosts, procs = rows(direct)
        repeated = merge(direct["config"], normalized(), hosts=hosts, processes=procs)
        assert repeated["can_commit"]
        assert repeated["config"] == direct["config"]
        if root_count == 40:
            changed = normalized()
            changed["hosts"][0]["processes"][0]["log_source"]["active_path"] = (
                "/var/log/new-root/active.log"
            )
            combined = merge(direct["config"], changed, hosts=hosts, processes=procs)
            assert not combined["can_commit"]
            assert any(c["code"] == "ROOT_MAPPING_REQUIRED" for c in combined["conflicts"])
    else:
        assert not direct["can_commit"]
        assert any(
            c["code"] == "ROOT_MAPPING_REQUIRED" and "40" in c["message"]
            for c in direct["conflicts"]
        )
    variables["inspector_log_roots"] = ["/var/log/cluster"]
    first = merge(config(), normalized())
    assert first["can_commit"]
    assert len(first["config"]["processes"]) == root_count
    assert first["config"]["connections"][0]["allowed_log_roots"] == ["/var/log/cluster"]
    hosts, procs = rows(first)
    second = merge(first["config"], normalized(), hosts=hosts, processes=procs)
    assert second["can_commit"]
    assert second["config"] == first["config"]


def test_explicit_root_proposal_must_cover_every_path_and_not_include_unused_roots():
    source = parsed(processes=True)
    host = source["hosts"][0]
    for roots in (["/var/log/unrelated"], ["/var/log/inspector-demo", "/var/log/unrelated"]):
        host["vars"]["inspector_log_roots"] = roots
        preview = merge(config(), source)
        assert not preview["can_commit"]
        assert any(c["code"] == "ROOT_MAPPING_REQUIRED" for c in preview["conflicts"])
