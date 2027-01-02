"""Drive RIF Runtime's Capability Layer end-to-end: policy evaluation,
capability admission, then execution. Run from the repo root with the project's
venv:

    python .claude/skills/run-rif-runtime/drive_capability_layer.py

Execution goes through ``RIFRuntime.execute_capability()``, which evaluates the
manifest's own action, so the action policy allows is the action that runs. No
server or CLI process is involved -- see SKILL.md's "Capability Layer (direct
invocation)" section. State is written to a temporary directory.
"""

from __future__ import annotations

import json
import sys
import tempfile

from rif_runtime.capabilities.echo import EchoCapability
from rif_runtime.capabilities.models import (
    CapabilityEvaluation,
    CapabilityIntegrity,
    CapabilityLifecycle,
    CapabilityProvenance,
    CapabilityRecord,
    CapabilityStatus,
)
from rif_runtime.capabilities.registry import CapabilityRegistry
from rif_runtime.configuration.policies import PolicyRule
from rif_runtime.execution.exceptions import CapabilityNotFoundError
from rif_runtime.execution.kernel import ExecutionKernel
from rif_runtime.execution.manifest import ExecutionManifest
from rif_runtime.execution.result import ExecutionResult, ExecutionStatus
from rif_runtime.runtime import RIFRuntime
from rif_runtime.schemas import Posture


def build_runtime(data_dir: str) -> RIFRuntime:
    """A runtime with echo registered and its ``ping`` action allowed.

    Both are needed: the record lets the registry admit the capability, and the
    rule lets policy allow the action. The record's values are demo
    placeholders, not real provenance or signature evidence."""
    runtime = RIFRuntime(data_dir=data_dir)
    runtime.register_capability(
        EchoCapability(),
        CapabilityRecord(
            id="echo",
            name="echo",
            provenance=CapabilityProvenance(
                source="builtin:demo", publisher="rif-runtime", version="1.0.0"
            ),
            integrity=CapabilityIntegrity(
                digest="sha256:demo", signature="sig:demo", verified=True
            ),
            lifecycle=CapabilityLifecycle(status=CapabilityStatus.evaluated),
            evaluations=[
                CapabilityEvaluation(
                    evaluator="demo", suite="run-skill-driver", passed=True, score=1.0
                )
            ],
        ),
    )
    runtime.policy_store.upsert(
        PolicyRule(
            id="allow_demo_echo_ping",
            effect="allow",
            action="ping",
            target="echo",
            reason="demo: echo ping explicitly allowed",
        )
    )
    return runtime


def execute_ping(runtime: RIFRuntime) -> ExecutionResult:
    """Execute echo's ``ping`` and print the decision recorded for it."""
    result = runtime.execute_capability(
        ExecutionManifest(
            actor="agent:demo",
            capability="echo",
            action="ping",
            parameters={"payload": "hello from the run-skill driver"},
        )
    )
    decision = runtime.capability_evidence_store.read_all()[-1]["policy_decision"]
    print(f"policy decision: {decision['decision']} ({decision['reason']})")
    print(f"evaluated action: {decision['action']}")
    return result


def run_allowed_echo() -> None:
    """Demonstrates the allow path. An unexpected denial means the policy or
    environment setup changed -- raise rather than silently reporting success
    with nothing executed."""
    with tempfile.TemporaryDirectory() as data_dir:
        result = execute_ping(build_runtime(data_dir))
        if result.status is not ExecutionStatus.SUCCEEDED:
            raise RuntimeError(f"unexpected result: {result.message}")

        print(f"execution status: {result.status}")
        print(f"execution output: {json.dumps(result.output)}")


def run_locked_posture_denial() -> None:
    """Demonstrates the deny path: the same allowed action is denied under
    Posture.locked, before the capability is admitted or executed."""
    with tempfile.TemporaryDirectory() as data_dir:
        runtime = build_runtime(data_dir)
        runtime.set_posture(Posture.locked)
        result = execute_ping(runtime)
        if result.status is not ExecutionStatus.DENIED:
            raise RuntimeError("expected posture.locked to deny, but it did not")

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
