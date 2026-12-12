"""Synthetic PCS snapshot tests: no host, command, or Docker access."""

import importlib.util
import json
from pathlib import Path, PurePosixPath

import pytest

from inspector.inventory_parser import parse_inventory

ROOT = Path(__file__).resolve().parents[3]
spec = importlib.util.spec_from_file_location(
    "pcs_export", ROOT / "discover/export_pcs_inventory.py"
)
export = importlib.util.module_from_spec(spec)
spec.loader.exec_module(export)

CIB = """<cib><configuration><nodes>
<node id="1" uname="a"/><node id="2" uname="b"/><node id="3" uname="c"/>
</nodes><resources><group id="applications">
<primitive id="receiver-vmail-a" class="ocf" provider="heartbeat" type="docker">
<instance_attributes id="attrs">
<nvpair id="cmd" name="run_cmd" value=" -c /container/etc/receiver.conf start "/>
<nvpair id="opts" name="run_opts" value=" -v /opt/mc/etc:/container/etc:ro -v /var/log/mc:/container/log -e SECRET=do-not-export "/>
</instance_attributes></primitive>
<primitive id="ip" class="ocf" provider="heartbeat" type="IPaddr2"/>
</group></resources><constraints><rsc_location id="ban" rsc="receiver-vmail-a" node="c" score="-INFINITY"/></constraints>
</configuration><status/></cib>"""


def fixture(tmp_path):
    (tmp_path / "receiver.conf").write_text(
        "[logging]\ntype=file:debug:/container/log/vmail.log,syslog:info:local1\n[other]\npassword=do-not-export\n",
        encoding="utf-8",
    )
    manifest = {
        "cluster_id": "test",
        "nodes": {
            n: {
                "id": "cluster-" + n,
                "address": f"192.0.2.{i}",
                "user": "logreader",
                "subsystem": "cluster-test",
            }
            for i, n in enumerate(("a", "b", "c"), 1)
        },
        "resources": {"receiver-vmail-a": {"nodes": ["a", "b"], "parser_id": "parser-utc"}},
    }
    return manifest


def convert(tmp_path, manifest, xml=CIB):
    return export.convert(
        xml, manifest, tmp_path, PurePosixPath("/opt/mc/etc"), PurePosixPath("/var/log/mc")
    )


def test_cluster_placement_and_static_import(tmp_path):
    manifest = fixture(tmp_path)
    doc = convert(tmp_path, manifest)
    hosts = doc["_meta"]["hostvars"]
    a, b, c = (hosts["cluster-" + n]["inspector_processes"] for n in ("a", "b", "c"))
    assert len(a) == len(b) == 1 and c == []
    assert a[0]["id"] == b[0]["id"] == a[0]["pcs_resource_name"] == "receiver-vmail-a"
    assert a[0]["pcs_resource_group"] == b[0]["pcs_resource_group"] == "applications"
    assert a[0]["name"] == b[0]["name"] == "receiver-vmail-a"
    assert a[0]["log_source"]["active_path"] == "/var/log/mc/vmail.log"
    assert a[0]["log_source"] == b[0]["log_source"]
    assert "do-not-export" not in json.dumps(doc)
    # Current runtime placement never influences physical source identity.
    assert (
        convert(
            tmp_path, manifest, CIB.replace("<status/>", '<status><node_state uname="b"/></status>')
        )
        == doc
    )
    parsed = parse_inventory("cluster.json", json.dumps(doc).encode(), "canonical_json")
    assert len(parsed["hosts"]) == 3
    assert all("pcs-cluster-test" in h["groups"] for h in parsed["hosts"])
    assert {p["pcs_resource_group"] for host in parsed["hosts"] for p in host["processes"]} == {
        "applications"
    }


def test_standalone_resource_exports_explicit_null_group(tmp_path):
    manifest = fixture(tmp_path)
    xml = CIB.replace('<group id="applications">', "").replace("</group>", "")
    doc = convert(tmp_path, manifest, xml)
    processes = [
        p for host in doc["_meta"]["hostvars"].values() for p in host["inspector_processes"]
    ]
    assert processes and all(
        "pcs_resource_group" in p and p["pcs_resource_group"] is None for p in processes
    )


def test_missing_placement_and_invalid_node_fail_closed(tmp_path):
    manifest = fixture(tmp_path)
    manifest["resources"] = {}
    with pytest.raises(export.ExportError, match="Review every"):
        convert(tmp_path, manifest)
    manifest["resources"] = {"receiver-vmail-a": {"nodes": ["missing"], "parser_id": "parser-utc"}}
    with pytest.raises(export.ExportError, match="eligible-node"):
        convert(tmp_path, manifest)


@pytest.mark.parametrize(
    "logging",
    [
        "syslog:info:local1",
        "file:debug:/container/log/a.log,file:debug:/container/log/b.log",
        "file:debug:/etc/unmounted.log",
        "file:debug:/container/log/../other.log",
    ],
)
def test_unknown_or_ambiguous_logs_not_guessed(tmp_path, logging):
    manifest = fixture(tmp_path)
    (tmp_path / "receiver.conf").write_text("[logging]\ntype=" + logging, encoding="utf-8")
    with pytest.raises(export.ExportError, match="receiver-vmail-a"):
        convert(tmp_path, manifest)


def test_xml_entities_and_outside_config_rejected(tmp_path):
    manifest = fixture(tmp_path)
    with pytest.raises(export.ExportError, match="DTDs"):
        convert(tmp_path, manifest, '<!DOCTYPE cib [<!ENTITY example "value">]>' + CIB)
    with pytest.raises(export.ExportError, match="approved snapshot"):
        convert(
            tmp_path, manifest, CIB.replace("/opt/mc/etc:/container/etc", "/other:/container/etc")
        )


