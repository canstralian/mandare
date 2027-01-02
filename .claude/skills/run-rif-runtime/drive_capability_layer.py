"""Drive RIF Runtime's Capability Layer end-to-end: policy evaluation, then
execution through the kernel. Run from the repo root with the project's venv:

    python .claude/skills/run-rif-runtime/drive_capability_layer.py

This exercises the direct-invocation path (no server, no CLI process) that
the Capability Layer is reachable through today — see SKILL.md's "Capability
Layer (direct invocation)" section for why.
"""

from __future__ import annotations

import json
import sys

from rif_runtime.capabilities.echo import EchoCapability
from rif_runtime.capabilities.registry import CapabilityRegistry
from rif_runtime.configuration.policies import PolicyRule
from rif_runtime.execution.exceptions import CapabilityNotFoundError
from rif_runtime.execution.kernel import ExecutionKernel
from rif_runtime.execution.manifest import ExecutionManifest
from rif_runtime.policy import PolicyEngine
from rif_runtime.schemas import Decision, EnvironmentProfile, PolicyRequest, Posture

# The rule the demo relies on. It names the action the manifest below actually
# submits (``ping`` on the ``echo`` capability), because that is what policy is
# asked to authorize. A rule for some other action, such as ``capability.echo``,
# would not authorize this execution once policy fails closed.
ALLOW_DEMO_PING = PolicyRule(
    id="allow_demo_echo_ping",
    effect="allow",
    action="ping",
    target="echo",
    reason="demo: echo ping explicitly allowed",
)


def demo_manifest() -> ExecutionManifest:
    return ExecutionManifest(
        actor="agent:demo",
        capability="echo",
        action="ping",
        parameters={"payload": "hello from the run-skill driver"},
    )


def policy_request_for(manifest: ExecutionManifest) -> PolicyRequest:
    """Build the policy request for exactly what the manifest will execute.

    Mirrors ``RIFRuntime.execute_capability()``: the manifest's own action is
    evaluated, with the capability as the target when none is given. Evaluating
    any other request would show an allow for something that is not the action
    being run.
    """
    return PolicyRequest(
        actor=manifest.actor,
        action=manifest.action,
        target=manifest.target or manifest.capability,
        context={
            "capability": manifest.capability,
            "manifest_id": manifest.manifest_id,
            **manifest.metadata,
        },
    )


def run_allowed_echo() -> None:
    """Demonstrates the allow path. The policy engine fails closed, so the
    allow comes from an explicit rule naming the submitted action; without it
    the request is denied with ``default.deny``. An unexpected denial here
    means the policy/environment setup changed — raise rather than silently
    reporting success with nothing executed."""
    registry = CapabilityRegistry([EchoCapability()])
    kernel = ExecutionKernel(registry)
    policy = PolicyEngine()
    profile = EnvironmentProfile(networking_type="unrestricted")

    manifest = demo_manifest()
    req = policy_request_for(manifest)
    decision = policy.evaluate(req, "demo", profile, Posture.normal, [ALLOW_DEMO_PING])
    print(f"policy decision: {decision.decision} ({decision.reason})")

    if decision.decision != Decision.allow:
        raise RuntimeError(f"unexpected policy denial: {decision.reason}")

    result = kernel.execute(manifest)
    print(f"execution status: {result.status}")
    print(f"execution output: {json.dumps(result.output)}")


def run_locked_posture_denial() -> None:
    """Demonstrates the deny path: Posture.locked denies unconditionally
    (PolicyEngine.evaluate()'s first check), before the capability is ever
    resolved or executed."""
    policy = PolicyEngine()
    profile = EnvironmentProfile(networking_type="unrestricted")

    req = PolicyRequest(actor="agent:demo", action="capability.echo", target="echo")
    decision = policy.evaluate(req, "demo", profile, Posture.locked)
    print(f"policy decision: {decision.decision} ({decision.reason})")

    if decision.decision == Decision.allow:
        raise RuntimeError("expected posture.locked to deny, but it allowed")

    print("execution skipped: policy denied")


def run_unregistered_capability() -> None:
    """Shows the error a new provider adapter (e.g. a Hugging Face capability)
    must resolve by registering itself — this is the exact failure mode
    before that registration exists."""
    kernel = ExecutionKernel(CapabilityRegistry([]))
    manifest = ExecutionManifest(
        actor="agent:demo", capability="huggingface.infer", action="generate"
    )
    try:
        kernel.execute(manifest)
    except CapabilityNotFoundError as exc:
        print(f"CapabilityNotFoundError (expected): {exc}")


if __name__ == "__main__":
    run_allowed_echo()
    print("---")
    run_locked_posture_denial()
    print("---")
    run_unregistered_capability()
    sys.exit(0)
