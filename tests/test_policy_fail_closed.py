from fastapi.testclient import TestClient

from rif_runtime import api
from rif_runtime.configuration.policies import PolicyRule
from rif_runtime.policy import PolicyEngine
from rif_runtime.runtime import RIFRuntime
from rif_runtime.schemas import EnvironmentProfile, PolicyRequest, Posture


def _request(action: str = "http.request") -> PolicyRequest:
    return PolicyRequest(
        actor="agent:test",
        action=action,
        target="https://unmatched.example.net",
    )


def _open_profile() -> EnvironmentProfile:
    return EnvironmentProfile(networking_type="open", allowed_hosts=[])


def test_unmatched_request_is_denied_when_no_policy_rules_exist():
    decision = PolicyEngine().evaluate(
        _request(), "RIF_Test", _open_profile(), Posture.normal
    )

    assert decision.decision == "deny"
    assert decision.matched_rule == "default.deny"
    assert decision.reason == "no applicable policy rule"


def test_explicit_allow_still_wins_over_fail_closed_fallback():
    rule = PolicyRule(
        id="allow_example",
        effect="allow",
        action="http.request",
        target="unmatched.example.net",
    )

    decision = PolicyEngine().evaluate(
        _request(), "RIF_Test", _open_profile(), Posture.normal, [rule]
    )

    assert decision.decision == "allow"
    assert decision.matched_rule == "policy.allow_example"


def test_configured_catch_all_still_controls_unmatched_requests():
    rule = PolicyRule(
        id="deny_everything",
        effect="deny",
        action="*",
        target="*",
        reason="explicit catch-all",
    )

    decision = PolicyEngine().evaluate(
        _request(), "RIF_Test", _open_profile(), Posture.normal, [rule]
    )

    assert decision.decision == "deny"
    assert decision.matched_rule == "policy.deny_everything"
    assert decision.reason == "explicit catch-all"


def test_locked_posture_still_precedes_fail_closed_fallback():
    decision = PolicyEngine().evaluate(
        _request(), "RIF_Test", _open_profile(), Posture.locked, []
    )

    assert decision.decision == "deny"
    assert decision.matched_rule == "posture.locked"


def test_unconfigured_destructive_action_is_denied_without_rules():
    """The case from the 15 Dec review: no rules must not mean allow-all."""
    request = PolicyRequest(actor="agent:test", action="shell.exec", target="rm -rf /")

    decision = PolicyEngine().evaluate(
        request, "RIF_Test", _open_profile(), Posture.normal, []
    )

    assert decision.decision == "deny"
    assert decision.matched_rule == "default.deny"


def test_deleting_the_catch_all_through_the_api_fails_closed(tmp_path, monkeypatch):
    """Issue #40's path: one DELETE used to turn deny-by-default into allow-all."""
    monkeypatch.setenv("RIF_CONTROL_PLANE_API_KEYS", "test-key")
    monkeypatch.setattr(api, "runtime", RIFRuntime(data_dir=tmp_path))
    client = TestClient(api.app)
    headers = {"X-API-Key": "test-key"}

    def evaluate(action: str, target: str) -> dict[str, str]:
        response = client.post(
            "/v1/policy/evaluate",
            json={"actor": "agent:test", "action": action, "target": target},
            headers=headers,
        )
        assert response.status_code == 200
        return response.json()

    before = evaluate("shell.exec", "rm -rf /")
    assert before["matched_rule"] == "policy.deny_unknown_by_default"

    deleted = client.delete("/v1/policies/deny_unknown_by_default", headers=headers)
    assert deleted.status_code == 200

    after = evaluate("shell.exec", "rm -rf /")
    assert after["decision"] == "deny"
    assert after["matched_rule"] == "default.deny"

    listed = evaluate("http.request", "https://api.anthropic.com/v1/messages")
    assert listed["decision"] == "allow"
    assert listed["matched_rule"] == "policy.allow_known_model_hosts"
