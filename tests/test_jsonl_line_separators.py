"""Only "\\n" separates JSONL rows.

``str.splitlines`` also splits on U+2028, U+2029 and U+0085, which JSON allows
unescaped inside strings, so one valid row was read back as two broken ones.
"""

import json

import pytest

from rif_runtime.replay import ReplayEngine
from rif_runtime.runtime import RIFRuntime
from rif_runtime.schemas import PolicyRequest
from rif_runtime.storage.jsonl import HashChainedJsonlStore, JsonlStore

SEPARATORS = ["\u2028", "\u2029", "\x85"]
IDS = ["U+2028", "U+2029", "U+0085"]


@pytest.mark.parametrize("char", SEPARATORS, ids=IDS)
def test_audit_and_restart_survive_separator_in_target(tmp_path, char):
    target = f"before{char}after"
    runtime = RIFRuntime(tmp_path)
    runtime.evaluate(PolicyRequest(actor="user:1", action="run.create", target=target))

    # The raw character is on disk: this is the shape of already affected logs.
    assert char in (tmp_path / "decisions.jsonl").read_text(encoding="utf-8")
    # No posture transition, so restart has to replay the decision log.
    assert not (tmp_path / "posture_history.jsonl").exists()

    audit = RIFRuntime(tmp_path).audit_summary()

    assert audit["persisted"]["decisions_total"] == 1
    assert audit["decision_chain"]["verified"] is True
    assert (
        ReplayEngine(tmp_path / "decisions.jsonl").recover().historical_decisions == 1
    )
    assert runtime.decisions_store.read_all()[0]["target"] == target


@pytest.mark.parametrize("store_type", [JsonlStore, HashChainedJsonlStore])
@pytest.mark.parametrize("char", SEPARATORS, ids=IDS)
def test_stores_read_raw_separators_and_crlf(tmp_path, store_type, char):
    path = tmp_path / "log.jsonl"
    rows = [{"text": f"a{char}b"}, {"text": "plain"}]
    body = "\r\n".join(json.dumps(row, ensure_ascii=False) for row in rows)
    path.write_bytes(f"{body}\r\n\r\n".encode())

    assert store_type(path).read_all() == rows
