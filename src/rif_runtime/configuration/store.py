from __future__ import annotations

import json
import threading
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any
from uuid import uuid4

try:  # POSIX only; absent on Windows.
    import fcntl
except ImportError:  # pragma: no cover - platform dependent
    fcntl = None  # type: ignore[assignment]


class JsonStore:
    """A JSON document on disk that several threads and processes may edit.

    Readers take no lock: ``write`` swaps in a complete file atomically, so a
    read sees the old document or the new one, never a mixture. Writers that
    derive the new document from the current one must use ``update``, which
    holds an exclusive lock across the whole read-change-write. Otherwise two
    writers read the same document and the later write drops the earlier edit.

    ``fcntl`` is POSIX-only. Without it (Windows) only threads sharing this
    store object are serialised; the runtime targets Linux.
    """

    def __init__(self, path: str | Path, default: dict[str, Any]):
        self.path = Path(path)
        self.default = default
        self._thread_lock = threading.Lock()
        self.path.parent.mkdir(parents=True, exist_ok=True)
        if not self.path.exists():
            with self._locked():
                # Another process may have seeded, and edited, it meanwhile.
                if not self.path.exists():
                    self.write(default)

    @contextmanager
    def _locked(self) -> Iterator[None]:
        """Exclude every other writer. Not reentrant.

        The lock lives in a sidecar file because ``write`` replaces the
        document itself: a lock on the old inode would not exclude a writer
        that opens the new one. The sidecar is never deleted, for the same
        reason.
        """
        lock_path = self.path.with_name(self.path.name + ".lock")
        with self._thread_lock, lock_path.open("ab") as handle:
            if fcntl is not None:
                # Released when the handle closes, including on a crash.
                fcntl.flock(handle.fileno(), fcntl.LOCK_EX)
            yield

    def read(self) -> dict[str, Any]:
        data: dict[str, Any] = json.loads(self.path.read_text(encoding="utf-8"))
        return data

    def write(self, data: dict[str, Any]) -> None:
        """Replace the document atomically, whatever it currently holds."""
        # Unique per write: with one shared temp name, two writers interleave
        # their bytes in it and then publish the result as the document.
        tmp = self.path.with_name(f"{self.path.name}.{uuid4().hex}.tmp")
        try:
            tmp.write_text(json.dumps(data, indent=2, sort_keys=True), encoding="utf-8")
            tmp.replace(self.path)
        finally:
            # Already gone after a successful replace.
            tmp.unlink(missing_ok=True)

    def update(self, change: Callable[[dict[str, Any]], dict[str, Any]]) -> None:
        """Replace the document with ``change(current)`` under the lock.

        ``change`` must not call back into ``update``.
        """
        with self._locked():
            self.write(change(self.read()))
