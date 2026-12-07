import copy
import json
from pathlib import Path

import pytest

from inspector.domain import Principal
from inspector.errors import DomainError
from inspector.investigation_bundles import safe_topology
from inspector.logical_topology import materialize, prepare
from inspector.persistence.models import Project, TopologyState
from inspector.project_config import parse_config, validate_project
from inspector.topology import response

ROOT = Path(__file__).resolve().parents[3]


def clustered():
    config = json.loads((ROOT / "examples/project.example.json").read_text(encoding="utf-8"))
    server, process = config["servers"][0], config["processes"][0]
    server["tags"] = ["pcs-cluster-synthetic"]
    config["servers"].append({**copy.deepcopy(server), "id": "node-second", "name": "Second node"})
    config["processes"].append(
        {
            **copy.deepcopy(process),
            "id": "process-second",
            "name": "Second instance",
            "server_id": "node-second",
        }
    )
    validate_project(config)
    return config


def test_legacy_grouping_preserves_physical_identity_and_converts_flows():
    legacy = clustered()
    original = copy.deepcopy(legacy)
    value = materialize(legacy)
    assert legacy == original
    assert value == materialize(legacy)
    validate_project(value)
    group = next(g for g in value["logical_processes"] if "process-second" in g["instance_ids"])
    assert set(group["instance_ids"]) == {"process-second", legacy["processes"][0]["id"]}
    assert group["pcs_cluster"] == "synthetic"
    flow = value["logical_flows"][0]
    assert flow["source_id"] == group["id"]
    assert flow["protocol"] == legacy["flows"][0]["protocol"]
    assert value["processes"] == legacy["processes"]
    assert value["flows"] == legacy["flows"]
    parsed, _ = parse_config(json.dumps(value), "json")
    assert parsed == value


def test_legacy_read_is_a_preview_and_does_not_mutate_state():
    config = clustered()
    original = copy.deepcopy(config)
    project = Project(
        id=config["project"]["id"],
        name=config["project"]["name"],
        archived=False,
        revision=config["project"]["revision"],
    )
    state = TopologyState(project_id=project.id, config=config, undo_stack=[], redo_stack=[])
    admin = response(project, state, Principal("admin", "administrator", 1))
    inspector = response(project, state, Principal("reader", "inspector", 1))
    assert not admin["logical_materialized"] and not inspector["logical_materialized"]
    assert config == original
    assert admin["config"]["logical_flows"] == inspector["config"]["logical_flows"]
    assert "connections" not in inspector["config"]


def test_new_node_joins_existing_group_without_changing_flows_or_layout():
    current = materialize(clustered())
    group = next(g for g in current["logical_processes"] if "process-second" in g["instance_ids"])
    group.update(name="Renamed service", x=123, y=456, description="Shared notes")
    source = copy.deepcopy(current)
    current["servers"].append(
        {**copy.deepcopy(current["servers"][-1]), "id": "node-third", "name": "Third node"}
    )
    current["processes"].append(
        {
            **copy.deepcopy(current["processes"][-1]),
            "id": "process-third",
            "name": "Third instance",
            "server_id": "node-third",
        }
    )
    result = materialize(current)
    actual = next(g for g in result["logical_processes"] if g["id"] == group["id"])
    assert actual == {**group, "instance_ids": [*group["instance_ids"], "process-third"]}
    assert result["logical_flows"] == source["logical_flows"]
    assert materialize(result) == result
    validate_project(result)


def test_different_clusters_and_ambiguous_tags_do_not_group():
    config = clustered()
    config["servers"][-1]["tags"] = ["pcs-cluster-other"]
    groups = materialize(config)["logical_processes"]
    assert len(groups) == len(config["processes"])
    config["servers"][-1]["tags"].append("pcs-cluster-synthetic")
    groups = materialize(config)["logical_processes"]
    assert next(g for g in groups if "process-second" in g["instance_ids"])["pcs_cluster"] is None


@pytest.mark.parametrize(
    "invalid", ["missing_endpoint", "foreign_instance", "duplicate_membership", "duplicate_pcs_key"]
)
def test_invalid_logical_references_rejected(invalid):
    config = materialize(clustered())
    groups = config["logical_processes"]
    if invalid == "missing_endpoint":
        config["logical_flows"][0]["target_id"] = "foreign-group"
    elif invalid == "foreign_instance":
        groups[0]["instance_ids"].append("not-in-project")
    elif invalid == "duplicate_membership":
        groups[1]["instance_ids"].append(groups[0]["instance_ids"][0])
    else:
        group = next(g for g in groups if g["pcs_cluster"])
        other = next(g for g in groups if g["id"] != group["id"])
        other.update(pcs_cluster=group["pcs_cluster"], pcs_resource=group["pcs_resource"])
    with pytest.raises(DomainError) as error:
        validate_project(config)
    assert error.value.code == "INVALID_PROJECT"


def test_legacy_reimport_keeps_logical_edits_and_maps_new_transfers():
    legacy = clustered()
    current = materialize(legacy)
    current["logical_flows"][0]["name"] = "User-edited"
    current["logical_processes"][0]["description"] = "Shared notes"
    legacy["flows"].append(
        {**legacy["flows"][0], "id": "new-legacy-transfer", "name": "New transfer"}
    )
    result = prepare(legacy, current)
    assert result["logical_processes"] == current["logical_processes"]
    assert result["logical_flows"][:-1] == current["logical_flows"]
    assert result["logical_flows"][-1]["name"] == "New transfer"
    validate_project(result)


def test_investigation_snapshot_preserves_logical_transfer_and_selected_physical_sources():
    config = materialize(clustered())
    selected = [config["processes"][0]["id"], config["processes"][1]["id"]]
    snapshot = safe_topology(config, selected)
    assert {pid for group in snapshot["logical_processes"] for pid in group["instance_ids"]} == set(
        selected
    )
    assert len(snapshot["logical_flows"]) == 1
    assert snapshot["logical_flows"][0]["id"] == config["logical_flows"][0]["id"]
    assert "process-second" not in json.dumps(snapshot)
    assert "log_source" not in json.dumps(snapshot)