def test_reconcile_project_scoped_stable_sources_and_cluster_tags(tmp_path):
    from test_inventory_reconcile import config, mapping, merge, rows

    manifest = fixture(tmp_path)
    manifest["resources"]["receiver-vmail-a"]["parser_id"] = "parser-iso-utc"
    doc = convert(tmp_path, manifest)
    normalized = parse_inventory("cluster.json", json.dumps(doc).encode(), "canonical_json")
    selected = mapping(group_to_subsystem={}, tag_only_groups=["pcs-cluster-test"])
    first = merge(config(), normalized, selected)
    assert first["can_commit"], first["conflicts"]
    model = first["config"]
    assert len(model["servers"]) == 3
    assert all("pcs-cluster-test" in server["tags"] for server in model["servers"])
    assert len(model["processes"]) == 2
    physical = {p["id"] for p in model["processes"]}
    assert len(physical) == 2
    hosts, processes = rows(first)
    moved = convert(
        tmp_path, manifest, CIB.replace("<status/>", '<status><node_state uname="b"/></status>')
    )
    second = merge(
        model,
        parse_inventory("new.json", json.dumps(moved).encode(), "canonical_json"),
        selected,
        hosts,
        processes,
    )
    assert second["can_commit"]
    assert {p["id"] for p in second["config"]["processes"]} == physical
    assert second["config"] == model


def test_explicit_rotation_and_archive_patterns(tmp_path):
    manifest = fixture(tmp_path)
    resource = manifest["resources"]["receiver-vmail-a"]
    resource["rotated_patterns"] = ["/var/log/mc/vmail.log.[0-9]"]
    resource["archives"] = [
        {"path_pattern": "/var/log/mc/vmail.*.tar.gz", "member_patterns": ["vmail.log.*"]}
    ]
    doc = convert(tmp_path, manifest)
    source = doc["_meta"]["hostvars"]["cluster-a"]["inspector_processes"][0]["log_source"]
    assert source["rotated_patterns"] == resource["rotated_patterns"]
    assert source["archives"] == resource["archives"]
    resource["archives"][0]["member_patterns"] = ["../outside"]
    with pytest.raises(export.ExportError, match="pattern"):
        convert(tmp_path, manifest)


def test_template_only_docker_ids_and_unapproved_placement(tmp_path):
    manifest = fixture(tmp_path)
    template = export.placement_template(CIB, "test")
    assert list(template["resources"]) == ["receiver-vmail-a"]
    assert template["resources"]["receiver-vmail-a"]["nodes"] is None
    assert set(template["nodes"]) == set(manifest["nodes"])
    assert "do-not-export" not in json.dumps(template)
    with pytest.raises(export.ExportError):
        convert(tmp_path, template)


def test_cli_creates_manifest_then_exports_without_overwriting(tmp_path, monkeypatch):
    manifest = fixture(tmp_path)
    cib = tmp_path / "cib.xml"
    cib.write_text(CIB, encoding="utf-8")
    review = tmp_path / "placement.json"
    output = tmp_path / "inventory.json"
    monkeypatch.setattr(
        "sys.argv", ["export", "--cib", str(cib), "--template", "test", "--output", str(review)]
    )
    assert export.main() == 0
    assert json.loads(review.read_text())["resources"]["receiver-vmail-a"]["nodes"] is None
    review.write_text(json.dumps(manifest), encoding="utf-8")
    monkeypatch.setattr(
        "sys.argv",
        [
            "export",
            "--cib",
            str(cib),
            "--manifest",
            str(review),
            "--snapshot",
            str(tmp_path),
            "--output",
            str(output),
        ],
    )
    assert export.main() == 0
    before = output.read_bytes()
    assert json.loads(before) == convert(tmp_path, manifest)
    assert export.main() == 1
    assert output.read_bytes() == before


@pytest.mark.parametrize(
    ("content", "expected"),
    [
        (None, "CIB file not found"),
        (b"", "CIB is not valid XML (line 1, column 0)"),
        (b"private-sensitive-text", "CIB is not valid XML"),
        (b"\xff", "CIB file is not valid UTF-8"),
    ],
)
def test_template_cli_reports_safe_input_diagnostics(
    tmp_path, monkeypatch, capsys, content, expected
):
    cib = tmp_path / "cib.xml"
    output = tmp_path / "placement.json"
    if content is not None:
        cib.write_bytes(content)
    monkeypatch.setattr(
        "sys.argv", ["export", "--cib", str(cib), "--template", "test", "--output", str(output)]
    )
    assert export.main() == 1
    error = capsys.readouterr().err
    assert expected in error
    assert "private-sensitive-text" not in error
    assert not output.exists()


def test_template_cli_reports_existing_output_and_preserves_it(tmp_path, monkeypatch, capsys):
    cib = tmp_path / "cib.xml"
    cib.write_text(CIB, encoding="utf-8")
    output = tmp_path / "placement.json"
    output.write_bytes(b"existing reviewed content")
    monkeypatch.setattr(
        "sys.argv", ["export", "--cib", str(cib), "--template", "test", "--output", str(output)]
    )
    assert export.main() == 1
    assert "Output file already exists" in capsys.readouterr().err
    assert output.read_bytes() == b"existing reviewed content"


@pytest.mark.parametrize(
    ("field", "value"),
    [("user", ""), ("address", "ssh://example.invalid"), ("user", "invalid user")],
)
def test_manifest_identifies_invalid_node_connection_field(tmp_path, field, value):
    manifest = fixture(tmp_path)
    # All member nodes need valid connection details even if no resource is assigned.
    manifest["nodes"]["c"][field] = value
    with pytest.raises(
        export.ExportError, match=rf"Node c: nodes\.c\.{field} must contain"
    ) as error:
        convert(tmp_path, manifest)
    if value:
        assert value not in str(error.value)


