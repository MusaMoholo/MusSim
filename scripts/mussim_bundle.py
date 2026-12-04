"""MusSim data bundles: streaming read, index and write; no football or model dependencies.

A bundle is gzip NDJSON: one header line, one line per record, one footer line.

    full    every record the app needs                          MusSim.mussim.gz
    update  only the records that differ from a named full      MusSim-update.mussim.gz

An update is cumulative: it carries every record that differs from its base, so a device that
missed several nights still needs only the newest update. A device merges it over the saved
data: every key the update does not mention is kept, keys in `removed` are dropped.

`created` is a bundle's identity. An update names its base by that value, so a device (or the
exporter) can tell at once whether an update applies to what it already holds. Version 1 and 2
bundles are full bundles with no `kind`.

The exporter treats the files in the destination folder as the source of truth: it reads their
headers and record indexes (never the football data) to decide what is new. A small cache of the
indexes lives outside the folder and is only an optimisation; it is checked against the file's
size and modification time and rebuilt by a streaming read when it does not match.
"""
from __future__ import annotations

import base64
import gzip
import hashlib
import json
import os
import re
import stat
import tempfile
from pathlib import Path
from typing import Any, Dict, Iterator, Optional, Tuple

FORMAT = "mussim"
VERSION = 3
# Record families and shapes written by export_mussim. Bump it to make the next export
# recompute every date instead of reusing a base written under the old shapes.
SCHEMA = 1
STATE_DIR = Path.home() / "Football_export_state"
DATE_IN_KEY = re.compile(r"(?:[?&]date=|/)(\d{4}-\d{2}-\d{2})(?:&|$)")
# a record's identity as a device sees it: sha256 of the body text, HTTP status, content type
Sig = Tuple[str, int, str]


