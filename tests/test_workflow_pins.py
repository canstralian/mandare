"""Keep external actions and reusable workflows pinned in the existing CI gate."""

import re
from pathlib import Path
from unittest import TestCase

import yaml

WORKFLOWS = Path(__file__).resolve().parents[1] / ".github" / "workflows"


def _unpinned(source: str) -> list[str]:
    failures = []
    for name, job in yaml.safe_load(source)["jobs"].items():
        # A job can call a reusable workflow. Its steps can call actions.
        for item in (job, *job.get("steps", [])):
            if "uses" not in item:
                continue
            ref = item["uses"]
            if ref.startswith(("./", "$/")):
                continue
            if ref.startswith("docker://"):
                pinned = re.fullmatch(r"docker://[^@\s]+@sha256:[0-9a-f]{64}", ref)
            else:
                pinned = re.fullmatch(r"[^@\s]+@[0-9a-fA-F]{40}", ref)
            if not pinned:
                failures.append(f"{name} uses {ref}")
    return failures


class TestWorkflowPins(TestCase):
    def test_external_references_are_pinned(self) -> None:
        paths = sorted(p for p in WORKFLOWS.iterdir() if p.suffix in {".yml", ".yaml"})
        self.assertTrue(paths, "No workflow files found")
        for path in paths:
            with self.subTest(workflow=path.name):
                self.assertEqual(_unpinned(path.read_text(encoding="utf-8")), [])

    def test_checks_calls_and_steps_without_matching_shell_text(self) -> None:
        source = """
        jobs:
          audit:
            uses: example/ci/.github/workflows/audit.yml@main
          build:
            steps:
              - uses: example/tool@v1
              - uses: example/tool/path@abc1234
              - uses: ./local
              - run: 'echo "uses: example/tool@main"'
        """
        self.assertEqual(
            _unpinned(source),
            [
                "audit uses example/ci/.github/workflows/audit.yml@main",
                "build uses example/tool@v1",
                "build uses example/tool/path@abc1234",
            ],
        )
