import copy
import json
from pathlib import Path

import pytest

from inspector.domain import Principal
from inspector.errors import DomainError
from inspector.investigation_bundles import safe_topology
from inspector.logical_topology import materialize, prepare, resource_group_conflicts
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


def test_pcs_resource_groups_are_independent_of_replicas_and_manual_layout():
    config = clustered()
    initial = materialize(config)
    group = next(g for g in initial["logical_processes"] if "process-second" in g["instance_ids"])
    group["display_group"] = "Manual documents"
    group["x"] = 42
    initial["processes"][-1]["pcs_resource_group"] = "mc-store-2"
    result = materialize(initial)
    actual = next(g for g in result["logical_processes"] if g["id"] == group["id"])
    assert actual["pcs_resource_group"] == "mc-store-2"
    assert actual["display_group"] == "Manual documents" and actual["x"] == 42
    assert result["logical_flows"] == initial["logical_flows"]
    assert materialize(result) == result
    validate_project(result)
    # Old replicas are unknown, not explicit standalone. An explicit
    # disagreement must not silently choose one of two CIB group names.
    result["processes"][0]["pcs_resource_group"] = "other-group"
    conflict = materialize(result)
    actual = next(g for g in conflict["logical_processes"] if g["id"] == group["id"])
    assert "pcs_resource_group" not in actual
    assert resource_group_conflicts(conflict) == [group["id"]]
    assert actual["display_group"] == "Manual documents"
    result["processes"][0]["pcs_resource_group"] = None
    assert resource_group_conflicts(result) == [group["id"]]


def test_legacy_read_is_a_preview_and_does_not_mutate_state():
    config = clustered()
    config["processes"][-1]["pcs_resource_group"] = "mc-store-2"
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
    assert any(
        g.get("pcs_resource_group") == "mc-store-2"
        for g in inspector["config"]["logical_processes"]
    )
    assert inspector["config"]["processes"][-1]["pcs_resource_group"] == "mc-store-2"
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


def test_grouped_layout_round_trip_preserves_independent_geometry_and_projection():
    config = materialize(clustered())
    group = config["logical_processes"][0]
    group["grouped_position"] = {"x": -80, "y": 400}
    original = copy.deepcopy(config)
    parsed, _ = parse_config(json.dumps(config), "json")
    assert parsed == original
    assert materialize(config) == original
    legacy = clustered()
    assert prepare(legacy, config) == original


@pytest.mark.parametrize(
    "position",
    [{"x": 1}, {"x": 1, "y": 10000001}, {"x": "1", "y": 2}, {"x": 1, "y": 2, "z": 3}, None],
)
def test_invalid_grouped_layout_rejected(position):
    config = materialize(clustered())
    config["logical_processes"][0]["grouped_position"] = position
    with pytest.raises(DomainError):
        validate_project(config)


def test_group_sizes_roundtrip_legacy_merge_and_safe_projection():
    config = materialize(clustered())
    sizes = [
        {"kind": "pcs", "cluster": "synthetic", "name": "group-one", "width": 850, "height": 320},
        {"kind": "manual", "cluster": None, "name": "custom", "width": 950, "height": 400},
        {"kind": "ungrouped", "cluster": None, "name": None, "width": 600, "height": 290},
    ]
    config["logical_group_sizes"] = sizes
    parsed, _ = parse_config(json.dumps(config), "json")
    assert parsed == config
    assert prepare(clustered(), config) == config
    project = Project(
        id=config["project"]["id"],
        name=config["project"]["name"],
        archived=False,
        revision=config["project"]["revision"],
    )
    state = TopologyState(project_id=project.id, config=config, undo_stack=[], redo_stack=[])
    assert (
        response(project, state, Principal("reader", "inspector", 1))["config"][
            "logical_group_sizes"
        ]
        == sizes
    )


@pytest.mark.parametrize(
    "change",
    [
        {"width": 0},
        {"height": 20000513},
        {"width": "100"},
        {"name": "Custom"},
        {"cluster": "foreign"},
        {"kind": "pcs"},
        {"kind": "ungrouped"},
    ],
)
def test_malformed_group_size_rejected(change):
    config = materialize(clustered())
    config["logical_group_sizes"] = [
        {"kind": "manual", "cluster": None, "name": "custom", "width": 600, "height": 400, **change}
    ]
    with pytest.raises(DomainError):
        validate_project(config)


def test_duplicate_group_size_rejected():
    config = materialize(clustered())
    size = {"kind": "manual", "cluster": None, "name": "custom", "width": 600, "height": 400}
    config["logical_group_sizes"] = [size, {**size, "height": 800}]
    with pytest.raises(DomainError):
        validate_project(config)
