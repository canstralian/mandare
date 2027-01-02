"""Concurrent policy edits must neither corrupt policies.json nor lose rules."""

import json
import multiprocessing
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest

from rif_runtime.configuration.policies import PolicyRule, PolicyStore
from rif_runtime.configuration.store import JsonStore
from rif_runtime.schemas import Decision

WRITERS = 4
RULES_PER_WRITER = 25


def _rule(rule_id: str, size: int = 0) -> PolicyRule:
    return PolicyRule(
        id=rule_id, effect=Decision.allow, action="a", target="t", reason="x" * size
    )


def _upsert_many(path: Path, writer: int) -> None:
    store = PolicyStore(path)
    for index in range(RULES_PER_WRITER):
        # Sizes vary so a torn file is invalid JSON, not accidentally valid.
        store.upsert(_rule(f"w{writer}-{index}", size=(index % 5) * 400))


def _expected_ids() -> set[str]:
    return {f"w{w}-{i}" for w in range(WRITERS) for i in range(RULES_PER_WRITER)}


def test_threads_saving_at_once_keep_every_rule(tmp_path):
    path = tmp_path / "policies.json"
    store = PolicyStore(path)

    def save(writer: int) -> None:
        for index in range(RULES_PER_WRITER):
            store.upsert(_rule(f"w{writer}-{index}", size=(index % 5) * 400))

    with ThreadPoolExecutor(WRITERS) as pool:
        list(pool.map(save, range(WRITERS)))

    assert _expected_ids() <= {rule.id for rule in PolicyStore(path).list()}


def test_processes_saving_at_once_keep_every_rule(tmp_path):
    """`rif check` and `rif serve` share one data dir, so threads are not enough."""
    pytest.importorskip("fcntl")
    path = tmp_path / "policies.json"
    context = multiprocessing.get_context("spawn")
    workers = [
        context.Process(target=_upsert_many, args=(path, writer))
        for writer in range(WRITERS)
    ]
    for worker in workers:
        worker.start()
    for worker in workers:
        worker.join(timeout=60)

    assert [worker.exitcode for worker in workers] == [0] * WRITERS
    assert _expected_ids() <= {rule.id for rule in PolicyStore(path).list()}


def test_second_save_waits_for_the_first(tmp_path):
    """Deterministic lost-update check: pause one save between read and write."""
    store = JsonStore(tmp_path / "store.json", {"n": []})
    first_has_read = threading.Event()
    release_first = threading.Event()

    def slow(data):
        first_has_read.set()
        assert release_first.wait(timeout=10)
        return {"n": [*data["n"], "first"]}

    with ThreadPoolExecutor(2) as pool:
        first = pool.submit(store.update, slow)
        assert first_has_read.wait(timeout=10)
        second = pool.submit(store.update, lambda d: {"n": [*d["n"], "second"]})
        with pytest.raises(TimeoutError):
            second.result(timeout=0.2)
        release_first.set()
        first.result(timeout=10)
        second.result(timeout=10)

    assert store.read() == {"n": ["first", "second"]}


def test_failed_save_keeps_the_old_file_and_leaves_no_temp(tmp_path, monkeypatch):
    path = tmp_path / "store.json"
    store = JsonStore(path, {"ok": True})

    def fail(self, target):
        raise OSError("disk full")

    monkeypatch.setattr(Path, "replace", fail)
    with pytest.raises(OSError, match="disk full"):
        store.write({"ok": False})

    assert json.loads(path.read_text(encoding="utf-8")) == {"ok": True}
    assert list(tmp_path.glob("*.tmp")) == []


def test_opening_an_up_to_date_store_writes_nothing(tmp_path):
    """A read-only policies.json mount must still boot: no lock file, no write."""
    path = tmp_path / "policies.json"
    PolicyStore(path)
    for extra in tmp_path.glob("*.lock"):
        extra.unlink()
    before = path.stat().st_mtime_ns

    PolicyStore(path).list()

    assert path.stat().st_mtime_ns == before
    assert [entry.name for entry in tmp_path.iterdir()] == ["policies.json"]