def test_positional_config_and_compact_bind_mount(tmp_path):
    manifest = fixture(tmp_path)
    xml = CIB.replace(
        " -c /container/etc/receiver.conf start ",
        "/container/etc/receiver.conf",
    ).replace(
        " -v /opt/mc/etc:/container/etc:ro",
        " --env-file /container/etc/private.env -v/opt/mc/etc:/container/etc:ro",
    )
    # The env-file is never opened or evaluated; only the literal config is read.
    doc = convert(tmp_path, manifest, xml)
    assert (
        doc["_meta"]["hostvars"]["cluster-a"]["inspector_processes"][0]["log_source"]["active_path"]
        == "/var/log/mc/vmail.log"
    )


def test_null_placement_derives_node_ban_and_empty_list_explicitly_excludes(tmp_path):
    manifest = fixture(tmp_path)
    manifest["resources"]["receiver-vmail-a"] = {"nodes": None, "parser_id": ""}
    manifest["default_parser_id"] = "parser-review"
    document = convert(tmp_path, manifest)
    hosts = document["_meta"]["hostvars"]
    assert (
        hosts["cluster-a"]["inspector_processes"][0]["log_source"]["parser_id"] == "parser-review"
    )
    assert len(hosts["cluster-b"]["inspector_processes"]) == 1
    assert not hosts["cluster-c"]["inspector_processes"]
    manifest["resources"]["receiver-vmail-a"]["nodes"] = []
    doc = convert(tmp_path, manifest)
    assert all(not node["inspector_processes"] for node in doc["_meta"]["hostvars"].values())


def test_group_defaults_all_nodes_select_only_group_and_preserve_overrides(tmp_path):
    manifest = fixture(tmp_path)
    xml = CIB.replace(
        "</group></resources>",
        '</group><primitive id="other-app" class="ocf" provider="heartbeat" type="docker"/></resources>',
    )
    manifest["resources"]["other-app"] = {"nodes": None}
    manifest["resources"]["receiver-vmail-a"] = {"nodes": None, "parser_id": ""}
    manifest["group_defaults"] = {"applications": {"nodes": "all", "parser_id": "group-parser"}}
    doc = export.convert(
        xml,
        manifest,
        tmp_path,
        PurePosixPath("/opt/mc/etc"),
        PurePosixPath("/var/log/mc"),
        ["applications"],
    )
    for host in doc["_meta"]["hostvars"].values():
        assert len(host["inspector_processes"]) == 1
        assert host["inspector_processes"][0]["log_source"]["parser_id"] == "group-parser"
    manifest["resources"]["receiver-vmail-a"] = {"nodes": ["a"], "parser_id": "override"}
    doc = export.convert(
        xml,
        manifest,
        tmp_path,
        PurePosixPath("/opt/mc/etc"),
        PurePosixPath("/var/log/mc"),
        ["applications"],
    )
    hosts = doc["_meta"]["hostvars"]
    assert hosts["cluster-a"]["inspector_processes"][0]["log_source"]["parser_id"] == "override"
    assert not hosts["cluster-b"]["inspector_processes"]
    with pytest.raises(export.ExportError, match="other-app: Set a valid parser_id"):
        convert(tmp_path, manifest, xml)


def test_manual_mapping_bounded_and_reports_multiple_errors(tmp_path):
    manifest = fixture(tmp_path)
    xml = CIB.replace(
        "</group></resources>",
        '<primitive id="another" class="ocf" provider="heartbeat" type="docker"/></group></resources>',
    )
    manifest["resources"]["receiver-vmail-a"]["active_path"] = "/var/log/mc/verified.log"
    manifest["resources"]["another"] = {
        "nodes": ["a"],
        "parser_id": "parser-utc",
        "active_path": "/var/log/mc/other.log",
    }
    doc = convert(tmp_path, manifest, xml)
    assert {
        p["log_source"]["active_path"]
        for p in doc["_meta"]["hostvars"]["cluster-a"]["inspector_processes"]
    } == {"/var/log/mc/verified.log", "/var/log/mc/other.log"}
    manifest["resources"]["receiver-vmail-a"]["active_path"] = "/elsewhere/log"
    manifest["resources"]["another"]["nodes"] = None
    with pytest.raises(export.ExportError) as error:
        convert(tmp_path, manifest, xml)
    assert "2 resource(s) need review" in str(error.value)
    assert "another: Placement requires review: hard constraint on a sibling group member" in str(
        error.value
    )
    assert "receiver-vmail-a: Explicit active_path is outside" in str(error.value)


def test_unknown_group_rejected(tmp_path):
    manifest = fixture(tmp_path)
    manifest["group_defaults"] = {"nonexistent": {"nodes": "all"}}
    with pytest.raises(export.ExportError, match="actual PCS group IDs"):
        convert(tmp_path, manifest)


def test_cli_only_group_and_group_defaults(tmp_path, monkeypatch):
    manifest = fixture(tmp_path)
    manifest["group_defaults"] = {"applications": {"nodes": "all", "parser_id": "parser-utc"}}
    manifest["resources"]["receiver-vmail-a"] = {"nodes": None}
    cib = tmp_path / "cib.xml"
    cib.write_text(CIB, encoding="utf-8")
    review = tmp_path / "placement.json"
    review.write_text(json.dumps(manifest), encoding="utf-8")
    output = tmp_path / "result.json"
    monkeypatch.setattr(
        "sys.argv",
        [
            "export",
            "--cib",
            str(cib),
            "--manifest",
            str(review),
            "--snapshot",
            str(tmp_path),
            "--only-group",
            "applications",
            "--output",
            str(output),
        ],
    )
    assert export.main() == 0
    assert all(
        len(host["inspector_processes"]) == 1
        for host in json.loads(output.read_text())["_meta"]["hostvars"].values()
    )


def auto_manifest(tmp_path):
    manifest = fixture(tmp_path)
    manifest["resources"]["receiver-vmail-a"]["nodes"] = None
    return manifest


def with_constraints(content):
    start = CIB.index("<constraints>")
    end = CIB.index("</constraints>") + len("</constraints>")
    return CIB[:start] + "<constraints>" + content + "</constraints>" + CIB[end:]