def packed(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def publish_file(staging: Path, output: Path) -> None:
    """Atomically publish a bundle and keep it visible in macOS file pickers."""
    os.replace(staging, output)
    # iCloud may retain the hidden flag from a dot-prefixed staging file on rename.
    flags = getattr(output.stat(), "st_flags", 0)
    if hasattr(os, "chflags") and flags & stat.UF_HIDDEN:
        os.chflags(output, flags & ~stat.UF_HIDDEN)


def portable_record(record: Dict[str, Any]) -> Dict[str, Any]:
    """Compress large records on the laptop so phones need not unpack/repack them."""
    body = record["body"].encode()
    assert hashlib.sha256(body).hexdigest() == record["sha256"]
    if len(body) <= 1024:
        return record
    compressed = gzip.compress(body, compresslevel=6, mtime=0)
    return {**{k: v for k, v in record.items() if k != "body"},
            "body_gzip": base64.b64encode(compressed).decode(),
            "packed_sha256": hashlib.sha256(compressed).hexdigest()}


def checked_body(record: Dict[str, Any]) -> bytes:
    if "body_gzip" in record:
        compressed = base64.b64decode(record["body_gzip"], validate=True)
        assert hashlib.sha256(compressed).hexdigest() == record["packed_sha256"]
        body = gzip.decompress(compressed)
    else:
        body = record["body"].encode()
    assert hashlib.sha256(body).hexdigest() == record["sha256"]
    return body


def date_of_key(key: str) -> Optional[str]:
    """The snapshot date a record belongs to, or None for a global record."""
    found = DATE_IN_KEY.search(key)
    return found.group(1) if found else None


def update_path_for(base: Path) -> Path:
    name = base.name
    assert name.endswith(".mussim.gz")
    return base.with_name(name[: -len(".mussim.gz")] + "-update.mussim.gz")


# --------------------------------------------------------------------------- reading
def open_text(path: Path):
    return gzip.open(path, "rt", encoding="utf-8")


def read_header(path: Path) -> Dict[str, Any]:
    with open_text(path) as stream:
        header = json.loads(next(stream))
    if header.get("format") != FORMAT or header.get("version") not in (1, 2, 3):
        raise ValueError(f"{path.name} is not a MusSim bundle")
    return header


def iter_record_lines(path: Path) -> Iterator[Tuple[str, str]]:
    """(key, raw line) for every record, in file order, without re-serialising anything."""
    with open_text(path) as stream:
        next(stream)
        for line in stream:
            item = json.loads(line)
            if item.get("end"):
                return
            yield item["key"], line if line.endswith("\n") else line + "\n"


def index_bundle(path: Path, *, verify: bool = False) -> Tuple[Dict[str, Any], Dict[str, Sig]]:
    """Header and {key: signature} of a complete bundle; raises on truncation or a bad count.

    With `verify`, every record's checksums are checked as well (slower: unpacks every body).
    """
    keys: Dict[str, Sig] = {}
    footer = None
    with open_text(path) as stream:
        header = json.loads(next(stream))
        if header.get("format") != FORMAT or header.get("version") not in (1, 2, 3):
            raise ValueError(f"{path.name} is not a MusSim bundle")
        for line in stream:
            if footer is not None:
                raise ValueError(f"{path.name}: content after the footer")
            item = json.loads(line)
            if item.get("end"):
                footer = item
                continue
            if item["key"] in keys:
                raise ValueError(f"{path.name}: duplicate record {item['key']}")
            if verify:
                checked_body(item)
            keys[item["key"]] = (item["sha256"], item["status"], item["type"])
    if footer is None or footer["records"] != len(keys):
        raise ValueError(f"{path.name} is incomplete")
    return header, keys


def _cache_file(path: Path, state_dir: Path) -> Path:
    digest = hashlib.sha256(str(path.resolve()).encode()).hexdigest()[:16]
    return state_dir / f"index-{digest}.json"


def cached_index(path: Path, state_dir: Optional[Path] = None) -> Tuple[Dict[str, Any], Dict[str, Sig]]:
    """`index_bundle`, reusing a cache keyed on the file's size and modification time."""
    state_dir = Path(state_dir) if state_dir is not None else STATE_DIR
    info = path.stat()
    cache = _cache_file(path, state_dir)
    try:
        saved = json.loads(cache.read_text())
        if saved["size"] == info.st_size and saved["mtime_ns"] == info.st_mtime_ns:
            return saved["header"], {k: (v[0], v[1], v[2]) for k, v in saved["index"].items()}
    except (OSError, ValueError, KeyError, TypeError):
        pass
    header, keys = index_bundle(path)
    remember_index(path, header, keys, state_dir)
    return header, keys


def remember_index(path: Path, header: Dict[str, Any], keys: Dict[str, Sig],
                   state_dir: Optional[Path] = None) -> None:
    """Record the index of a bundle just written, so the next export need not read it."""
    state_dir = Path(state_dir) if state_dir is not None else STATE_DIR
    info = path.stat()
    state_dir.mkdir(parents=True, exist_ok=True)
    payload = json.dumps({"size": info.st_size, "mtime_ns": info.st_mtime_ns, "header": header,
                          "index": {k: list(v) for k, v in keys.items()}}, separators=(",", ":"))
    descriptor, temporary = tempfile.mkstemp(prefix=".index-", dir=state_dir)
    with os.fdopen(descriptor, "w") as handle:
        handle.write(payload)
    os.replace(temporary, _cache_file(path, state_dir))


def apply_update(base: Dict[str, Sig], header: Dict[str, Any], update: Dict[str, Sig]) -> Dict[str, Sig]:
    """What a device holds after merging an update over its saved data (mirrors the importer)."""
    state = dict(base)
    for key in header.get("removed", []):
        state.pop(key, None)
    state.update(update)
    return state


# --------------------------------------------------------------------------- writing
class BundleWriter:
    """Stage a bundle beside its destination, verify it, then publish it atomically."""

    def __init__(self, output: Path, header: Dict[str, Any], compresslevel: int = 6):
        self.output = Path(output)
        self.header = header
        self.output.parent.mkdir(parents=True, exist_ok=True)
        descriptor, staging = tempfile.mkstemp(prefix=".mussim-", suffix=".partial", dir=self.output.parent)
        os.close(descriptor)
        self.staging = Path(staging)
        self.count = 0
        self.keys: Dict[str, Sig] = {}
        self.stream = gzip.open(self.staging, "wt", encoding="utf-8", compresslevel=compresslevel)
        self.stream.write(packed(header) + "\n")

    def write_line(self, key: str, line: str) -> None:
        if key in self.keys:
            raise ValueError("Duplicate export key: " + key)
        item = json.loads(line)
        self.keys[key] = (item["sha256"], item["status"], item["type"])
        self.stream.write(line if line.endswith("\n") else line + "\n")
        self.count += 1

    def write_record(self, record: Dict[str, Any]) -> None:
        self.write_line(record["key"], packed(portable_record(record)))

    def finish(self, total: Optional[int] = None) -> Dict[str, Sig]:
        """Close, verify every checksum and the header, and publish.

        `total` is how many records a device holds once this bundle is applied (for an update,
        base plus update minus removals); the importer checks its own count against it.
        """
        footer = {"end": True, "records": self.count, "total": self.count if total is None else total}
        self.stream.write(packed(footer) + "\n")
        self.stream.close()
        header, keys = index_bundle(self.staging, verify=True)
        assert header == self.header and keys == self.keys
        publish_file(self.staging, self.output)
        return keys

    def abort(self) -> None:
        try:
            self.stream.close()
        finally:
            self.staging.unlink(missing_ok=True)
