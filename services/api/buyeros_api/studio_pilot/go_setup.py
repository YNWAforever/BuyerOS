"""Local current-user envelope: DPAPI on Windows, a per-user key file on POSIX for CI/dev."""
from __future__ import annotations

import ctypes
import json
import os
import time
from dataclasses import asdict
from datetime import datetime
from pathlib import Path

from .go_account import GoAccount
from .records import ROOT


ACTIVATION = ROOT / "test-results" / "studio-pilot" / "go-trial.dpapi"


class _Blob(ctypes.Structure):
    _fields_ = [("size", ctypes.c_uint32), ("data", ctypes.c_void_p)]


def _local_key() -> bytes:
    from cryptography.fernet import Fernet

    folder = Path.home() / ".config" / "BuyerOS" / "Studio"
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    path = folder / "local-envelope.key"
    for _ in range(40):
        try:
            handle = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        except FileExistsError:
            try:
                value = path.read_bytes()
            except OSError:
                value = b""
            if len(value) == 44:
                return value
            time.sleep(0.05)
            continue
        value = Fernet.generate_key()
        with os.fdopen(handle, "wb") as output:
            output.write(value)
            output.flush()
            os.fsync(output.fileno())
        return value
    raise OSError("Could not read the local encryption key")


def _portable_transform(data: bytes, *, protect: bool) -> bytes:
    from cryptography.fernet import Fernet, InvalidToken

    cipher = Fernet(_local_key())
    if protect:
        return cipher.encrypt(data)
    try:
        return cipher.decrypt(data)
    except InvalidToken:
        raise OSError("Could not decrypt the local envelope") from None


def _transform(data: bytes, *, protect: bool) -> bytes:
    if os.name != "nt":
        return _portable_transform(data, protect=protect)
    source = ctypes.create_string_buffer(data)
    src = _Blob(len(data), ctypes.cast(source, ctypes.c_void_p))
    dst = _Blob()
    dll = ctypes.WinDLL("crypt32", use_last_error=True)
    transform = dll.CryptProtectData if protect else dll.CryptUnprotectData
    transform.argtypes = (ctypes.POINTER(_Blob), ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p,
                          ctypes.c_void_p, ctypes.c_uint32, ctypes.POINTER(_Blob))
    transform.restype = ctypes.c_int
    try:
        # CRYPTPROTECT_UI_FORBIDDEN only. No machine-wide access.
        if not transform(ctypes.byref(src), None, None, None, None, 1, ctypes.byref(dst)):
            raise OSError("Could not access the Windows-protected trial")
        return ctypes.string_at(dst.data, dst.size)
    finally:
        ctypes.memset(source, 0, len(data))
        if dst.data:
            ctypes.memset(dst.data, 0, dst.size)
            free = ctypes.WinDLL("kernel32").LocalFree
            free.argtypes = (ctypes.c_void_p,)
            free.restype = ctypes.c_void_p
            free(dst.data)


def seal(account: GoAccount) -> bytes:
    if not account.active():
        raise ValueError("Invalid trial scope")
    raw = json.dumps(asdict(account), default=lambda when: when.isoformat()).encode()
    return _transform(raw, protect=True)


def read_activation(path: Path = ACTIVATION) -> GoAccount | None:
    try:
        data = json.loads(_transform(path.read_bytes(), protect=False))
        for field in ("issued_at", "expires_at"):
            data[field] = datetime.fromisoformat(data[field])
        account = GoAccount(**data)
        return account if account.active() else None
    except (OSError, ValueError, TypeError, KeyError):
        return None