def exported_hosts(tmp_path, manifest, xml):
    doc = convert(tmp_path, manifest, xml)
    return {
        alias for alias, host in doc["_meta"]["hostvars"].items() if host["inspector_processes"]
    }


@pytest.mark.parametrize(
    "constraints",
    [
        "",
        '<rsc_location id="prefer" rsc="applications" node="a" score="INFINITY"/>',
        '<rsc_location id="avoid" rsc="receiver-vmail-a" node="b" score="-400"/>',
        '<rsc_order id="order" first="ip" then="receiver-vmail-a"/>',
        '<rsc_location id="unrelated" rsc="unrelated-ip" node="b" score="-INFINITY"/>',
    ],
)
def test_automatic_all_nodes_when_unrestricted(tmp_path, constraints):
    manifest = auto_manifest(tmp_path)
    xml = with_constraints(constraints).replace(
        "</group></resources>",
        "<"
        + '/group><primitive id="unrelated-ip" class="ocf" provider="heartbeat" type="IPaddr2"/></resources>',
    )
    assert exported_hosts(tmp_path, manifest, xml) == {"cluster-a", "cluster-b", "cluster-c"}


def test_group_and_resource_hard_bans_are_combined(tmp_path):
    manifest = auto_manifest(tmp_path)
    xml = with_constraints(
        '<rsc_location id="group-ban" rsc="applications" node="c" score="-INFINITY"/>'
        '<rsc_location id="app-ban" rsc="receiver-vmail-a" node="b" score="-INFINITY"/>'
        '<rsc_location id="prefer" rsc="applications" node="b" score="INFINITY"/>'
    )
    assert exported_hosts(tmp_path, manifest, xml) == {"cluster-a"}


@pytest.mark.parametrize(
    ("constraints", "reason"),
    [
        (
            '<rsc_location id="rule" rsc="applications"><rule id="rule-1" score="-INFINITY"><expression id="expr" attribute="attribute" operation="eq" value="sensitive"/></rule></rsc_location>',
            "complex location",
        ),
        (
            '<rsc_colocation id="colo" rsc="applications" with-rsc="ip" score="INFINITY"/>',
            "colocation or ticket",
        ),
        ('<rsc_ticket id="ticket" rsc="receiver-vmail-a" ticket="site"/>', "colocation or ticket"),
        (
            '<rsc_location id="regex" rsc-pattern="receiver.*" node="c" score="-INFINITY"/>',
            "pattern, tag or constraint reference",
        ),
        (
            '<rsc_location id="discovery" rsc="applications" node="a" score="0" resource-discovery="exclusive"/>',
            "complex location",
        ),
        (
            '<rsc_location id="cli-ban-test" rsc="receiver-vmail-a" node="a" score="-INFINITY"/>',
            "complex location",
        ),
        (
            '<rsc_location id="sibling-ban" rsc="ip" node="a" score="-INFINITY"/>',
            "sibling group member",
        ),
        (
            '<rsc_location id="huge" rsc="receiver-vmail-a" node="a" score="-1000000"/>',
            "unsupported location score",
        ),
        (
            '<rsc_location id="neg-a" rsc="receiver-vmail-a" node="a" score="-600000"/><rsc_location id="neg-b" rsc="applications" node="a" score="-600000"/>',
            "combined negative scores",
        ),
        (
            "".join(
                f'<rsc_location id="ban-{n}" rsc="applications" node="{n}" score="-INFINITY"/>'
                for n in "abc"
            ),
            "all members are banned",
        ),
    ],
)
def test_complex_or_ambiguous_placement_requires_explicit_review(tmp_path, constraints, reason):
    manifest = auto_manifest(tmp_path)
    xml = with_constraints(constraints)
    with pytest.raises(export.ExportError, match=reason) as error:
        convert(tmp_path, manifest, xml)
    assert "sensitive" not in str(error.value)
    # Explicit resource override supersedes automatic inference.
    manifest["resources"]["receiver-vmail-a"]["nodes"] = ["a", "b"]
    assert exported_hosts(tmp_path, manifest, xml) == {"cluster-a", "cluster-b"}


def test_opt_in_cluster_and_clone_require_explicit_review(tmp_path):
    manifest = auto_manifest(tmp_path)
    xml = with_constraints("").replace(
        "<configuration>",
        '<configuration><crm_config><cluster_property_set id="props"><nvpair id="symmetric" name="symmetric-cluster" value="false"/></cluster_property_set></crm_config>',
    )
    with pytest.raises(export.ExportError, match="cluster is opt-in"):
        convert(tmp_path, manifest, xml)
    xml = (
        with_constraints("")
        .replace('<group id="applications">', '<clone id="replicas"><group id="applications">')
        .replace("</group></resources>", "</group></clone></resources>")
    )
    with pytest.raises(export.ExportError, match="resource wrapper"):
        convert(tmp_path, manifest, xml)


def test_automatic_placement_independent_of_current_status(tmp_path):
    manifest = auto_manifest(tmp_path)
    xml = with_constraints("")
    assert convert(tmp_path, manifest, xml) == convert(
        tmp_path,
        manifest,
        xml.replace("<status/>", '<status><node_state uname="b" in_ccm="true"/></status>'),
    )


def test_group_ban_does_not_restrict_unrelated_standalone_service(tmp_path):
    manifest = auto_manifest(tmp_path)
    xml = with_constraints(
        '<rsc_location id="group-ban" rsc="applications" node="c" score="-INFINITY"/>'
    ).replace(
        "</group></resources>",
        '</group><primitive id="standalone" class="ocf" provider="heartbeat" type="docker"/></resources>',
    )
    manifest["resources"]["standalone"] = {
        "nodes": None,
        "parser_id": "parser-utc",
        "active_path": "/var/log/mc/standalone.log",
    }
    document = convert(tmp_path, manifest, xml)
    assert {
        p["pcs_resource_name"]
        for p in document["_meta"]["hostvars"]["cluster-c"]["inspector_processes"]
    } == {"standalone"}
    assert len(document["_meta"]["hostvars"]["cluster-a"]["inspector_processes"]) == 2


