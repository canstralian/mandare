"""Smoke test for the run-rif-runtime skill's capability-layer driver.

Runs .claude/skills/run-rif-runtime/drive_capability_layer.py exactly as
documented in SKILL.md and asserts on its stdout, so the skill's documented
claim stays covered by the test suite rather than resting on manual
verification alone.
"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

DRIVER = (
    Path(__file__).resolve().parents[1]
    / ".claude"
    / "skills"
    / "run-rif-runtime"
    / "drive_capability_layer.py"
)


def test_drive_capability_layer_driver_runs_clean() -> None:
    result = subprocess.run(
        [sys.executable, str(DRIVER)],
        capture_output=True,
        text=True,
        timeout=30,
    )

    assert result.returncode == 0, result.stderr
    assert "policy decision: allow" in result.stdout
    assert "execution status: succeeded" in result.stdout
    assert '"payload": "hello from the run-skill driver"' in result.stdout
    assert "policy decision: deny (runtime locked)" in result.stdout
    assert "execution skipped: policy denied" in result.stdout
    assert (
        "CapabilityNotFoundError (expected): Unknown capability: huggingface.infer"
        in result.stdout
    )


def _load(name: str, path: Path):
    import importlib.util

    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _load_driver():
    return _load("drive_capability_layer", DRIVER)


def test_driver_evaluates_the_action_it_executes() -> None:
    """The demo's policy request must be the one its manifest produces."""
    driver = _load_driver()
    manifest = driver.demo_manifest()
    req = driver.policy_request_for(manifest)

    assert req.actor == manifest.actor
    assert req.action == manifest.action == "ping"
    assert req.target == manifest.capability == "echo"


def test_driver_rule_authorizes_governed_execution(tmp_path) -> None:
    """The demo's allow rule admits the same manifest through the governed
    RIFRuntime.execute_capability() path, and a rule for a different action
    (the old ``capability.echo`` rule) does not."""
    from rif_runtime.capabilities.echo import EchoCapability
    from rif_runtime.configuration.policies import PolicyRule
    from rif_runtime.execution.result import ExecutionStatus
    from rif_runtime.runtime import RIFRuntime

    admitted_echo_record = _load(
        "governed_execution_helpers",
        Path(__file__).resolve().parent / "capabilities" / "test_governed_execution.py",
    ).admitted_echo_record

    driver = _load_driver()

    allowed = RIFRuntime(data_dir=tmp_path / "allowed")
    allowed.register_capability(EchoCapability(), admitted_echo_record())
    allowed.policy_store.upsert(driver.ALLOW_DEMO_PING)
    assert allowed.execute_capability(driver.demo_manifest()).status is (
        ExecutionStatus.SUCCEEDED
    )

    wrong_action = RIFRuntime(data_dir=tmp_path / "wrong_action")
    wrong_action.register_capability(EchoCapability(), admitted_echo_record())
    wrong_action.policy_store.upsert(
        PolicyRule(
            id="allow_demo_echo",
            effect="allow",
            action="capability.echo",
            target="echo",
            reason="rule for a different action",
        )
    )
    assert wrong_action.execute_capability(driver.demo_manifest()).status is (
        ExecutionStatus.DENIED
    )
