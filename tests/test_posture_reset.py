"""An operator de-escalation must hold until *new* denials earn a new posture.

Denials the operator has already answered for used to stay in the reflexive
count, so the first decision after a reset re-locked the runtime.
"""

import json
from pathlib import Path

import pytest

from rif_runtime.runtime import RIFRuntime
from rif_runtime.schemas import Decision, PolicyDecision, PolicyRequest, Posture


def _deny(runtime: RIFRuntime, count: int) -> None:
    for i in range(count):
        decision = runtime.evaluate(
            PolicyRequest(
                actor="agent:noisy",
                action="http.request",
                target=f"https://evil{i}.example.com",
            )
        )
        assert decision.decision == Decision.deny


def _create_run(runtime: RIFRuntime) -> PolicyDecision:
    return runtime.evaluate(
        PolicyRequest(actor="user:other", action="run.create", target="hello")
    )


def _locked_by_denials(tmp_path: Path) -> RIFRuntime:
    runtime = RIFRuntime(data_dir=tmp_path)
    _deny(runtime, 20)
    assert runtime.posture == Posture.locked
    return runtime


def test_reset_is_not_undone_by_the_next_allowed_decision(tmp_path: Path) -> None:
    runtime = _locked_by_denials(tmp_path)

    runtime.set_posture(Posture.normal)

    for _ in range(3):
        assert _create_run(runtime).decision == Decision.allow
        assert runtime.posture == Posture.normal


def test_denials_while_locked_do_not_survive_reset(tmp_path: Path) -> None:
    """Requests refused only because of the lock are denials too."""
    runtime = _locked_by_denials(tmp_path)
    for _ in range(25):
        assert _create_run(runtime).matched_rule == "posture.locked"

    runtime.set_posture(Posture.normal)

    assert _create_run(runtime).decision == Decision.allow
    assert runtime.posture == Posture.normal


def test_new_denials_after_reset_escalate_at_the_same_thresholds(
    tmp_path: Path,
) -> None:
    runtime = _locked_by_denials(tmp_path)
    runtime.set_posture(Posture.normal)

    seen = []
    for _ in range(20):
        _deny(runtime, 1)
        seen.append(runtime.posture)

    assert seen[1] == Posture.normal
    assert seen[2] == Posture.elevated
    assert seen[9] == Posture.restricted
    assert seen[18] == Posture.restricted
    assert seen[19] == Posture.locked


def test_partial_deescalation_holds(tmp_path: Path) -> None:
    runtime = _locked_by_denials(tmp_path)

    runtime.set_posture(Posture.elevated)

    assert _create_run(runtime).decision == Decision.allow
    assert runtime.posture == Posture.elevated


@pytest.mark.parametrize("posture", [Posture.normal, Posture.elevated])
def test_setting_equal_or_higher_posture_keeps_the_count(
    tmp_path: Path, posture: Posture
) -> None:
    """Only a relaxation acknowledges denials; tightening must not."""
    runtime = RIFRuntime(data_dir=tmp_path)
    _deny(runtime, 2)

    runtime.set_posture(posture)
    _deny(runtime, 8)

    assert runtime.posture == Posture.restricted


def test_reset_keeps_telemetry_and_audit_history(tmp_path: Path) -> None:
    runtime = _locked_by_denials(tmp_path)

    runtime.set_posture(Posture.normal)

    assert runtime.telemetry_summary() == {
        "recent_denials_60m": 20,
        "event_count": 20,
    }
    assert runtime.drift_vector().denial_rate == 1.0
    assert runtime.persisted_summary()["decisions_by_result"] == {"deny": 20}
    assert runtime.verify_decision_chain()["verified"] is True


def test_live_and_restarted_runtimes_agree_after_reset(tmp_path: Path) -> None:
    runtime = _locked_by_denials(tmp_path)
    runtime.set_posture(Posture.normal)
    _create_run(runtime)

    assert RIFRuntime(data_dir=tmp_path).posture == runtime.posture == Posture.normal
    rows = (tmp_path / "posture_history.jsonl").read_text().splitlines()
    assert json.loads(rows[-1])["new_posture"] == "normal"


def _break_posture_history(
    runtime: RIFRuntime, monkeypatch: pytest.MonkeyPatch
) -> None:
    def fail(record: dict[str, object]) -> None:
        raise OSError("posture history is not writable")

    monkeypatch.setattr(runtime.posture_store, "append", fail)


def test_failed_reset_write_leaves_the_runtime_locked(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A relaxation that cannot be recorded must not take effect."""
    runtime = _locked_by_denials(tmp_path)

    with monkeypatch.context() as broken:
        _break_posture_history(runtime, broken)
        with pytest.raises(OSError, match="not writable"):
            runtime.set_posture(Posture.normal)

        assert runtime.posture == Posture.locked
        assert _create_run(runtime).matched_rule == "posture.locked"

    runtime.set_posture(Posture.normal)
    assert _create_run(runtime).decision == Decision.allow


def test_failed_write_does_not_block_tightening(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """An operator lock must hold even when it cannot be recorded."""
    runtime = RIFRuntime(data_dir=tmp_path)
    _break_posture_history(runtime, monkeypatch)

    with pytest.raises(OSError, match="not writable"):
        runtime.set_posture(Posture.locked)

    assert runtime.posture == Posture.locked