def test_nonstandard_group_colocation_default_requires_review(tmp_path):
    manifest = auto_manifest(tmp_path)
    xml = with_constraints("").replace(
        "<configuration>",
        '<configuration><rsc_defaults><meta_attributes id="defaults"><nvpair id="colocated" name="colocated" value="false"/></meta_attributes></rsc_defaults>',
    )
    with pytest.raises(export.ExportError, match="nonstandard group colocation"):
        convert(tmp_path, manifest, xml)


def test_default_conversion_exports_candidates_and_reports_unresolved_resources(tmp_path):
    manifest = auto_manifest(tmp_path)
    manifest["resources"]["receiver-vmail-a"]["parser_id"] = ""
    xml = with_constraints(
        '<rsc_colocation id="colo" rsc="applications" with-rsc="ip" score="INFINITY"/>'
    ).replace(
        "</group></resources>",
        '</group><primitive id="unconfigured" class="ocf" provider="heartbeat" type="docker"/></resources>',
    )
    # A newly listed Docker resource without options can be reported rather than
    # blocking the valid service. No filename or parser format is fabricated.
    review = []
    document = export.convert(
        xml,
        manifest,
        tmp_path,
        PurePosixPath("/opt/mc/etc"),
        PurePosixPath("/var/log/mc"),
        strict=False,
        review=review,
    )
    assert all(
        len(host["inspector_processes"]) == 1 for host in document["_meta"]["hostvars"].values()
    )
    assert all(
        host["inspector_processes"][0]["log_source"]["parser_id"] == "parser-review"
        for host in document["_meta"]["hostvars"].values()
    )
    by_id = {r["resource_id"]: r for r in review}
    assert by_id["receiver-vmail-a"]["placement"] == "uncertain_all_members"
    assert by_id["receiver-vmail-a"]["candidate_nodes"] == ["a", "b", "c"]
    assert by_id["receiver-vmail-a"]["status"] == "exported"
    assert "not confirmed PCS eligibility" in by_id["receiver-vmail-a"]["warnings"][0]
    assert by_id["unconfigured"]["status"] == "unresolved"
    assert "run_cmd/run_opts" in by_id["unconfigured"]["reason"]
    assert "do-not-export" not in json.dumps([document, review])
    assert (
        len(
            parse_inventory("inventory.json", json.dumps(document).encode(), "canonical_json")[
                "hosts"
            ]
        )
        == 3
    )


def test_default_cli_creates_partial_inventory_and_review_sidecar(tmp_path, monkeypatch, capsys):
    manifest = auto_manifest(tmp_path)
    manifest["resources"]["receiver-vmail-a"]["parser_id"] = ""
    xml = with_constraints(
        '<rsc_colocation id="colo" rsc="applications" with-rsc="ip" score="INFINITY"/>'
    ).replace(
        "</group></resources>",
        '</group><primitive id="unconfigured" class="ocf" provider="heartbeat" type="docker"/></resources>',
    )
    manifest["resources"]["unconfigured"] = {"nodes": None, "parser_id": ""}
    cib = tmp_path / "cib.xml"
    cib.write_text(xml, encoding="utf-8")
    placement = tmp_path / "placement.json"
    placement.write_text(json.dumps(manifest), encoding="utf-8")
    output = tmp_path / "inventory.json"
    args = [
        "export",
        "--cib",
        str(cib),
        "--manifest",
        str(placement),
        "--snapshot",
        str(tmp_path),
        "--output",
        str(output),
    ]
    monkeypatch.setattr("sys.argv", args)
    assert export.main() == 0
    report_path = tmp_path / "inventory.review.json"
    report = json.loads(report_path.read_text())
    assert report["partial"] and report["requires_review"]
    assert report["summary"] == {
        "selected": 2,
        "exported": 1,
        "excluded": 0,
        "unresolved": 1,
        "uncertain_placement": 1,
        "physical_sources": 3,
    }
    assert "Exported 1 of 2 resources" in capsys.readouterr().err
    original = output.read_bytes(), report_path.read_bytes()
    assert export.main() == 1
    assert original == (output.read_bytes(), report_path.read_bytes())
    strict_output = tmp_path / "strict.json"
    monkeypatch.setattr("sys.argv", args[:-1] + [str(strict_output), "--strict"])
    assert export.main() == 1
    assert not strict_output.exists()
    assert not (tmp_path / "strict.review.json").exists()


def test_non_strict_still_respects_simple_ban_and_explicit_exclusion(tmp_path):
    manifest = auto_manifest(tmp_path)
    manifest["resources"]["receiver-vmail-a"]["parser_id"] = ""
    report = []
    doc = export.convert(
        CIB,
        manifest,
        tmp_path,
        PurePosixPath("/opt/mc/etc"),
        PurePosixPath("/var/log/mc"),
        strict=False,
        review=report,
    )
    assert report[0]["placement"] == "static_candidates"
    assert report[0]["candidate_nodes"] == ["a", "b"]
    assert not doc["_meta"]["hostvars"]["cluster-c"]["inspector_processes"]
    manifest["resources"]["receiver-vmail-a"]["nodes"] = []
    report = []
    doc = export.convert(
        CIB,
        manifest,
        tmp_path,
        PurePosixPath("/opt/mc/etc"),
        PurePosixPath("/var/log/mc"),
        strict=False,
        review=report,
    )
    assert report[0]["status"] == "excluded"
    assert all(not host["inspector_processes"] for host in doc["_meta"]["hostvars"].values())


