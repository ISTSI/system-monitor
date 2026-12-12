import pytest

from inspector.topology import search_config


@pytest.fixture
def config():
    return {
        "subsystems": [{"id": "s", "name": "Subsystem", "tags": ["subsystem-tag"]}],
        "servers": [{"id": "h", "name": "Host", "description": "host-documentation"}],
        "processes": [
            {"id": "p-gui", "name": "GUI"},
            {"id": "p-ldap", "name": "ldap", "pcs_resource_group": "mc-gui"},
            {"id": "p-encoder", "name": "urdencoder_2_0_22", "pcs_resource_group": "mc-gui"},
            {
                "id": "p-other",
                "name": "Straße service",
                "pcs_resource_name": "gui-resource",
                "description": "gui-doc",
                "tags": ["gui-tag"],
            },
        ],
        "logical_processes": [
            {"id": "l-gui", "name": "GUI service", "pcs_resource_group": "mc-gui"},
            {
                "id": "l-ldap",
                "name": "ldap",
                "pcs_resource_group": "mc-gui",
                "pcs_resource": "gui-resource",
                "pcs_cluster": "gui-cluster",
                "display_group": "gui-display",
                "description": "gui-doc",
            },
        ],
        "logical_flows": [{"id": "f", "name": "Transfer", "protocol": "TCP"}],
        "views": [
            {"id": "hidden-view", "nodes": [{"element_id": "p-gui"}], "flow_ids": []},
        ],
    }


def test_gui_matches_only_displayed_process_names(config):
    assert search_config(config, "gUi") == [
        {"kind": "process", "id": "p-gui", "name": "GUI", "view_id": "hidden-view"},
        {"kind": "logical_process", "id": "l-gui", "name": "GUI service", "view_id": None},
    ]


@pytest.mark.parametrize(
    "query",
    ["mc-gui", "gui-resource", "gui-doc", "gui-tag", "gui-cluster", "gui-display"],
)
def test_process_metadata_is_not_a_search_match(config, query):
    assert search_config(config, query) == []


def test_unicode_substring_and_other_entity_search_are_unchanged(config):
    assert [item["id"] for item in search_config(config, "STRASSE")] == ["p-other"]
    assert [item["id"] for item in search_config(config, "ldap")] == ["p-ldap", "l-ldap"]
    assert [item["id"] for item in search_config(config, "subsystem-tag")] == ["s"]
    assert [item["id"] for item in search_config(config, "host-documentation")] == ["h"]
    assert [item["id"] for item in search_config(config, "tcp")] == ["f"]
