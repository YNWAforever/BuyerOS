"""Windows current-user DPAPI envelope. Never put a Go key in the pilot bundle or environment."""
from __future__ import annotations

import ctypes
import json
import os
from dataclasses import asdict
from datetime import datetime
from pathlib import Path

from .go_account import GoAccount
from .records import ROOT


ACTIVATION = ROOT / "test-results" / "studio-pilot" / "go-trial.dpapi"


class _Blob(ctypes.Structure):
    _fields_ = [("size", ctypes.c_uint32), ("data", ctypes.c_void_p)]


def _transform(data: bytes, *, protect: bool) -> bytes:
    if os.name != "nt":
        raise OSError("Current-user encryption requires Windows")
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