def test_cli_cannot_emit_partial_inventory_without_review_report(tmp_path, monkeypatch, capsys):
    manifest = auto_manifest(tmp_path)
    cib = tmp_path / "cib.xml"
    cib.write_text(CIB, encoding="utf-8")
    placement = tmp_path / "placement.json"
    placement.write_text(json.dumps(manifest), encoding="utf-8")
    output = tmp_path / "inventory.json"
    report = tmp_path / "inventory.review.json"
    report.write_bytes(b"previous review")
    monkeypatch.setattr(
        "sys.argv",
        [
            "export",
            "--cib",
            str(cib),
            "--manifest",
            str(placement),
            "--snapshot",
            str(tmp_path),
            "--output",
            str(output),
        ],
    )
    assert export.main() == 1
    assert "Review report file already exists" in capsys.readouterr().err
    assert not output.exists()
    assert report.read_bytes() == b"previous review"


def test_real_cib_style_discovery_never_and_finite_colocation(tmp_path):
    manifest = auto_manifest(tmp_path)
    xml = with_constraints(
        '<rsc_location id="ban-b" rsc="applications" node="b" score="-INFINITY" resource-discovery="never"/>'
        '<rsc_location id="ban-c" rsc="receiver-vmail-a" node="c" score="-INFINITY" resource-discovery="never"/>'
        '<rsc_colocation id="prefer" rsc="applications" with-rsc="ip" score="1000"/>'
    )
    assert exported_hosts(tmp_path, manifest, xml) == {"cluster-a"}
    hard = xml.replace('score="1000"', 'score="INFINITY"')
    report = []
    doc = export.convert(
        hard,
        manifest,
        tmp_path,
        PurePosixPath("/opt/mc/etc"),
        PurePosixPath("/var/log/mc"),
        strict=False,
        review=report,
    )
    assert report[0]["placement"] == "uncertain_static_candidates"
    assert report[0]["candidate_nodes"] == ["a"]
    assert len(doc["_meta"]["hostvars"]["cluster-a"]["inspector_processes"]) == 1


@pytest.mark.parametrize(
    "content",
    [
        "unrelated malformed line\n[other]\nvalue=one\nvalue=two\n[logging]\ntype=file:debug:/container/log/vmail.log,syslog:info:local1\n",
        "not ini\nlog4j.appender.MAIN.File=/container/log/vmail.log\n",
        "appender.main.type=RollingFile\nappender.main.fileName=/container/log/vmail.log\nappender.main.filePattern=/container/log/vmail.%d.log.gz",
        '<Configuration><Appenders><RollingFile name="Main" fileName="/container/log/vmail.log" filePattern="ignored"/></Appenders></Configuration>',
        '<configuration><appender name="MAIN"><file>/container/log/vmail.log</file></appender></configuration>',
    ],
)
def test_logging_only_parsing_ignores_unrelated_syntax(tmp_path, content):
    manifest = fixture(tmp_path)
    (tmp_path / "receiver.conf").write_text(content, encoding="utf-8")
    doc = convert(tmp_path, manifest)
    assert (
        doc["_meta"]["hostvars"]["cluster-a"]["inspector_processes"][0]["log_source"]["active_path"]
        == "/var/log/mc/vmail.log"
    )


def test_mariadb_config_flag_and_literal_error_log(tmp_path):
    manifest = fixture(tmp_path)
    xml = CIB.replace(
        '<nvpair id="cmd" name="run_cmd" value=" -c /container/etc/receiver.conf start "/>',
        '<nvpair id="image" name="image" value="registry.invalid/mariadb:1"/><nvpair id="cmd" name="run_cmd" value="--defaults-extra-file=/container/etc/receiver.conf"/>',
    )
    (tmp_path / "receiver.conf").write_text(
        "[mysqld]\nlog_error=/container/log/vmail.log\n", encoding="utf-8"
    )
    assert (
        convert(tmp_path, manifest, xml)["_meta"]["hostvars"]["cluster-a"]["inspector_processes"][
            0
        ]["log_source"]["active_path"]
        == "/var/log/mc/vmail.log"
    )


def test_existing_exact_name_fallback_stat_only_and_ambiguity(tmp_path):
    manifest = fixture(tmp_path)
    (tmp_path / "receiver.conf").write_text("unrecognized format", encoding="utf-8")
    logs = tmp_path / "logs"
    logs.mkdir()
    # Distinct unrelated files are never scanned or imported.
    (logs / "unrelated.log").write_text("unrelated confidential log", encoding="utf-8")
    report = []
    doc = export.convert(
        CIB,
        manifest,
        tmp_path,
        PurePosixPath("/opt/mc/etc"),
        PurePosixPath("/var/log/mc"),
        strict=False,
        review=report,
        log_snapshot=logs,
    )
    assert report[0]["status"] == "unresolved"
    assert not doc["_meta"]["hostvars"]["cluster-a"]["inspector_processes"]
    (logs / "receiver.log").write_text("contents must not be read", encoding="utf-8")
    report = []
    doc = export.convert(
        CIB,
        manifest,
        tmp_path,
        PurePosixPath("/opt/mc/etc"),
        PurePosixPath("/var/log/mc"),
        strict=False,
        review=report,
        log_snapshot=logs,
    )
    assert report[0]["log_path_provenance"] == "existing_exact_name_candidate"
    assert report[0]["active_path"] == "/var/log/mc/receiver.log"
    assert "contents must not be read" not in json.dumps([doc, report])
    (logs / "receiver-vmail-a.log").write_text("other", encoding="utf-8")
    report = []
    doc = export.convert(
        CIB,
        manifest,
        tmp_path,
        PurePosixPath("/opt/mc/etc"),
        PurePosixPath("/var/log/mc"),
        strict=False,
        review=report,
        log_snapshot=logs,
    )
    assert report[0]["status"] == "unresolved"
    assert "Multiple existing" in report[0]["reason"]
    assert not doc["_meta"]["hostvars"]["cluster-a"]["inspector_processes"]


