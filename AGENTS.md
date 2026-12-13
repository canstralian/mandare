# AGENTS.md

Single source of agent instructions for RIF Runtime. `CLAUDE.md` imports this file;
`.codex/AGENTS.md` supplements it.

## What this repository is

A governed Python runtime: FastAPI service (`rif_runtime.api:app`) and Typer CLI (`rif`).
Persistence is local JSON/JSONL by default, with an **optional** Supabase integration for
run/evidence persistence and JWT verification.

```text
request -> policy evaluation -> decision -> posture / graph / telemetry -> persistence -> replay / inspection
```

Source of truth: `src/rif_runtime/` — `api.py` (routes), `cli.py` (commands), `runtime.py`,
`policy.py`, `schemas.py`, `replay.py`, `auth.py`, `security.py`, `audit.py`,
`integrations/supabase.py`. Read `ARCHITECTURE.md`, `SECURITY.md`, `spec/README.md` and
`docs/README.md` (documentation authority) as the task requires; `CONTRIBUTING.md` for
contributor expectations. Never describe future execution, evidence, provider-inference or
autonomous-evolution architecture as shipped behaviour.

## Commands

Install (locked; this is what CI uses):

```bash
python -m pip install --require-hashes -r requirements/dev.txt
python -m pip install -e . --no-deps
```

Unlocked (what a new user gets; CI's `clean-clone` job): `pip install -r requirements.txt`,
`pip install -e . --no-deps`, `pip install -r requirements-dev.txt`.

Gate — the `merge-gate.yml` locked job runs exactly these:

```bash
ruff check .
ruff format --check .
mypy src/rif_runtime --ignore-missing-imports
pytest -q
```

Dependency or security changes also: `pip-audit --requirement requirements/runtime.txt --disable-pip`,
the same for `requirements/dev.txt`, and `bandit -r src` (CI: `bandit.yml`). `make lint` runs strict
`mypy src/ tests/`, which is advisory and known-failing; it is not the gate.

CLI (only these exist; check `cli.py` before citing any other): `rif serve`,
`rif check <actor> <action> <target>`, `rif replay [decisions_path]`,
`rif msf-check <capability> <target> [--mode ...] [--actor ...] [--scope-id ...]`.

## Precedence when instructions collide

1. `SECURITY.md` and the human gates below
2. This file
3. Specification boundaries in `spec/` and open specification reviews; `docs/README.md` for
   documentation authority
4. Skills — repo-local `.claude/skills/` first, then plugin skills such as `/rif-runtime:*`
5. Global or personal style guidance

On a safety or authority conflict the stricter rule wins, whatever its rank; report the
conflict instead of resolving it silently. Skills add procedure, never authority.

## Done criteria

- The four gate commands exit 0, run in this session, with output captured. Do not claim a
  CI check passed without inspecting its run.
- Behaviour changes update implementation-backed docs in the same change; historical release
  notes stay historical.
- No capability, performance, compliance or maturity claim without code, test or workflow
  evidence; mark the rest `[UNVERIFIED]`.

## Human gates

- Mutable control-plane operations require `X-API-Key` against `RIF_CONTROL_PLANE_API_KEYS`
  and fail closed when none are configured. Never weaken that default.
- Model output is never authority. A provider API key is configuration, not a RIF policy
  decision authorising egress.
- A change crossing identity, capability, evidence, replay, MCP or provider-egress boundaries
  waits for the open specification review; do not implement a competing contract.
- Push, merge, deploy and release need explicit human approval.

## Runtime state

State lives under `data/`; set `RIF_DATA_DIR` for isolation. Tests use temporary directories.
Posture persists across restarts: a new `RIFRuntime()` is not a clean posture if state exists.
