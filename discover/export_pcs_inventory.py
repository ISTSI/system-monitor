"""Offline PCS Docker inventory converter. Never contacts a cluster or runs commands."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shlex
import stat
import sys
import xml.etree.ElementTree as ET
from pathlib import Path, PurePosixPath

MAX_INPUT = 10 * 1024 * 1024
MAX_CONFIG = 256 * 1024
ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}\Z")


class ExportError(ValueError):
    pass


class LogEvidenceUnavailable(ExportError):
    """No usable configured file declaration; a bounded name match may help."""


class LogCandidateAbsent(ExportError):
    """No exact filename exists; a dedicated mount may provide evidence."""


def identifier(value):
    if not isinstance(value, str) or not ID.fullmatch(value):
        raise ExportError("Invalid identifier.")
    return value


def read_text(path, limit):
    if not stat.S_ISREG(path.lstat().st_mode):
        raise ExportError("Input must be a regular, non-symlink file.")
    with path.open("rb") as stream:
        raw = stream.read(limit + 1)
    if len(raw) > limit:
        raise ExportError("Input exceeds size limit.")
    return raw.decode("utf-8-sig")


def read_cli_input(path, label):
    """Identify the failing input without displaying potentially private contents."""
    try:
        return read_text(path, MAX_INPUT)
    except FileNotFoundError:
        raise ExportError(
            f"{label} file not found; check the working directory and filename."
        ) from None
    except PermissionError:
        raise ExportError(
            f"{label} file is not readable by the current account."
        ) from None
    except UnicodeDecodeError:
        raise ExportError(f"{label} file is not valid UTF-8.") from None
    except ExportError as exc:
        raise ExportError(f"{label}: {exc}") from None
    except OSError:
        raise ExportError(f"{label} file could not be read.") from None


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ExportError("Duplicate manifest field.")
        result[key] = value
    return result


def fields(value, required, optional=()):
    if (
        not isinstance(value, dict)
        or not set(required) <= value.keys()
        or value.keys() - set(required) - set(optional)
    ):
        raise ExportError("Missing or unsupported manifest fields.")


def path_value(value):
    if (
        not isinstance(value, str)
        or len(value) > 4096
        or not value.startswith("/")
        or any(c in value for c in "\\*?[]$\x00\r\n")
        or ".." in value.split("/")
        or "//" in value
    ):
        raise ExportError("Expected literal absolute POSIX path.")
    return PurePosixPath(value)


def docker_inventory(xml):
    if re.search(r"<!\s*(?:DOCTYPE|ENTITY)", xml, re.IGNORECASE):
        raise ExportError("XML declarations defining entities/DTDs are unsupported.")
    try:
        root = ET.fromstring(xml)
    except ET.ParseError as exc:
        line, column = exc.position
        raise ExportError(
            f"CIB is not valid XML (line {line}, column {column}); check the exported file."
        ) from None
    if root.tag != "cib":
        raise ExportError("Expected a PCS CIB snapshot.")
    config = root.find("configuration")
    if config is None or config.find("resources") is None:
        raise ExportError("Missing CIB configuration/resources.")
    nodes = {
        identifier(n.get("uname"))
        for n in config.findall("nodes/node")
        if n.get("type", "member") in {"member", "normal"}
    }
    resources = {}
    for primitive in config.findall("resources//primitive"):
        if tuple(primitive.get(k) for k in ("class", "provider", "type")) != (
            "ocf",
            "heartbeat",
            "docker",
        ):
            continue
        rid = identifier(primitive.get("id"))
        if rid in resources:
            raise ExportError("Duplicate Docker resource identity.")
        resources[rid] = primitive
    groups = {}
    for group in config.findall("resources//group"):
        name = identifier(group.get("id"))
        if name in groups:
            raise ExportError("Duplicate PCS group identity.")
        members = {p.get("id") for p in group.findall("primitive")}
        groups[name] = members & resources.keys()
    return nodes, resources, groups, config


def docker_resources(xml):
    nodes, resources, _, _ = docker_inventory(xml)
    return nodes, resources


class PlacementResolver:
    """Conservative static subset, not a Pacemaker scheduler or status probe."""

    def __init__(self, config, nodes):
        self.nodes = nodes
        self.parents = {child: parent for parent in config.iter() for child in parent}
        self.elements = {
            element.get("id"): element
            for element in config.find("resources").iter()
            if element.tag
            in {"primitive", "group", "clone", "master", "bundle", "template"}
        }
        self.by_resource = {}
        self.unknown = False
        self.opt_out = True
        self.default_group_colocation_unknown = any(
            block.get("id-ref")
            or any(
                pair.get("id-ref")
                or (
                    pair.get("name") == "colocated"
                    and (
                        pair.get("value", "").lower() not in {"true", "1", "yes", "on"}
                        or block.find("rule") is not None
                    )
                )
                for pair in block.findall("nvpair")
            )
            for block in config.findall("rsc_defaults/meta_attributes")
        )
        for prop in config.findall("crm_config//cluster_property_set"):
            if prop.get("id-ref"):
                self.opt_out = False
            for pair in prop.findall("nvpair"):
                if pair.get("id-ref") or (
                    pair.get("name") == "symmetric-cluster"
                    and (
                        pair.get("value", "").lower() not in {"true", "1", "yes", "on"}
                        or prop.find("rule") is not None
                    )
                ):
                    self.opt_out = False
        for constraint in config.findall("constraints/*"):
            if constraint.tag == "rsc_order":
                # Start/stop ordering is not a node placement restriction.
                continue
            if constraint.tag not in {"rsc_location", "rsc_colocation", "rsc_ticket"}:
                self.unknown = True
                continue
            refs = {
                constraint.get(key)
                for key in ("rsc", "with-rsc")
                if constraint.get(key)
            }
            refs.update(ref.get("id") for ref in constraint.findall(".//resource_ref"))
            if (
                not refs
                or constraint.get("rsc-pattern") is not None
                or any(
                    ref not in self.elements or self.elements[ref].tag == "template"
                    for ref in refs
                )
            ):
                # A tag, pattern or unknown reference might affect any Docker resource.
                self.unknown = True
                continue
            for ref in refs:
                self.by_resource.setdefault(ref, []).append(constraint)

    def eligible(self, primitive, warnings=None):
        if not self.opt_out:
            raise ExportError(
                "Placement requires review: cluster is opt-in or has unresolved symmetric-cluster settings."
            )
        if self.unknown:
            raise ExportError(
                "Placement requires review: CIB has an unsupported pattern, tag or constraint reference."
            )
        direct = {primitive.get("id")}
        related = set(direct)
        ancestor = self.parents.get(primitive)
        while ancestor is not None and ancestor.tag != "resources":
            if ancestor.tag != "group":
                raise ExportError(
                    "Placement requires review: clone, bundle or other resource wrapper."
                )
            if (
                self.default_group_colocation_unknown
                or any(
                    block.get("id-ref") or block.find("rule") is not None
                    for block in ancestor.findall("meta_attributes")
                )
                or any(
                    pair.get("id-ref")
                    or (
                        pair.get("name") == "colocated"
                        and pair.get("value", "").lower()
                        not in {"true", "1", "yes", "on"}
                    )
                    for pair in ancestor.findall("meta_attributes/nvpair")
                )
            ):
                raise ExportError(
                    "Placement requires review: nonstandard group colocation settings."
                )
            direct.add(ancestor.get("id"))
            related.update(p.get("id") for p in ancestor.findall(".//primitive"))
            ancestor = self.parents.get(ancestor)
        related.update(direct)
        if primitive.get("template") or primitive.get("id-ref"):
            raise ExportError(
                "Placement requires review: resource template or reference."
            )
        constraints = {c for rid in related for c in self.by_resource.get(rid, ())}
        excluded = set()
        negative_preferences = {}

        def review(reason):
            message = f"Placement requires review: {reason}"
            if warnings is None:
                raise ExportError(message)
            if message not in warnings:
                warnings.append(message)

        for constraint in sorted(constraints, key=lambda item: item.get("id", "")):
            if constraint.tag != "rsc_location":
                # Positive finite direct colocation is a preference, not a hard
                # eligibility restriction. Do not discard independent node bans.
                if (
                    constraint.tag == "rsc_colocation"
                    and not len(constraint)
                    and set(constraint.attrib) <= {"id", "rsc", "with-rsc", "score"}
                    and re.fullmatch(r"\+?[0-9]{1,6}", constraint.get("score", ""))
                ):
                    continue
                review("colocation or ticket constraint affects this resource/group.")
                continue
            score = constraint.get("score", "")
            discovery = constraint.get("resource-discovery", "always")
            if (
                len(constraint)
                or set(constraint.attrib)
                - {"id", "rsc", "node", "score", "resource-discovery"}
                or (
                    discovery != "always"
                    and not (discovery == "never" and score == "-INFINITY")
                )
                or constraint.get("node") not in self.nodes
                or constraint.get("id", "").startswith(("cli-ban-", "cli-prefer-"))
            ):
                review(
                    "conditional, temporary, discovery or other complex location constraint."
                )
                continue
            if score == "-INFINITY":
                if constraint.get("rsc") not in direct:
                    # Groups start sequentially and can be partially active.
                    review("hard constraint on a sibling group member.")
                    continue
                excluded.add(constraint.get("node"))
            elif score not in {"INFINITY", "+INFINITY"} and not re.fullmatch(
                r"[+-]?[0-9]{1,6}", score
            ):
                review("unsupported location score.")
            elif score not in {"INFINITY", "+INFINITY"} and int(score) < 0:
                node = constraint.get("node")
                negative_preferences[node] = negative_preferences.get(node, 0) + int(
                    score
                )
                if negative_preferences[node] <= -1_000_000:
                    review("combined negative scores may be prohibitive.")
            # Finite scores and +INFINITY are preferences in an opt-out cluster.
        eligible = sorted(self.nodes - excluded)
        if not eligible:
            raise ExportError(
                "Placement requires review: all members are banned by location constraints."
            )
        return eligible


def option_value(tokens, short, long):
    # Some application images take their config as the sole positional argument.
    if len(tokens) == 1 and tokens[0].startswith("/") and tokens[0].endswith(".conf"):
        return tokens[0]
    values = []
    for i, token in enumerate(tokens):
        if token in (short, long):
            if i + 1 >= len(tokens):
                raise ExportError("Missing option value.")
            values.append(tokens[i + 1])
        elif token.startswith(long + "="):
            values.append(token.split("=", 1)[1])
    if len(values) != 1:
        raise ExportError(
            "Expected one literal .conf path or explicit configuration (-c/--config) option."
        )
    return values[0]


def mounts(options):
    result = []
    tokens = shlex.split(options)
    for i, token in enumerate(tokens):
        if token in ("-v", "--volume"):
            if i + 1 == len(tokens):
                raise ExportError("Missing mount value.")
            value = tokens[i + 1]
        elif token.startswith("--volume="):
            value = token.split("=", 1)[1]
        elif token.startswith("-v/"):
            value = token[2:]
        elif token.startswith("--mount") or (token.startswith("-v") and token != "-v"):
            raise ExportError("Unsupported mount syntax; review resource manually.")
        else:
            continue
        parts = value.split(":")
        if len(parts) not in (2, 3):
            raise ExportError("Unsupported volume syntax.")
        # Do not overlook a volume which could shadow a bind mount.
        if not parts[0].startswith("/"):
            raise ExportError("Named volumes require manual mapping.")
        result.append((path_value(parts[0]), path_value(parts[1])))
    return result


def host_path(container_path, bindings):
    path = path_value(container_path)
    matches = [(src, dest) for src, dest in bindings if path.is_relative_to(dest)]
    if not matches:
        raise ExportError("Configuration or log path has no explicit host bind mount.")
    matches.sort(key=lambda pair: len(pair[1].parts), reverse=True)
    if len(matches) > 1 and matches[0][1] == matches[1][1]:
        raise ExportError("Ambiguous bind mount.")
    src, dest = matches[0]
    return src / path.relative_to(dest)


def resource_attributes(primitive):
    attrs = {}
    # Conditional or referenced attribute sets need manual resolution.
    for block in primitive.findall("instance_attributes"):
        if block.get("id-ref") or block.find("rule") is not None:
            raise ExportError(
                "Conditional/referenced resource attributes are unsupported."
            )
        for pair in block.findall("nvpair"):
            name = pair.get("name")
            if name in ("run_cmd", "run_opts", "image"):
                if name in attrs or pair.get("value") is None:
                    raise ExportError("Ambiguous resource attributes.")
                attrs[name] = pair.get("value")
    return attrs


def application_family(attrs):
    return (
        attrs.get("image", "")
        .rsplit("/", 1)[-1]
        .split(":", 1)[0]
        .split("@", 1)[0]
        .lower()
    )


def config_argument(attrs):
    if not attrs.get("run_cmd"):
        raise LogEvidenceUnavailable("Missing explicit run_cmd/run_opts.")
    tokens = shlex.split(attrs["run_cmd"])
    family = application_family(attrs)
    try:
        if family == "mariadb" and any(
            t == "--defaults-extra-file" or t.startswith("--defaults-extra-file=")
            for t in tokens
        ):
            return option_value(
                tokens, "--defaults-extra-file", "--defaults-extra-file"
            )
        if family == "openldap" and "-f" in tokens:
            return option_value(tokens, "-f", "--config")
        return option_value(tokens, "-c", "--config")
    except ExportError as exc:
        raise LogEvidenceUnavailable(str(exc)) from None


def configured_file_paths(text, family):
    """Read only literal logging declarations, never unrelated INI grammar."""
    section = ""
    paths = []
    types = []
    if text.lstrip().startswith("<"):
        if re.search(r"<!\s*(?:DOCTYPE|ENTITY)", text, re.IGNORECASE):
            raise ExportError(
                "Unsafe XML logging configuration; supply a verified active_path."
            )
        try:
            root = ET.fromstring(text)
        except ET.ParseError:
            raise LogEvidenceUnavailable(
                "Application configuration XML could not be parsed."
            ) from None
        if root.tag.rsplit("}", 1)[-1].lower() == "configuration":
            for element in root.iter():
                tag = element.tag.rsplit("}", 1)[-1]
                if (
                    tag.lower()
                    in {
                        "file",
                        "rollingfile",
                        "randomaccessfile",
                        "rollingrandomaccessfile",
                    }
                    and element.get("fileName") is not None
                ):
                    paths.append(element.get("fileName"))
                if tag.lower() == "appender":
                    for child in element:
                        local_tag = child.tag.rsplit("}", 1)[-1].lower()
                        if local_tag == "file" and child.text and not len(child):
                            paths.append(child.text)
                        if (
                            local_tag == "param"
                            and child.get("name", "").lower() == "file"
                            and child.get("value") is not None
                        ):
                            paths.append(child.get("value"))
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith(("#", ";")):
            continue
        if line.startswith("["):
            heading = re.fullmatch(r"\[([^]]+)\]\s*(?:[#;].*)?", line)
            section = heading.group(1).strip().lower() if heading else "unknown"
            continue
        pair = re.fullmatch(r"([A-Za-z0-9_.-]+)\s*[:=]\s*(.*)", line)
        if pair:
            key, value = pair.groups()
            lower = key.lower()
            if section == "logging" and lower == "type":
                types.append(value)
                continue
            is_logging_file = section == "logging" and lower in {
                "file",
                "filename",
                "log_file",
                "logfile",
            }
            is_java = bool(
                re.fullmatch(
                    r"log4j\.appender\.[A-Za-z0-9_.-]+\.file|appender\.[A-Za-z0-9_.-]+\.filename|logging\.file\.name",
                    lower,
                )
            )
            is_mariadb = (
                family == "mariadb"
                and section in {"mysqld", "mariadb", "mariadbd", "server"}
                and lower in {"log-error", "log_error"}
            )
            if is_logging_file or is_java or is_mariadb:
                paths.append(value)
        elif (family == "cups" and re.match(r"(?i)^ErrorLog\s+", line)) or (
            family == "openldap" and re.match(r"(?i)^logfile\s+", line)
        ):
            paths.append(line.split(None, 1)[1])
    if len(set(types)) > 1:
        raise ExportError("Conflicting [logging] type declarations.")
    if types:
        file_declarations = 0
        for entry in types[0].split(","):
            kind, _, rest = entry.strip().partition(":")
            if kind == "file":
                level, sep, filename = rest.partition(":")
                if not level or not sep:
                    raise ExportError("Malformed file logging destination.")
                paths.append(filename)
                file_declarations += 1
        if not file_declarations:
            raise ExportError(
                "Logging configuration explicitly declares no supported file destination."
            )
    if not paths:
        raise LogEvidenceUnavailable(
            "No supported literal file logging declaration found in the application configuration."
        )
    result = set()
    for value in paths:
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in {'"', "'"}:
            value = value[1:-1]
        # No variables, format placeholders or indirect/relative references.
        if "%" in value:
            raise ExportError(
                "Nonliteral file logging destination; supply a verified active_path."
            )
        result.add(str(path_value(value)))
    return result


def log_path(primitive, snapshot, config_root, log_root):
    attrs = resource_attributes(primitive)
    if not attrs.get("run_opts"):
        raise LogEvidenceUnavailable("Missing explicit run_cmd/run_opts.")
    bindings = mounts(attrs["run_opts"])
    conf = host_path(config_argument(attrs), bindings)
    if not conf.is_relative_to(config_root) or conf == config_root:
        raise ExportError("Config path is outside approved snapshot root.")
    local = snapshot
    for part in conf.relative_to(config_root).parts:
        local = local / part
        if local.is_symlink():
            raise ExportError("Symlinked snapshot paths are unsupported.")
    try:
        config_text = read_text(local, MAX_CONFIG)
    except FileNotFoundError:
        raise LogEvidenceUnavailable(
            "Application configuration file is missing in the snapshot."
        ) from None
    except PermissionError:
        raise LogEvidenceUnavailable(
            "Application configuration file is not readable."
        ) from None
    except UnicodeDecodeError:
        raise LogEvidenceUnavailable(
            "Application configuration is not valid UTF-8."
        ) from None
    files = {
        host_path(path, bindings)
        for path in configured_file_paths(config_text, application_family(attrs))
    }
    files = sorted(files)
    if len(files) != 1 or not files[0].is_relative_to(log_root) or files[0] == log_root:
        raise ExportError("Expected one file log inside approved log root.")
    return str(files[0])


def regular_log_exists(snapshot, root, path):
    """Stat only an exact proposed regular file; no directory scan or log read."""
    try:
        local = snapshot
        for part in path.relative_to(root).parts:
            local = local / part
            if local.is_symlink():
                return False
        return stat.S_ISREG(local.lstat().st_mode)
    except (OSError, ValueError):
        return False


def exact_log_paths(primitive, log_root):
    attrs = resource_attributes(primitive)
    bindings = mounts(attrs.get("run_opts", ""))
    bases = {identifier(primitive.get("id"))}
    try:
        # A known configuration filename is stronger than a broad mount scan.
        conf = path_value(config_argument(attrs))
        if conf.stem and ID.fullmatch(conf.stem):
            bases.add(conf.stem)
    except LogEvidenceUnavailable:
        pass
    candidates = set()
    for src, _ in bindings:
        if not src.is_relative_to(log_root):
            continue
        if src.suffix == ".log":
            candidates.add(src)
        else:
            candidates.update(src / (name + ".log") for name in bases)
            # CUPS has a conventional primary error log, with a distinct
            # basename from cupsd.conf (cupsd-logs(5), cups-files.conf(5)).
            if application_family(attrs) == "cups":
                candidates.add(src / "error_log")
    if len(candidates) > 100:
        raise ExportError("Too many exact log filename candidates.")
    return candidates


def exact_log_candidate(primitive, log_snapshot, log_root):
    if log_snapshot is None or log_snapshot.is_symlink() or not log_snapshot.is_dir():
        raise ExportError("Local log metadata is unavailable for exact-name matching.")
    candidates = exact_log_paths(primitive, log_root)
    if not candidates:
        raise ExportError(
            "No explicit host log bind under the configured log root; no supported file source proven."
        )
    found = sorted(
        path
        for path in candidates
        if path != log_root and regular_log_exists(log_snapshot, log_root, path)
    )
    if not found:
        raise LogCandidateAbsent(
            "No existing exact-name log file in the configured mounts."
        )
    if len(found) != 1:
        raise ExportError(
            "Multiple existing exact-name log file candidates; explicit mapping required."
        )
    return str(found[0])


def dedicated_log_mounts(resources, log_root):
    """A mount qualifies only when no other Docker resource shares/overlaps it."""
    owners = {}
    for rid, primitive in resources.items():
        try:
            for source, _ in mounts(resource_attributes(primitive).get("run_opts", "")):
                if source.is_relative_to(log_root) or log_root.is_relative_to(source):
                    owners.setdefault(source, set()).add(rid)
                    if len(owners) > 5000:
                        return {}
        except (ExportError, ValueError):
            # Unknown mount syntax prevents proving exclusivity, not exact matching.
            return {}
    result = {}
    for source, ids in owners.items():
        if (
            source == log_root
            or not source.is_relative_to(log_root)
            or source.suffix == ".log"
            or len(ids) != 1
        ):
            continue
        rid = next(iter(ids))
        if any(
            other != source
            and (other.is_relative_to(source) or source.is_relative_to(other))
            for other in owners
        ):
            continue
        result.setdefault(rid, []).append(source)
    return {rid: dirs[0] for rid, dirs in result.items() if len(dirs) == 1}


def dedicated_log_candidate(primitive, log_snapshot, log_root, dedicated):
    try:
        config_argument(resource_attributes(primitive))
    except LogEvidenceUnavailable:
        pass
    else:
        raise ExportError(
            "Resource has an explicit config filename; a dedicated directory alone cannot establish its log path."
        )
    mount = dedicated.get(primitive.get("id"))
    if mount is None:
        raise ExportError(
            "No exclusive dedicated Docker log directory; exact filename required."
        )
    local = log_snapshot
    for part in mount.relative_to(log_root).parts:
        local = local / part
        if local.is_symlink():
            raise ExportError("Symlinked log metadata directory is unsupported.")
    found = []
    try:
        with os.scandir(local) as entries:
            for count, entry in enumerate(entries, 1):
                if count > 256:
                    raise ExportError(
                        "Dedicated log directory exceeds 256 metadata entries; explicit filename required."
                    )
                # Only a direct .log file, not rotations, archives or children.
                if not entry.name.lower().endswith(".log") or re.search(
                    r"[._-][0-9]{1,}[._-]?.*\.log$", entry.name
                ):
                    continue
                if entry.is_file(follow_symlinks=False):
                    candidate = path_value(str(mount / entry.name))
                    found.append(candidate)
    except OSError:
        raise ExportError("Dedicated log directory metadata is unavailable.") from None
    if len(found) != 1:
        raise ExportError(
            "Multiple existing plain log files in dedicated mount; explicit mapping required."
            if found
            else "No unique plain .log file in dedicated mount."
        )
    return str(found[0])


def configuration_digest(config):
    # Use only configuration, not the changing Pacemaker status section.
    return hashlib.sha256(ET.tostring(config, encoding="utf-8")).hexdigest()


def collect_review_evidence(documents, cluster, config, resources, log_root, dedicated):
    """Operator-provided reports contain path evidence, not executable configuration."""
    digest = configuration_digest(config)
    evidence = {}
    for doc in documents:
        if (
            not isinstance(doc, dict)
            or doc.get("format") != "system-inspector-pcs-review"
            or doc.get("schema_version") != "1.0"
            or doc.get("cluster_id") != cluster
            or doc.get("configuration_sha256") != digest
        ):
            raise ExportError(
                "Reuse report must come from this cluster and identical CIB configuration."
            )
        rows = doc.get("resources")
        if not isinstance(rows, list) or len(rows) > 5000:
            raise ExportError("Invalid reuse report resources.")
        for row in rows:
            if not isinstance(row, dict):
                raise ExportError("Invalid reuse report resource.")
            provenance = row.get("log_path_provenance")
            if (
                row.get("status") != "exported"
                or not isinstance(provenance, str)
                or provenance
                not in {
                    "configuration",
                    "existing_exact_name_candidate",
                    "dedicated_mount_candidate",
                    "reused_review_evidence",
                }
            ):
                continue
            rid = row.get("resource_id")
            if not isinstance(rid, str) or rid not in resources:
                raise ExportError("Reuse report references an unknown Docker resource.")
            path = path_value(row.get("active_path"))
            if path == log_root or not path.is_relative_to(log_root):
                raise ExportError(
                    "Reuse report contains a path outside the approved log root."
                )
            attrs = resource_attributes(resources[rid])
            bindings = mounts(attrs.get("run_opts", ""))
            if not any(
                path.is_relative_to(src) and src.is_relative_to(log_root)
                for src, _ in bindings
            ):
                raise ExportError(
                    "Reuse report path is not within this resource's configured log bind mounts."
                )
            if (
                provenance == "existing_exact_name_candidate"
                and path not in exact_log_paths(resources[rid], log_root)
            ):
                raise ExportError(
                    "Reuse report exact-name candidate does not match the CIB resource."
                )
            if provenance == "dedicated_mount_candidate" and (
                path.parent != dedicated.get(rid) or path.suffix.lower() != ".log"
            ):
                raise ExportError(
                    "Reuse report candidate is not in the current resource's exclusive log mount."
                )
            evidence.setdefault(rid, set()).add(str(path))
    return evidence


def describe_log_evidence(primitive, config_root, log_root):
    """Safe path-only metadata for local review, not arbitrary CIB attributes."""
    result = {}
    try:
        attrs = resource_attributes(primitive)
        family = application_family(attrs)
        if ID.fullmatch(family):
            result["application_family"] = family
        bindings = mounts(attrs.get("run_opts", ""))
        result["log_mounts"] = sorted(
            {str(src) for src, _ in bindings if src.is_relative_to(log_root)}
        )
        conf = host_path(config_argument(attrs), bindings)
        if conf.is_relative_to(config_root) and conf != config_root:
            result["config_path"] = str(conf)
    except (ExportError, ValueError):
        pass
    return result


def pattern(value, root=None):
    if (
        not isinstance(value, str)
        or not value
        or len(value) > 4096
        or any(c in value for c in "\\\x00\r\n")
        or ".." in value.split("/")
        or "//" in value
    ):
        raise ExportError("Invalid rotation/archive pattern.")
    if root is not None:
        # Require a literal approved-root prefix, not wildcard traversal.
        if not value.startswith(str(root) + "/"):
            raise ExportError("Rotation/archive pattern outside approved log root.")
    elif value.startswith("/") or ":" in value.split("/")[0]:
        raise ExportError("Archive members must be relative.")
    return value


def log_extras(entry, log_root):
    rotated = entry.get("rotated_patterns", [])
    archives = entry.get("archives", [])
    encoding = entry.get("encoding", "utf-8")
    if (
        not isinstance(rotated, list)
        or not isinstance(archives, list)
        or len(rotated) > 100
        or len(archives) > 100
    ):
        raise ExportError("Invalid rotation/archive lists.")
    if not isinstance(encoding, str) or not re.fullmatch(
        r"[A-Za-z0-9_.-]{1,64}", encoding
    ):
        raise ExportError("Invalid encoding.")
    safe_archives = []
    for archive in archives:
        fields(archive, ("path_pattern", "member_patterns"))
        members = archive["member_patterns"]
        if not isinstance(members, list) or not members or len(members) > 100:
            raise ExportError("Invalid archive member patterns.")
        safe_archives.append(
            {
                "path_pattern": pattern(archive["path_pattern"], log_root),
                "member_patterns": [pattern(member) for member in members],
            }
        )
    return {
        "rotated_patterns": [pattern(item, log_root) for item in rotated],
        "archives": safe_archives,
        "encoding": encoding,
    }


def convert(
    xml,
    manifest,
    snapshot,
    config_root,
    log_root,
    only_groups=(),
    *,
    strict=True,
    review=None,
    log_snapshot=None,
    reuse_reports=(),
):
    if not strict and review is None:
        raise ExportError("Non-strict conversion must retain a review report.")
    if config_root == PurePosixPath("/") or log_root == PurePosixPath("/"):
        raise ExportError(
            "Configuration and log roots must be confined non-root directories."
        )
    fields(
        manifest,
        ("cluster_id", "nodes", "resources"),
        ("group_defaults", "default_parser_id"),
    )
    cluster = identifier(manifest["cluster_id"])
    tag = identifier("pcs-cluster-" + cluster)
    node_names, resources, groups, config = docker_inventory(xml)
    # Group identity comes from the CIB, not placement defaults or resource names.
    resource_groups = {}
    for group_name, members in groups.items():
        for resource_id in members:
            if resource_id in resource_groups:
                raise ExportError("Ambiguous PCS resource group membership.")
            resource_groups[resource_id] = group_name
    resolver = PlacementResolver(config, node_names)
    dedicated = dedicated_log_mounts(resources, log_root) if not strict else {}
    evidence = collect_review_evidence(
        reuse_reports, cluster, config, resources, log_root, dedicated
    )
    default_parser = manifest.get("default_parser_id")
    if default_parser not in (None, ""):
        identifier(default_parser)
    if set(only_groups) - groups.keys():
        raise ExportError("Selected PCS group does not exist in the CIB.")
    selected = (
        set().union(*(groups[name] for name in only_groups))
        if only_groups
        else set(resources)
    )
    if only_groups and not selected:
        raise ExportError("No Docker resources in the selected scope.")
    defaults = manifest.get("group_defaults", {})
    if not isinstance(defaults, dict) or defaults.keys() - groups.keys():
        raise ExportError("group_defaults must reference actual PCS group IDs.")
    group_for = {}
    for group, rule in defaults.items():
        fields(rule, ("nodes",), ("parser_id",))
        eligible = rule["nodes"]
        if eligible != "all" and (
            not isinstance(eligible, list)
            or any(not isinstance(n, str) or n not in node_names for n in eligible)
            or len(set(eligible)) != len(eligible)
        ):
            raise ExportError(
                f"Group {group}: nodes must be 'all' or an explicit list of cluster members."
            )
        if "parser_id" in rule:
            identifier(rule["parser_id"])
        for rid in groups[group]:
            if rid in group_for:
                raise ExportError("Ambiguous group defaults for a Docker resource.")
            group_for[rid] = rule
    nodes = manifest["nodes"]
    if (
        not isinstance(nodes, dict)
        or not nodes
        or len(nodes) > 5000
        or set(nodes) != node_names
    ):
        raise ExportError("Manifest must explicitly cover all CIB cluster members.")
    hostvars = {}
    aliases = {}
    for name, node in sorted(nodes.items()):
        fields(node, ("id", "address", "user", "subsystem"), ("port",))
        alias = identifier(node["id"])
        if alias in hostvars:
            raise ExportError("Duplicate host ID.")
        aliases[name] = alias
        port = node.get("port", 22)
        if type(port) is not int or not 1 <= port <= 65535:
            raise ExportError("Invalid SSH port.")
        for key, description in (
            ("address", "SSH hostname or IP address"),
            ("user", "dedicated SSH log-reader username"),
        ):
            if not isinstance(node[key], str) or not re.fullmatch(
                r"[A-Za-z0-9_.:-]+", node[key]
            ):
                raise ExportError(
                    f"Node {name}: nodes.{name}.{key} must contain a literal {description}; fill in the placement manifest (no spaces, URLs or credentials)."
                )
        hostvars[alias] = {
            "ansible_host": node["address"],
            "ansible_user": node["user"],
            "ansible_port": port,
            "inspector_subsystem": identifier(node["subsystem"]),
            "inspector_processes": [],
        }
    placement = manifest["resources"]
    if (
        not isinstance(placement, dict)
        or set(placement) - set(resources)
        or (strict and selected - (set(placement) | group_for.keys()))
    ):
        raise ExportError(
            "Review every Docker resource explicitly in the manifest (including exclusions)."
        )
    errors = []
    source_count = 0
    for rid in sorted(selected):
        primitive = resources[rid]
        entry = placement.get(rid, {"nodes": None})
        record = {
            "resource_id": rid,
            "status": "unresolved",
            "placement": "unresolved",
            "candidate_nodes": [],
            "warnings": [],
        }
        if rid not in placement and rid not in group_for:
            record["warnings"].append(
                "No individual manifest entry; generated a proposal from CIB configuration."
            )
        if review is not None:
            review.append(record)
        try:
            fields(
                entry,
                ("nodes",),
                (
                    "parser_id",
                    "rotated_patterns",
                    "archives",
                    "encoding",
                    "active_path",
                ),
            )
            eligible = entry["nodes"]
            rule = group_for.get(rid, {})
            if eligible is not None:
                record["placement"] = "resource_override"
            if eligible is None and "nodes" in rule:
                eligible = (
                    sorted(node_names) if rule["nodes"] == "all" else rule["nodes"]
                )
                record["placement"] = "group_override"
            if eligible is None:
                try:
                    placement_warnings = []
                    eligible = resolver.eligible(
                        primitive, None if strict else placement_warnings
                    )
                    if placement_warnings:
                        record["placement"] = (
                            "uncertain_static_candidates"
                            if set(eligible) != node_names
                            else "uncertain_all_members"
                        )
                        record["warnings"].extend(
                            f"{message} Candidate log sources are not confirmed PCS eligibility."
                            for message in placement_warnings
                        )
                    else:
                        record["placement"] = "static_candidates"
                except ExportError as exc:
                    if strict:
                        raise
                    eligible = sorted(node_names)
                    record["placement"] = "uncertain_all_members"
                    record["warnings"].append(
                        f"{exc} All members retained as possible historical log sources; not confirmed PCS eligibility."
                    )
            if (
                not isinstance(eligible, list)
                or any(not isinstance(n, str) or n not in aliases for n in eligible)
                or len(set(eligible)) != len(eligible)
            ):
                raise ExportError("Invalid eligible-node list.")
            record["candidate_nodes"] = sorted(eligible)
            if not eligible:
                record["status"] = "excluded"
                continue
            parser_id = entry.get("parser_id")
            if parser_id is None or parser_id == "":
                parser_id = rule.get("parser_id", default_parser)
            if not strict and (parser_id is None or parser_id == ""):
                parser_id = "parser-review"
            if not isinstance(parser_id, str) or not ID.fullmatch(parser_id):
                raise ExportError(
                    "Set a valid parser_id for this resource, its group or default_parser_id."
                )
            record["parser_id"] = parser_id
            if parser_id == "parser-review":
                record["warnings"].append(
                    "Timestamp parser is a placeholder; map to a verified parser on import."
                )
            if "active_path" in entry:
                # Explicit operator mapping for applications with another logging format.
                active = path_value(entry["active_path"])
                if active == log_root or not active.is_relative_to(log_root):
                    raise ExportError(
                        "Explicit active_path is outside the approved log root."
                    )
                active = str(active)
                record["log_path_provenance"] = "explicit_override"
            else:
                try:
                    active = log_path(primitive, snapshot, config_root, log_root)
                    record["log_path_provenance"] = "configuration"
                    if evidence.get(rid, set()) - {active}:
                        record["warnings"].append(
                            "Current explicit configuration differs from prior review evidence; current configuration used, verify before import."
                        )
                except LogEvidenceUnavailable as exc:
                    if strict or (log_snapshot is None and rid not in evidence):
                        raise
                    prior_paths = evidence.get(rid, set())
                    local_candidate = None
                    local_provenance = "existing_exact_name_candidate"
                    candidate_reason = None
                    try:
                        if log_snapshot is not None:
                            try:
                                local_candidate = exact_log_candidate(
                                    primitive, log_snapshot, log_root
                                )
                            except LogCandidateAbsent:
                                local_candidate = dedicated_log_candidate(
                                    primitive, log_snapshot, log_root, dedicated
                                )
                                local_provenance = "dedicated_mount_candidate"
                    except (ExportError, OSError, ValueError) as candidate_error:
                        candidate_reason = (
                            str(candidate_error)
                            if isinstance(candidate_error, ExportError)
                            else "Cannot inspect exact log metadata."
                        )
                    proposals = prior_paths | (
                        {local_candidate} if local_candidate else set()
                    )
                    if len(proposals) != 1 or (
                        candidate_reason and "Multiple existing" in candidate_reason
                    ):
                        detail = (
                            "Conflicting log paths in local/prior review evidence; explicit association required."
                            if len(proposals) > 1
                            else (candidate_reason or "No usable log path evidence.")
                        )
                        raise ExportError(f"{exc} {detail}") from None
                    active = next(iter(proposals))
                    if local_candidate:
                        record["log_path_provenance"] = local_provenance
                        message = (
                            "One existing exact-name log file matched a configured bind mount."
                            if local_provenance == "existing_exact_name_candidate"
                            else "One plain log file exists directly in this resource's exclusive Docker log directory."
                        )
                        record["warnings"].append(
                            f"{exc} {message} Verify the service-to-file association before import."
                        )
                    else:
                        record["log_path_provenance"] = "reused_review_evidence"
                        record["warnings"].append(
                            f"{exc} Reused one matching path from an operator-provided same-CIB report. Verify the service-to-file association before import."
                        )
            extras = log_extras(entry, log_root)
            if any(len(f"{aliases[name]}: {rid}") > 256 for name in eligible):
                raise ExportError("Process display name too long.")
            for name in sorted(eligible):
                alias = aliases[name]
                process_name = rid
                hostvars[alias]["inspector_processes"].append(
                    {
                        "id": rid,
                        "name": process_name,
                        "pcs_resource_name": rid,
                        "pcs_resource_group": resource_groups.get(rid),
                        "log_source": {
                            "active_path": active,
                            "parser_id": parser_id,
                            "allow_symlink": False,
                            **extras,
                        },
                    }
                )
            source_count += len(eligible)
            record["status"] = "exported"
            record["active_path"] = active
        except (ExportError, OSError, ValueError) as exc:
            # Never print config values, command lines or raw parser exceptions.
            reason = (
                str(exc)
                if isinstance(exc, ExportError)
                else "Cannot read or parse approved configuration."
            )
            errors.append(f"{rid}: {reason}")
            record["reason"] = reason
            record.update(describe_log_evidence(primitive, config_root, log_root))
        if source_count > 5000:
            raise ExportError(
                "Too many physical log sources; narrow the explicit export scope."
            )
    if review is not None and not strict:
        # An inferred filename must not become multiple services on one host.
        by_id = {record["resource_id"]: record for record in review}
        collisions = set()
        for host in hostvars.values():
            by_path = {}
            for process in host["inspector_processes"]:
                by_path.setdefault(process["log_source"]["active_path"], []).append(
                    process["id"]
                )
            for ids in by_path.values():
                if len(ids) > 1:
                    collisions.update(
                        rid
                        for rid in ids
                        if by_id[rid].get("log_path_provenance")
                        in {
                            "existing_exact_name_candidate",
                            "dedicated_mount_candidate",
                            "reused_review_evidence",
                        }
                    )
        for rid in collisions:
            record = by_id[rid]
            record["status"] = "unresolved"
            record["reason"] = (
                "Exact-name log candidate overlaps another PCS resource on the same host; verify an explicit association."
            )
        if collisions:
            for host in hostvars.values():
                host["inspector_processes"] = [
                    process
                    for process in host["inspector_processes"]
                    if process["id"] not in collisions
                ]
    if errors and strict:
        raise ExportError(
            f"{len(errors)} resource(s) need review; no inventory exported:\n"
            + "\n".join(errors)
        )
    if sum(len(h["inspector_processes"]) for h in hostvars.values()) > 5000:
        raise ExportError("Too many physical log sources.")
    for host in hostvars.values():
        if host["inspector_processes"]:
            # This is the administrator-selected exporter boundary, not a
            # runtime approval. Avoid exceeding the importer's root count.
            host["inspector_log_roots"] = [str(log_root)]
    return {
        "_meta": {"hostvars": hostvars},
        tag: {"hosts": sorted(hostvars)},
        "all": {"children": [tag]},
    }


def placement_template(xml, cluster_id):
    cluster = identifier(cluster_id)
    identifier("pcs-cluster-" + cluster)
    nodes, resources = docker_resources(xml)
    return {
        "cluster_id": cluster,
        "default_parser_id": None,
        "nodes": {
            name: {
                "id": identifier(cluster + "-" + name),
                "address": name,
                "user": "",
                "subsystem": identifier(cluster),
            }
            for name in sorted(nodes)
        },
        "resources": {
            rid: {"nodes": None, "parser_id": ""} for rid in sorted(resources)
        },
    }


def serialize(document):
    payload = json.dumps(document, indent=2, ensure_ascii=True) + "\n"
    if len(payload) > MAX_INPUT:
        raise ExportError("Export or review report exceeds size ceiling.")
    return payload


def write_new(path, payload, label):
    try:
        with path.open("x", encoding="utf-8") as out:
            out.write(payload)
    except FileExistsError:
        raise ExportError(
            f"{label} file already exists; choose a new --output filename. Existing files are never overwritten."
        ) from None
    except PermissionError:
        raise ExportError(
            f"Cannot write {label.lower()}: permission denied for the destination."
        ) from None
    except FileNotFoundError:
        raise ExportError(
            f"Cannot write {label.lower()}: destination directory does not exist."
        ) from None
    except OSError:
        raise ExportError(
            f"Cannot write {label.lower()}: check the destination directory and available disk space."
        ) from None


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--cib", type=Path, required=True)
    cli.add_argument("--manifest", type=Path)
    cli.add_argument(
        "--strict",
        action="store_true",
        help="Fail instead of widening uncertain placement or omitting unresolved resources.",
    )
    cli.add_argument(
        "--only-group",
        action="append",
        default=[],
        help="Export only Docker resources in this PCS group (repeatable)",
    )
    cli.add_argument(
        "--template",
        metavar="CLUSTER_ID",
        help="Prepare an unapproved placement manifest from resource names",
    )
    cli.add_argument(
        "--snapshot",
        type=Path,
        help="Trusted local directory mirroring host config root",
    )
    cli.add_argument("--config-root", default="/opt/mc/etc")
    cli.add_argument("--log-root", default="/var/log/mc")
    cli.add_argument(
        "--log-snapshot",
        type=Path,
        help="Local directory mirroring the host log root; default is the log root itself. Bounded local metadata checks only.",
    )
    cli.add_argument(
        "--no-name-fallback",
        action="store_true",
        help="Disable local exact-name and dedicated-mount file proposals.",
    )
    cli.add_argument(
        "--reuse-review",
        type=Path,
        action="append",
        default=[],
        help="Reuse sanitized log-path evidence from another node's same-CIB review report (repeatable).",
    )
    cli.add_argument(
        "--output",
        type=Path,
        required=True,
        help="New file; existing files are never overwritten",
    )
    args = cli.parse_args()
    try:
        if args.output.exists() or args.output.is_symlink():
            raise ExportError(
                "Output file already exists; choose a new --output filename. Existing files are never overwritten."
            )
        xml = read_cli_input(args.cib, "CIB")
        review = []
        if args.template is not None:
            if (
                args.manifest is not None
                or args.snapshot is not None
                or args.only_group
                or args.strict
                or args.log_snapshot is not None
                or args.no_name_fallback
                or args.reuse_review
            ):
                raise ExportError("Template generation takes no manifest or snapshot.")
            doc = placement_template(xml, args.template)
        else:
            if args.manifest is None or args.snapshot is None:
                raise ExportError(
                    "Conversion requires a reviewed manifest and a snapshot."
                )
            if args.strict and args.reuse_review:
                raise ExportError("Strict conversion does not reuse review evidence.")
            if args.snapshot.is_symlink() or not args.snapshot.is_dir():
                raise ExportError("Snapshot must be a trusted local directory.")
            try:
                manifest = json.loads(
                    read_cli_input(args.manifest, "Placement manifest"),
                    object_pairs_hook=unique_object,
                )
            except json.JSONDecodeError as exc:
                raise ExportError(
                    f"Placement manifest is not valid JSON (line {exc.lineno}, column {exc.colno})."
                ) from None
            doc = convert(
                xml,
                manifest,
                args.snapshot,
                path_value(args.config_root),
                path_value(args.log_root),
                args.only_group,
                strict=args.strict,
                review=review,
                log_snapshot=None
                if args.no_name_fallback or args.strict
                else (args.log_snapshot or Path(args.log_root)),
                reuse_reports=[
                    json.loads(
                        read_cli_input(path, "Reuse review"),
                        object_pairs_hook=unique_object,
                    )
                    for path in args.reuse_review
                ],
            )
        payload = serialize(doc)
        if args.template is None:
            summary = {
                status: sum(item["status"] == status for item in review)
                for status in ("exported", "excluded", "unresolved")
            }
            summary["selected"] = len(review)
            summary["uncertain_placement"] = sum(
                item["placement"].startswith("uncertain_") for item in review
            )
            summary["physical_sources"] = sum(
                len(h["inspector_processes"]) for h in doc["_meta"]["hostvars"].values()
            )
            report_path = args.output.with_suffix(".review.json")
            report = {
                "format": "system-inspector-pcs-review",
                "schema_version": "1.0",
                "cluster_id": manifest["cluster_id"],
                "configuration_sha256": configuration_digest(docker_inventory(xml)[3]),
                "partial": summary["unresolved"] != 0,
                "requires_review": any(
                    item["warnings"] or item["status"] == "unresolved"
                    for item in review
                ),
                "summary": summary,
                "resources": review,
            }
            # The review report must exist before a potentially partial inventory.
            write_new(report_path, serialize(report), "Review report")
            write_new(args.output, payload, "Output")
            print(
                f"Exported {summary['exported']} of {summary['selected']} resources ({summary['physical_sources']} physical sources); {summary['excluded']} explicitly excluded, {summary['unresolved']} unresolved, {summary['uncertain_placement']} uncertain placements. See {report_path.name} for review.",
                file=sys.stderr,
            )
            if summary["physical_sources"] == 0:
                print(
                    "Host-only inventory: no usable log sources were exported.",
                    file=sys.stderr,
                )
        else:
            write_new(args.output, payload, "Output")
    except (ExportError, ValueError, OSError, ET.ParseError) as exc:
        print(
            str(exc)
            if isinstance(exc, ExportError)
            else "Export failed: invalid input or output unavailable.",
            file=sys.stderr,
        )
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
