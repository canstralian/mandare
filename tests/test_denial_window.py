"""Allowed traffic must not push denials out of the auto-lock count."""

from datetime import UTC, datetime, timedelta
from pathlib import Path

from rif_runtime.governance.telemetry import TelemetryStore
from rif_runtime.runtime import RIFRuntime
from rif_runtime.schemas import Decision, PolicyDecision, PolicyRequest, Posture


def _decision(decision: Decision, *, minutes_ago: int = 0) -> PolicyDecision:
    return PolicyDecision(
        decision=decision,
        actor="agent:test",
        action="http.request",
        target="https://example.com",
        environment="test",
        posture=Posture.normal,
        reason="test",
        matched_rule="test",
        timestamp=datetime.now(UTC) - timedelta(minutes=minutes_ago),
    )


def _evaluate(runtime: RIFRuntime, action: str) -> Decision:
    return runtime.evaluate(
        PolicyRequest(actor="agent:test", action=action, target="t")
    ).decision


def test_denials_spread_through_allowed_traffic_still_lock(tmp_path: Path) -> None:
    """20 denials, 60 allows apart: never more than 17 in any 1,000 decisions."""
    runtime = RIFRuntime(data_dir=tmp_path)

    for _ in range(20):
        assert runtime.posture != Posture.locked
        assert _evaluate(runtime, "shell.exec") == Decision.deny
        if runtime.posture != Posture.locked:
            for _ in range(60):
                assert _evaluate(runtime, "run.create") == Decision.allow

    assert runtime.posture == Posture.locked


def test_allowed_traffic_does_not_hide_denials_from_the_summary() -> None:
    store = TelemetryStore()
    for _ in range(5):
        store.record(_decision(Decision.deny))
    for _ in range(store.max_events):
        store.record(_decision(Decision.allow))

    assert store.denial_count() == 5
    assert len(store.events) == store.max_events


def test_denials_older_than_the_window_do_not_count() -> None:
    store = TelemetryStore()
    store.record(_decision(Decision.deny, minutes_ago=61))
    store.record(_decision(Decision.deny, minutes_ago=59))

    assert store.denial_count(minutes=60) == 1


def test_denial_memory_is_bounded() -> None:
    """Dropping the oldest denials is safe: the cap is far above every threshold."""
    store = TelemetryStore(max_events=50)
    for _ in range(80):
        store.record(_decision(Decision.deny))

    assert store.denial_count() == 50
    assert len(store.denials) == 50
