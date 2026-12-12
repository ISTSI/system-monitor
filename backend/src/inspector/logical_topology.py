"""Logical process grouping; never infer identity from display names or placement."""

import copy
import hashlib
import json
import math
import re
import unicodedata
from collections import deque
from uuid import uuid4


def pcs_key(process: dict, servers: dict) -> tuple[str, str] | None:
    tags = servers[process["server_id"]]["tags"]
    clusters = [t[12:] for t in tags if re.fullmatch(r"pcs-cluster-[A-Za-z0-9][A-Za-z0-9_.:-]*", t)]
    resource = process.get("pcs_resource_name")
    if (
        len(clusters) == 1
        and resource
        and resource.strip()
        and len(resource) <= 512
        and not any(unicodedata.category(c) == "Cc" for c in resource)
    ):
        return clusters[0], resource
    return None


def resource_group(logical: dict, physical: dict, servers: dict) -> tuple[str | None, bool]:
    """Return agreed CIB group metadata; omitted old fields are unknown.

    A logical process with deliberately mixed resource or cluster membership
    must not inherit an automatic PCS group from just one of its instances.
    Explicit standalone (null) contradicts a named group.
    """
    key = (logical["pcs_cluster"], logical["pcs_resource"])
    if key[0] is None:
        return None, False
    instances = [physical[pid] for pid in logical["instance_ids"]]
    if any(pcs_key(p, servers) != key for p in instances):
        return None, False
    declared = {p["pcs_resource_group"] for p in instances if "pcs_resource_group" in p}
    if len(declared) > 1:
        return None, True
    return next(iter(declared), None), False


def resource_group_conflicts(config: dict) -> list[str]:
    physical = {p["id"]: p for p in config["processes"]}
    servers = {s["id"]: s for s in config["servers"]}
    return [
        g["id"]
        for g in config.get("logical_processes", [])
        if resource_group(g, physical, servers)[1]
    ]


def materialize(config: dict, *, convert_flows: list[dict] | None = None) -> dict:
    """Preserve an explicit grouping; add only previously unassigned instances.

    A legacy document gets a deterministic, non-destructive conversion. Existing
    legacy flow IDs/metadata remain in the legacy section for v2 interchange.
    Distinct legacy transfers are not silently collapsed.
    """
    value = copy.deepcopy(config)
    legacy = "logical_processes" not in value
    groups = value.setdefault("logical_processes", [])
    flows = value.setdefault("logical_flows", [])
    used = {
        item["id"]
        for key in (
            "subsystems",
            "servers",
            "processes",
            "connections",
            "parsers",
            "flows",
            "views",
            "logical_processes",
            "logical_flows",
        )
        for item in value.get(key, [])
    }
    names = {g["name"].casefold() for g in groups}
    members = {pid: g["id"] for g in groups for pid in g["instance_ids"]}
    keyed = {
        (g["pcs_cluster"], g["pcs_resource"]): g for g in groups if g["pcs_cluster"] is not None
    }
    servers = {s["id"]: s for s in value["servers"]}

    def identifier(prefix: str, key: object) -> str:
        digest = hashlib.sha256(json.dumps(key, ensure_ascii=True).encode()).hexdigest()
        candidate = f"{prefix}-{digest}" if legacy else f"{prefix}-{uuid4()}"
        salt = 0
        while candidate in used:
            salt += 1
            candidate = (
                f"{prefix}-{hashlib.sha256(f'{digest}:{salt}'.encode()).hexdigest()}"
                if legacy
                else f"{prefix}-{uuid4()}"
            )
        used.add(candidate)
        return candidate

    def unique_name(base: str) -> str:
        base = base[:256]
        name = base
        i = 2
        while name.casefold() in names:
            suffix = f" ({i})"
            name = base[: 256 - len(suffix)] + suffix
            i += 1
        names.add(name.casefold())
        return name

    for process in sorted(value["processes"], key=lambda p: p["id"]):
        if process["id"] in members:
            continue
        key = pcs_key(process, servers)
        group = keyed.get(key) if key else None
        if group is None:
            n = len(groups)
            group = dict(
                id=identifier("logical", key or process["id"]),
                name=unique_name(key[1] if key else process["name"]),
                description=process["description"] if not key else "",
                instance_ids=[],
                pcs_cluster=key[0] if key else None,
                pcs_resource=key[1] if key else None,
                x=(n % 5) * 320,
                y=(n // 5) * 160,
            )
            groups.append(group)
            if key:
                keyed[key] = group
        group["instance_ids"].append(process["id"])
        members[process["id"]] = group["id"]

    physical = {p["id"]: p for p in value["processes"]}
    for group in groups:
        declared_group, _conflict = resource_group(group, physical, servers)
        if declared_group is None:
            group.pop("pcs_resource_group", None)
        else:
            group["pcs_resource_group"] = declared_group

    if legacy or convert_flows:
        flow_names = {f["name"].casefold() for f in flows}
        for flow in value["flows"] if legacy else convert_flows or []:
            name = flow["name"]
            suffix = 2
            while name.casefold() in flow_names:
                name = flow["name"][:240] + f" ({suffix})"
                suffix += 1
            flow_names.add(name.casefold())
            flows.append(
                dict(
                    id=identifier("logical-flow", flow["id"]),
                    name=name,
                    description=flow["description"],
                    protocol=flow["protocol"],
                    source_id=members[flow["source_process_id"]],
                    target_id=members[flow["target_process_id"]],
                )
            )
    if legacy and groups:
        # Put dependency paths in reading order rather than sorting cards by
        # physical instance IDs. Cycles are retained and placed deterministically.
        incoming = {g["id"]: 0 for g in groups}
        outgoing: dict[str, list[str]] = {g["id"]: [] for g in groups}
        for flow in flows:
            source, target = flow["source_id"], flow["target_id"]
            if source != target:
                outgoing[source].append(target)
                incoming[target] += 1
        ready = deque(g["id"] for g in groups if incoming[g["id"]] == 0)
        order = []
        while ready:
            source = ready.popleft()
            order.append(source)
            for target in outgoing[source]:
                incoming[target] -= 1
                if incoming[target] == 0:
                    ready.append(target)
        visited = set(order)
        order.extend(g["id"] for g in groups if g["id"] not in visited)
        positions = {identifier: index for index, identifier in enumerate(order)}
        columns = min(6, max(2, math.ceil(math.sqrt(len(groups) * 1.5))))
        for group in groups:
            index = positions[group["id"]]
            group["x"], group["y"] = (index % columns) * 320, (index // columns) * 160
    return value


def prepare(config: dict, previous: dict | None = None) -> dict:
    """Upgrade a legacy write without overwriting an existing logical topology.

    New legacy transfers receive a logical equivalent; an explicit logical
    deletion is not resurrected merely because the archived physical flow is
    still present. The caller validates the old and resulting documents.
    """
    if previous is None or "logical_processes" in config or "logical_processes" not in previous:
        return materialize(config)
    value = copy.deepcopy(config)
    value["logical_processes"] = copy.deepcopy(previous["logical_processes"])
    value["logical_flows"] = copy.deepcopy(previous["logical_flows"])
    if "logical_group_sizes" in previous:
        value["logical_group_sizes"] = copy.deepcopy(previous["logical_group_sizes"])
    retained = {p["id"] for p in value["processes"]}
    for group in value["logical_processes"]:
        group["instance_ids"] = [pid for pid in group["instance_ids"] if pid in retained]
    old_flow_ids = {f["id"] for f in previous["flows"]}
    return materialize(
        value, convert_flows=[f for f in value["flows"] if f["id"] not in old_flow_ids]
    )