def test_permission_denied_recovers_only_from_exact_file_metadata(tmp_path, monkeypatch):
    manifest = fixture(tmp_path)
    orig = export.read_text

    def denied(path, limit):
        if path.name == "receiver.conf":
            raise PermissionError("sensitive exception")
        return orig(path, limit)

    monkeypatch.setattr(export, "read_text", denied)
    logs = tmp_path / "logs"
    logs.mkdir()
    (logs / "receiver.log").touch()
    report = []
    export.convert(
        CIB,
        manifest,
        tmp_path,
        PurePosixPath("/opt/mc/etc"),
        PurePosixPath("/var/log/mc"),
        strict=False,
        review=report,
        log_snapshot=logs,
    )
    assert report[0]["status"] == "exported"
    assert "not readable" in report[0]["warnings"][0]
    assert "sensitive exception" not in json.dumps(report)


def test_explicit_syslog_or_multiple_file_declarations_never_name_fallback(tmp_path):
    manifest = fixture(tmp_path)
    logs = tmp_path / "logs"
    logs.mkdir()
    (logs / "receiver.log").touch()
    for content in (
        "[logging]\ntype=syslog:info:local1\n",
        "[logging]\ntype=file:debug:/container/log/one.log,file:debug:/container/log/two.log",
        "appender.main.fileName=/container/log/${unsafe}.log\n",
    ):
        (tmp_path / "receiver.conf").write_text(content, encoding="utf-8")
        report = []
        doc = export.convert(
            CIB,
            manifest,
            tmp_path,
            PurePosixPath("/opt/mc/etc"),
            PurePosixPath("/var/log/mc"),
            strict=False,
            review=report,
            log_snapshot=logs,
        )
        assert report[0]["status"] == "unresolved"
        assert not doc["_meta"]["hostvars"]["cluster-a"]["inspector_processes"]


def test_name_fallback_collisions_never_create_duplicate_services(tmp_path):
    manifest = fixture(tmp_path)
    (tmp_path / "receiver.conf").write_text("unrecognized format", encoding="utf-8")
    logs = tmp_path / "logs"
    logs.mkdir()
    (logs / "receiver.log").touch()
    xml = CIB.replace(
        "</group></resources>",
        '<primitive id="second" class="ocf" provider="heartbeat" type="docker"/></group></resources>',
    )
    manifest["resources"]["second"] = {
        "nodes": ["a"],
        "parser_id": "parser-utc",
        "active_path": "/var/log/mc/receiver.log",
    }
    report = []
    doc = export.convert(
        xml,
        manifest,
        tmp_path,
        PurePosixPath("/opt/mc/etc"),
        PurePosixPath("/var/log/mc"),
        strict=False,
        review=report,
        log_snapshot=logs,
    )
    by_id = {r["resource_id"]: r for r in report}
    assert by_id["receiver-vmail-a"]["status"] == "unresolved"
    assert "overlaps another" in by_id["receiver-vmail-a"]["reason"]
    assert [p["id"] for p in doc["_meta"]["hostvars"]["cluster-a"]["inspector_processes"]] == [
        "second"
    ]


def test_reuse_same_cib_review_evidence_from_other_node(tmp_path):
    manifest = fixture(tmp_path)
    (tmp_path / "receiver.conf").write_text("unknown format", encoding="utf-8")
    logs = tmp_path / "logs"
    logs.mkdir()
    (logs / "receiver.log").touch()
    nodes, resources, groups, config = export.docker_inventory(CIB)
    _ = nodes, resources, groups
    old_review = []
    export.convert(
        CIB,
        manifest,
        tmp_path,
        PurePosixPath("/opt/mc/etc"),
        PurePosixPath("/var/log/mc"),
        strict=False,
        review=old_review,
        log_snapshot=logs,
    )
    document = {
        "format": "system-inspector-pcs-review",
        "schema_version": "1.0",
        "cluster_id": "test",
        "configuration_sha256": export.configuration_digest(config),
        "resources": old_review,
    }
    new_review = []
    # No config declaration/local log metadata here: use unique valid evidence.
    result = export.convert(
        CIB,
        manifest,
        tmp_path,
        PurePosixPath("/opt/mc/etc"),
        PurePosixPath("/var/log/mc"),
        strict=False,
        review=new_review,
        reuse_reports=[document],
    )
    assert new_review[0]["log_path_provenance"] == "reused_review_evidence"
    assert len(result["_meta"]["hostvars"]["cluster-a"]["inspector_processes"]) == 1
    conflict = json.loads(json.dumps(document))
    conflict["resources"][0]["active_path"] = "/var/log/mc/receiver-vmail-a.log"
    new_review = []
    result = export.convert(
        CIB,
        manifest,
        tmp_path,
        PurePosixPath("/opt/mc/etc"),
        PurePosixPath("/var/log/mc"),
        strict=False,
        review=new_review,
        reuse_reports=[document, conflict],
    )
    assert "Conflicting log paths" in new_review[0]["reason"]
    assert not result["_meta"]["hostvars"]["cluster-a"]["inspector_processes"]
    conflict["configuration_sha256"] = "wrong"
    with pytest.raises(export.ExportError, match="identical CIB"):
        export.convert(
            CIB,
            manifest,
            tmp_path,
            PurePosixPath("/opt/mc/etc"),
            PurePosixPath("/var/log/mc"),
            strict=False,
            review=[],
            reuse_reports=[conflict],
        )


