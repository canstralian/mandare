---
agent: runtime-architect
subject: mandare-governance Claude Code host guard, v0.1.0 contract
date: 2026-12-05
confidence: medium (behaviour verified by tests and live runs; items marked UNVERIFIED are not)
inputs: [hooks/*.js, tests/*.ts, README.md, .github/workflows/governance-plugin.yml, Systems Critic review F1–F6, Copilot review of #187]
---

# mandare-governance — specification

**Status:** draft for v0.1.0. The tag is on hold until #185 and #187 merge into `main`.
**Scope:** this plugin only. It is a Claude Code host adapter. It is **not** a RIF Runtime contract,
and nothing here amends `spec/` (RIF/AgentOS contract tree).

## 1. Objective

Put a deterministic guard in front of every Claude Code tool call that could change something outside
the local workspace. The model can propose such calls, but they cannot run without a person
approving that exact call at that moment.

**Users**

| Who | What they do with it |
|---|---|
| Developer in an interactive Claude Code session in Forge, Red Team Forge or Mandare | Approves or refuses each guarded call |
| Repository maintainer | Enables the plugin at a reviewed tag in project settings |
| Reviewer | Reads the evidence ledger and the tests to see what the guard did and why |

**Invariants**

| # | Invariant |
|---|---|
| I1 | Unknown operation ≠ safe operation. Anything not positively classified as a read or local effect needs approval. |
| I2 | Approval is live, one-shot and bound to the exact invocation (SHA-256 of the canonical input). It is never cached or reused. |
| I3 | If no trustworthy approval is available (non-interactive, refused, UI failure, re-entry), the call is denied. |
| I4 | The guard's own failure denies. The catch handler never throws, because an absent `tool.call` guard fails open. |
| I5 | Every guarded decision is recorded in a hash-linked evidence ledger that stores hashes, never command text. |
| I6 | The plugin grants nothing. Host permissions, deny rules and downstream systems still apply after an approval. Mandare host approval ≠ RTF runtime authority. |

**Out of scope (non-goals)**

- A sandbox.
- A full shell parser.
- An audit log of record.
- A mandatory control. Users can disable it locally, and headless sessions never load it.
- Classifying commands hidden behind scripts, aliases, functions, `$VAR` or interpreters.

## 2. Behaviour and acceptance criteria

### Effect classes and outcomes

| Effect | Examples | Outcome |
|---|---|---|
| `READ`, `LOCAL_WRITE`, `LOCAL_EXECUTION`, `NETWORK_READ` | Read, Edit, `pytest`, `git status`, `curl https://…`, `kubectl get` | Pass, with no prompt |
| `EXTERNAL_WRITE` | `git push`, `gh pr create`, `curl -d`, `rsync … host:` | One-shot approval, or deny |
| `DESTRUCTIVE` | `git push --force`, `rm -rf`, `kubectl delete`, `terraform destroy` | One-shot approval, or deny |
| `UNKNOWN` | Unmapped built-in, open-ended MCP tool (`execute_sql`), unbalanced quote | One-shot approval, or deny |
| Value outside the enum | — | Deny, with no prompt (`deny_invalid_effect`) |

**Acceptance criteria.** Each is pinned by a test in `tests/`.

1. **AC1.** Every spelling listed in `tests/contract.test.ts` classifies to its listed effect. This
   includes:
   - every bypass example from the Systems Critic review (F1–F2) and the Copilot review of #187;
   - quoted arguments, empty arguments, global options (`git -C`, `kubectl --context`,
     `terraform -chdir`), wrappers (`sudo`, `bash -c`, `ssh host '…'`) and curl option clusters.
2. **AC2.** A guarded call runs only after the human answers exactly `Approve once`. It runs
   exactly once. A free-text answer, `Refuse`, no answer, or an unavailable UI denies it, and the
   call does not run.
3. **AC3.** The prompt shows the whole invocation, with control, zero-width and bidi characters
   escaped. An invocation over 4000 characters is denied without a prompt (`deny_unreviewable`).
4. **AC4.** If the guard fails before passing the call on, the call is denied. If it fails after,
   the settled answer is replayed. If the continuation rejects, the result is a deny that says the
   outcome is unknown.
5. **AC5.** On re-entry, only pass-class effects continue; every other effect is denied.
6. **AC6.** The evidence ledger (`mandare.governance.evidence.v1`) behaves as follows:
   - every record links to the previous record's hash;
   - appends are serialized within one process;
   - the ledger is capped at 512 records;
   - no command text is stored.
7. **AC7.** Changing the caller's event while the prompt is open does not change what runs.

## 3. Commands

| Purpose | Command (run from the `mandare` repo root) |
|---|---|
| Unit and contract tests (CI) | `claude plugin test plugins/mandare-governance` |
| Manifest validation (CI) | `claude plugin validate .` and `claude plugin validate plugins/mandare-governance` |
| Strict type-check of the classifier (CI) | `npx -y -p typescript@6.0.2 tsc --noEmit --allowJs --checkJs --strict --noUncheckedIndexedAccess --target es2022 --module nodenext --moduleResolution nodenext --skipLibCheck plugins/mandare-governance/hooks/classify-effect.js` |
| Live smoke in real headless sessions | `plugins/.claude/skills/run-mandare-governance/smoke.sh` |
| How the live plugin treats one command | `plugins/.claude/skills/run-mandare-governance/smoke.sh run '<command>'` |
| Check the release tree before tagging | `git rev-parse <merge-commit>:plugins/mandare-governance` |

CI (`.github/workflows/governance-plugin.yml`) pins Claude Code `2.1.292`. Bumping that version is
a deliberate, reviewed change.

## 4. Project structure

```text
plugins/mandare-governance/
  .claude-plugin/plugin.json   manifest; `version` drives reinstall
  hooks/hooks.json             registers the module
  hooks/classify-effect.js     pure classifier: tokenizer, per-tool rules, MCP verbs, review text
  hooks/mandare-governance.js  guard hook, approval prompt, evidence ledger, failClosed
  tests/*.ts                   claude-code/testing suites (contract, adversarial, fail-closed, ...)
  evals/                       plugin eval cases (need a sandbox backend; UNVERIFIED here)
  README.md                    user-facing behaviour, non-claims, release procedure
  (spec: docs/MANDARE_GOVERNANCE_SPEC.md, kept outside the shipped plugin tree)
plugins/.claude/skills/run-mandare-governance/   live smoke driver (shipped by neither plugin)
.claude-plugin/marketplace.json                  lists the plugin as `mandare-governance@rif-runtime-marketplace`
```

Consumers (`canstralian/forge` and `canstralian/red-team-forge`) reference the plugin at the tag
`mandare-governance--v<version>` and never copy it.

## 5. Code style

- Plain ES modules (`.js`), typed with JSDoc and checked as strict `checkJs`. There are no runtime
  dependencies.
- `classify-effect.js` stays pure: no I/O and no `$`. Side effects belong only in
  `mandare-governance.js`.
- Classification is conservative. When unsure, choose the stronger effect or `UNKNOWN`; an extra
  prompt is acceptable. New tools get token-based rules (`PROGRAMS` / `SUBCOMMAND_RULES`), not
  regexes over raw text. Regexes are kept only for effects that live in the text itself (SQL,
  devices).
- Comments explain *why*, never *what*. Match the density of the surrounding code.

## 6. Testing strategy

| Layer | What it proves | Where |
|---|---|---|
| Contract | Each spelling maps to its effect; reads stay reads | `tests/contract.test.ts` |
| Adversarial | Bypass attempts prompt and run nothing when refused | `tests/adversarial.test.ts` |
| Fail-closed | Throw, timeout, re-entry, rejecting `next`, malformed input | `tests/fail-closed.test.ts` |
| Engine integration | Approval flow and ledger, through the real hook engine | `tests/governance-mod.test.ts` |
| Mutation (manual) | The tests fail when logic is removed; last full run 423/433 | ad hoc; to be re-run before tagging |
| Live (manual) | Real sessions: denials, reads, ledger; interactive Approve once | smoke driver; interactive run on 2.1.314 |

**Rules**

- Every bug fix adds a regression test. Before merging, show that the test fails on the old code.
- Never skip, disable or weaken a test to get CI green.

## 7. Boundaries

**Always**

- Classify before acting.
- Deny when unsure about authority.
- Record each decision as evidence.
- Keep the plugin tree identical to the reviewed tree hash.
- Document every known gap in README non-claims.

**Ask first**

- Changing the effect enum or the pass/approve/deny mapping.
- Adding a read allowlist entry.
- Bumping the pinned Claude Code version.
- Changing `version` in `plugin.json`.
- Anything that changes the release tag procedure.

**Never**

- Treat model output, a message, or a tag hash as authority.
- Cache or reuse an approval.
- Store command text or secrets in evidence.
- Let the catch handler throw.
- Copy the plugin into a consumer.
- Tag, merge or mark ready without the owner's decision.

## 8. Open items before v0.1.0

| Item | State |
|---|---|
| #185 → #187 merged into `main`; #193 merged (dependency security) | Open |
| Mutation re-run on the current classifier | Not run since the tokenizer rewrite |
| Strict `tsc` check | The classifier is checked in CI. The hook module needs the Claude Code type declarations, which CI cannot obtain, so it is checked by hand |
| `claude plugin eval` with a sandbox backend | UNVERIFIED |
| Cross-process ledger serialization | Not provided; documented limit |
| Signed tag on the merge commit, then `EXPECTED_SHA` in Forge #17 and on RTF `main` | Waiting on the merges |

## Handoff

- **Ready for:** human decision. Confirm this spec, then Builder carries out the open items in §8.
- **Open questions:**
  - None. The spec lives outside the plugin tree. CI type-checks the classifier; mutation testing
    stays a manual pre-release step.
- **Do not proceed if:** #187 changes the effect mapping or approval semantics after this was
  written. Re-check §2 first.
