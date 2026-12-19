"""Protect the native PostgreSQL archive stream under the current Windows user."""
import argparse
import hashlib
from pathlib import Path
import sys

from .go_setup import _transform
from .deployment import ENVELOPE_PREFIX, open_portable, portable_key, seal_portable


MAGIC = b"BuyerOS Studio backup v1\n"


def restore(path: Path):
    raw = path.read_bytes()
    if raw.startswith(ENVELOPE_PREFIX):
        key = portable_key()
        if key is None:
            raise ValueError("Portable Studio backup requires STUDIO_PILOT_BACKUP_KEY")
        envelope = open_portable(raw, key)
    else:
        envelope = _transform(raw, protect=False)
    dump = envelope[len(MAGIC) + 32:]
    if not envelope.startswith(MAGIC + hashlib.sha256(dump).digest()) or not dump.startswith(b"PGDMP"):
        raise ValueError("Invalid Studio backup")
    return dump


def backup(path: Path):
    dump = sys.stdin.buffer.read()
    if not dump.startswith(b"PGDMP"):
        raise ValueError("Expected a native PostgreSQL archive")
    payload = MAGIC + hashlib.sha256(dump).digest() + dump
    key = portable_key()
    encrypted = seal_portable(payload, key) if key is not None else _transform(payload, protect=True)
    with path.open("xb") as target:
        target.write(encrypted)
    if restore(path) != dump:
        raise ValueError("Protected archive did not round trip")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["backup", "restore"])
    parser.add_argument("path", type=Path)
    args = parser.parse_args()
    if args.action == "backup":
        backup(args.path)
    else:
        sys.stdout.buffer.write(restore(args.path))