def test_cups_conventional_error_log_candidate_preserves_single_source(tmp_path, monkeypatch):
    manifest = fixture(tmp_path)
    xml = CIB.replace(
        '<nvpair id="cmd" name="run_cmd" value=" -c /container/etc/receiver.conf start "/>',
        '<nvpair id="image" name="image" value="registry.invalid/cups:1"/><nvpair id="cmd" name="run_cmd" value="-f -c /container/etc/receiver.conf"/>',
    )
    original = export.read_text

    def denied(path, limit):
        if path.name == "receiver.conf":
            raise PermissionError("not readable")
        return original(path, limit)

    monkeypatch.setattr(export, "read_text", denied)
    logs = tmp_path / "logs"
    logs.mkdir()
    for name in ("error_log", "access_log", "page_log"):
        (logs / name).touch()
    review = []
    result = export.convert(
        xml,
        manifest,
        tmp_path,
        PurePosixPath("/opt/mc/etc"),
        PurePosixPath("/var/log/mc"),
        strict=False,
        review=review,
        log_snapshot=logs,
    )
    assert review[0]["active_path"] == "/var/log/mc/error_log"
    assert len(result["_meta"]["hostvars"]["cluster-a"]["inspector_processes"]) == 1


def dedicated_fixture(tmp_path):
    manifest = fixture(tmp_path)
    xml = CIB.replace('value=" -c /container/etc/receiver.conf start "', 'value=""').replace(
        "/var/log/mc:/container/log", "/var/log/mc/private:/container/log"
    )
    logs = tmp_path / "logs"
    (logs / "private").mkdir(parents=True)
    return manifest, xml, logs


def test_dedicated_no_config_mount_only_one_plain_log(tmp_path):
    manifest, xml, logs = dedicated_fixture(tmp_path)
    (logs / "private" / "actual.log").touch()
    (logs / "private" / "actual.log.1").touch()
    (logs / "private" / "actual.20261206.log").touch()
    (logs / "private" / "child").mkdir()
    (logs / "private" / "child" / "unknown.log").touch()
    report = []
    result = export.convert(
        xml,
        manifest,
        tmp_path,
        PurePosixPath("/opt/mc/etc"),
        PurePosixPath("/var/log/mc"),
        strict=False,
        review=report,
        log_snapshot=logs,
    )
    assert report[0]["log_path_provenance"] == "dedicated_mount_candidate"
    assert report[0]["active_path"] == "/var/log/mc/private/actual.log"
    assert len(result["_meta"]["hostvars"]["cluster-a"]["inspector_processes"]) == 1
    (logs / "private" / "second.log").touch()
    report = []
    result = export.convert(
        xml,
        manifest,
        tmp_path,
        PurePosixPath("/opt/mc/etc"),
        PurePosixPath("/var/log/mc"),
        strict=False,
        review=report,
        log_snapshot=logs,
    )
    assert "Multiple existing plain log files" in report[0]["reason"]
    assert not result["_meta"]["hostvars"]["cluster-a"]["inspector_processes"]


def test_dedicated_scan_rejects_shared_ancestor_and_limits(tmp_path):
    manifest, xml, logs = dedicated_fixture(tmp_path)
    (logs / "private" / "actual.log").touch()
    overlap = xml.replace(
        "</group></resources>",
        '<primitive id="other" class="ocf" provider="heartbeat" type="docker"><instance_attributes id="otherattrs"><nvpair id="otheropts" name="run_opts" value="-v /var/log/mc:/logs"/></instance_attributes></primitive></group></resources>',
    )
    manifest["resources"]["other"] = {"nodes": []}
    report = []
    export.convert(
        overlap,
        manifest,
        tmp_path,
        PurePosixPath("/opt/mc/etc"),
        PurePosixPath("/var/log/mc"),
        strict=False,
        review=report,
        log_snapshot=logs,
    )
    assert "No exclusive dedicated" in next(
        r["reason"] for r in report if r["resource_id"] == "receiver-vmail-a"
    )
    del manifest["resources"]["other"]
    for index in range(256):
        (logs / "private" / f"metadata-{index}.txt").touch()
    report = []
    export.convert(
        xml,
        manifest,
        tmp_path,
        PurePosixPath("/opt/mc/etc"),
        PurePosixPath("/var/log/mc"),
        strict=False,
        review=report,
        log_snapshot=logs,
    )
    assert "256 metadata entries" in report[0]["reason"]


def test_missing_log_bind_gets_distinct_diagnostic(tmp_path):
    manifest, xml, logs = dedicated_fixture(tmp_path)
    xml = xml.replace(" -v /var/log/mc/private:/container/log", "")
    report = []
    export.convert(
        xml,
        manifest,
        tmp_path,
        PurePosixPath("/opt/mc/etc"),
        PurePosixPath("/var/log/mc"),
        strict=False,
        review=report,
        log_snapshot=logs,
    )
    assert "No explicit host log bind" in report[0]["reason"]


def test_reimport_replaces_old_host_prefix_without_changing_physical_or_logical_identity(tmp_path):
    from test_inventory_reconcile import config, mapping, merge, rows

    manifest = fixture(tmp_path)
    manifest["resources"]["receiver-vmail-a"]["parser_id"] = "parser-iso-utc"
    clean = convert(tmp_path, manifest)
    old = json.loads(json.dumps(clean))
    for alias, node in old["_meta"]["hostvars"].items():
        for process in node["inspector_processes"]:
            process["name"] = f"{alias}: {process['id']}"
    selected = mapping(group_to_subsystem={}, tag_only_groups=["pcs-cluster-test"])
    first = merge(
        config(), parse_inventory("old.json", json.dumps(old).encode(), "canonical_json"), selected
    )
    assert first["can_commit"], first["conflicts"]
    hosts, processes = rows(first)
    current = first["config"]
    second = merge(
        current,
        parse_inventory("clean.json", json.dumps(clean).encode(), "canonical_json"),
        selected,
        hosts,
        processes,
    )
    assert second["can_commit"], second["conflicts"]
    renamed = second["config"]
    assert {p["name"] for p in renamed["processes"]} == {"receiver-vmail-a"}
    assert {(p["id"], p["server_id"]) for p in renamed["processes"]} == {
        (p["id"], p["server_id"]) for p in current["processes"]
    }
    assert renamed["logical_processes"] == current["logical_processes"]
    assert renamed["views"] == current["views"]
