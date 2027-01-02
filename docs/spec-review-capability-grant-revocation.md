# Specification Review — Capability Grant Revocation

**Repository:** canstralian/mandare
**Governs:** issue, single use, revocation and restart behaviour of `CapabilityToken` grants
**Proposed identifier:** `RIF-REV-001@0.1.0`
**Status:** `Draft` — open for review. No implementation is authorized by this document.
**Document Lifecycle:** `Draft` (current) → `Approved Pending Governance Completion` → `Ratified` → `Superseded`
**Track:** B (Specification). Queued, as agreed by the owner on 28 December 2026: it MUST NOT become active while another Track B review is active.
**Depends on:** `docs/spec-review-identity-spine-migration.md`, `docs/spec-review-capability-snapshot-authority.md`, `spec/mcp/SPEC.md` §6 and OD-3, issue #14
**Evidence baseline:** `main` at `e92bdd1`, 28 December 2026

---

## 1. Decision requested

Approve three rules for capability grants:

1. **A grant dies with the process that issued it.** No restart, crash or restored file can bring one back.
2. **The ledger is evidence, never authority.** Nothing read from disk can make a grant valid.
3. **Withdraw first, record second. Record first, grant second.** Every failure then lands on the side of less authority.

One authority process holds live grant state in memory. This replaces the shared, replayed ledger assumed by the REV-FM test harness, a standalone prototype that is not in this repository.

**Urgency: low.** No shipped caller can turn a broker `allow` into a real effect (§2, F-10). This contract must exist before the first adapter that can, and need not displace stabilisation work before then.

---

## 2. Current behaviour

Each row was observed by running `e92bdd1`, or read from the file named.

| ID | Finding | Evidence |
|---|---|---|
| F-1 | One token was allowed three times in a row. There is no single-use check, although `spec/mcp/SPEC.md` §6.4 requires one. | Run |
| F-2 | Minting a token writes nothing. No record shows that it was issued. | Run |
| F-3 | TTL has no upper limit: a ten-year token was minted and allowed. The code defaults to 600 s; SPEC §6.3 says 300 s. | Run; `mcp/metasploit.py:219` |
| F-4 | A token can be minted while posture is `locked`. | Run |
| F-5 | Locking denies a token, but returning posture to `normal` makes the same token work again. | Run |
| F-6 | Without `RIF_MSF_BROKER_KEY`, the signing key is random per process, so tokens die on restart. | Run |
| F-7 | With that key set, tokens survive a restart. | Run |
| F-8 | Deleting the last row of `decisions.jsonl` still verifies as `true`. | Run; documented in `SECURITY.md` |
| F-9 | A torn last row of `decisions.jsonl` raises `JSONDecodeError` at startup when there is no posture history to restore from. | Run |
| F-10 | The HTTP evaluate route is always a dry run, `rif msf-check` accepts no token, and no adapter performs the action. | `api.py:192`, `cli.py:81` |

F-6 is the safe behaviour, and today it depends on leaving a setting blank. This review makes it a rule.

---

## 3. Scope

**Part A (§4–§9)** covers grant authority. It can be implemented once ratified.

**Part B (§10)** covers stopping work already in progress. Mandare starts no processes today, so Part B is an admission condition for future adapters and authorizes no code.

**Non-goals:** general policy rules, provider egress, multi-host authority, tamper-proof storage, and any change to `decisions.jsonl`.

---

## 4. Terms

| Term | Meaning |
|---|---|
| Grant | The authority represented by one `CapabilityToken`, identified by `token_id` |
| Authority instance | The single process currently allowed to issue, consume and revoke grants |
| `instance_id` | Random identifier created each time an authority instance starts |
| Consume | Spend a grant on one recorded `allow` decision |
| Withdraw | Make a grant unusable, by revocation or revoke-all |

This review does not introduce an "authority epoch". The capability snapshot review (§3.1) rejects "epoch" as a distinct term, so revoke-all is defined by its effect on outstanding grants instead.

---

## 5. Normative invariants

- **R-1 (No resurrection).** A crash, restart, retry, clock change, posture change or file restore MUST NOT make an unusable grant usable.
- **R-2 (Instance binding).** A grant MUST carry the issuing `instance_id` inside its signed payload, and MUST be denied by any other instance, even when the signing key is shared.
- **R-3 (Evidence is not authority).** Live grant state exists only in the authority instance's memory. Reading the ledger MUST NOT create, restore or extend a grant.
- **R-4 (Asymmetric ordering).** Issue and consume MUST be durable before success is returned. Withdrawal MUST take effect in memory before it is recorded.
- **R-5 (Single use).** A grant yields at most one recorded `allow`.
- **R-6 (One authority).** At most one authority instance exists per data directory.
- **R-7 (Honest acknowledgement).** A response MUST NOT claim more than was established. Withdrawing authority, recording it durably and stopping work are three separate facts.
- **R-8 (Fail closed).** If the authority instance cannot establish any precondition, consequential grants are denied. Read-only evaluation continues.

---

## 6. Grant lifecycle

```text
            issue (durable first)
                    │
                 ACTIVE ──── consume (durable first) ──► SPENT
                    │
                    ├── revoke / revoke-all / locked ──► REVOKED
                    └── TTL reached ───────────────────► EXPIRED

Instance ends: every grant it issued is unusable, whatever its state.
```

`SPENT`, `REVOKED` and `EXPIRED` are terminal.

### 6.1 Issue
- Denied while posture is `locked` (closes F-4).
- TTL MUST be a whole number of seconds from 1 to the maximum. Values outside the range are rejected, not clamped. The default and the maximum are both 300 s (OD-R1).
- `GRANT_ISSUED` is written durably before the token is returned. If the write fails, no token is returned and no grant exists.

### 6.2 Consume
- Existing broker checks run first, in their current order. The new checks in §8 follow the signature check.
- Check and consume happen under one lock, together with revocation.
- `GRANT_CONSUMED` is written durably before `allow` is returned. If the write fails, the result is `deny`, the grant's terminal state is `REVOKED`, and no `GRANT_REVOKED` record is attempted (see §7.2).
- A crash after consumption leaves the grant spent. The operator must approve again.
- A dry run (`record=False`) MUST NOT consume a grant. Its result is not authority.

### 6.3 Revoke and revoke-all
- Revoke-all withdraws every grant outstanding when it takes effect. Later grants are unaffected.
- Entering `locked` performs a revoke-all, so leaving `locked` revives nothing (closes F-5).
- If recording fails, the grant stays withdrawn in memory and the caller is told that the record is not durable. This is safe: losing that memory means the instance has ended, which also kills the grant.

### 6.4 Expiry
A grant expires when **either** its wall-clock expiry **or** its elapsed-time deadline is reached. The elapsed-time source MUST keep counting through system suspend (`CLOCK_BOOTTIME` on Linux). Moving the wall clock back therefore cannot extend a grant.

---

## 7. Authority instance and ledger

### 7.1 Instance lock
- The instance takes an exclusive, non-blocking lock on `authority.lock` and holds it for its whole life.
- If the lock is unavailable, or the platform has no supported lock, the process has no authority: it runs in `HOLD` and denies consequential grants.
- The lock MUST NOT be inherited by child processes.
- Multi-worker deployments therefore have one worker with authority. This is a deliberate, owner-accepted limit (OD-R2).

### 7.2 Ledger
- New file: `authority_ledger.jsonl`. It uses the existing hash-chain format, plus `fsync` of each record and of the directory when the file is created.
- `decisions.jsonl` keeps its current no-`fsync` contract.
- Token signatures and signing keys MUST NOT be written to it.
- Before each append, the instance checks that the file is the same one it last wrote, at the size it last wrote. A mismatch enters `HOLD`.
- Any failed append also enters `HOLD`, because the record may or may not have reached the disk. Withdrawals already made in memory stand.

### 7.3 Startup
| Ledger condition | Result |
|---|---|
| Absent | Create it and append `INSTANCE_STARTED`; status becomes `READY` |
| Verifies | Append `INSTANCE_STARTED`; status becomes `READY` |
| Torn, malformed or chain broken | `HOLD`. The file is not modified. |

`READY` and `HOLD` are in-memory status, not ledger events.

Recovery from `HOLD` requires an operator to archive the ledger and restart. Automatic repair is forbidden, because it would destroy evidence.

### 7.4 What this does not detect
Deleting whole records from the end while no instance is running still leaves a valid chain. Under R-2 that loses evidence but restores no authority. Detecting it needs an external anchor (OD-R3), and `SECURITY.md` MUST keep saying so.

---

## 8. Contract changes

### 8.1 Denial rules

Added to the shipped `msf.broker.*` family. SPEC §6 names map one to one.

| Rule | When | Severe |
|---|---|---|
| `msf.broker.authority_hold` | No ready authority instance | No |
| `msf.broker.instance_mismatch` | Issued by another instance | No |
| `msf.broker.grant_unknown` | Valid signature, but no such grant in this instance | Yes |
| `msf.broker.token_revoked` | Withdrawn | No |
| `msf.broker.token_replayed` | Already spent | Yes, per SPEC §6.4 |

All of them count toward the reflexive denial threshold, like other recorded denials.

### 8.2 Control-plane routes

Both require `ControlPlaneAuth`.

| Route | Outcomes |
|---|---|
| `POST /v1/mcp/metasploit/token/revoke` | `REVOKED`, `ALREADY_REVOKED`, `ALREADY_SPENT`, `EXPIRED`, `UNKNOWN_GRANT`, `NO_AUTHORITY` |
| `POST /v1/mcp/metasploit/token/revoke-all` | `REVOKED`, with the number withdrawn; or `NO_AUTHORITY` |

Every response carries `durable: true|false`. `UNKNOWN_GRANT` and `NO_AUTHORITY` MUST NOT be reported as success. A process that is not the authority instance returns `NO_AUTHORITY`. An authority instance in `HOLD` still withdraws grants in memory and returns `durable: false`. `ALREADY_SPENT` tells the operator that work may have started.

### 8.3 Ledger record schema

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "title": "Authority ledger record",
  "type": "object",
  "required": ["spec_version", "event_type", "instance_id", "seq", "recorded_at"],
  "properties": {
    "spec_version": {"const": "RIF-REV-001@0.1.0"},
    "event_type": {"enum": ["INSTANCE_STARTED", "GRANT_ISSUED", "GRANT_CONSUMED", "GRANT_REVOKED", "GRANTS_REVOKED_ALL"]},
    "instance_id": {"type": "string", "pattern": "^[0-9a-f]{32}$"},
    "seq": {"type": "integer", "minimum": 0},
    "recorded_at": {"type": "string", "format": "date-time"},
    "token_id": {"type": "string", "minLength": 1},
    "intent_hash": {"type": "string", "minLength": 1},
    "capability": {"type": "string", "minLength": 1},
    "target": {"type": "string", "minLength": 1},
    "scope_id": {"type": "string", "minLength": 1},
    "approver": {"type": "string", "minLength": 1},
    "expires_at": {"type": "string", "format": "date-time"},
    "decision_id": {"type": "string", "minLength": 1},
    "actor": {"type": "string", "minLength": 1},
    "reason": {"type": "string", "minLength": 1},
    "withdrawn_count": {"type": "integer", "minimum": 0},
    "_chain": {"type": "object"}
  },
  "additionalProperties": false,
  "allOf": [
    {"if": {"properties": {"event_type": {"const": "GRANT_ISSUED"}}},
     "then": {"required": ["token_id", "intent_hash", "capability", "target", "scope_id", "approver", "expires_at"]}},
    {"if": {"properties": {"event_type": {"const": "GRANT_CONSUMED"}}},
     "then": {"required": ["token_id", "intent_hash", "decision_id"]}},
    {"if": {"properties": {"event_type": {"const": "GRANT_REVOKED"}}},
     "then": {"required": ["token_id", "actor", "reason"]}},
    {"if": {"properties": {"event_type": {"const": "GRANTS_REVOKED_ALL"}}},
     "then": {"required": ["actor", "reason", "withdrawn_count"]}}
  ]
}
```

- `seq` starts at 0 with `INSTANCE_STARTED` and rises by one within an instance.
- `UNSPECIFIED` is the only permitted value for text that is required but not known.
- Expiry is derived, not recorded.
- `approver` is supplied by the caller. It records a claim, not a verified identity.

---

## 9. Alternatives considered

| Option | Assessment |
|---|---|
| **A. Single authority instance, memory-only grants** | **Selected.** Removes ledger rollback, stale caches, reboot TTL and clock rollback as authority risks. Cost: outstanding approvals are lost on restart, for at most one TTL. |
| B. Shared ledger replayed on every check (the harness design) | Grants survive restart and several processes can dispatch. But deleting the last record revives a revoked grant, and one process cannot stop another's work. Rejected. |
| C. Option B plus an external anchor | Closes the rollback gap, but adds infrastructure to protect grants that live for minutes. Revisit only if grants must outlive a restart. |
| D. SQLite, aligned with the budget ledger in issue #20 | Good transactions and durability. It does not change the authority question, and would add a second storage model before #20 is settled. Deferred to OD-R4. |

**Strongest argument against A:** it does not scale beyond one authority process, and a restart during an engagement forces operators to approve again. That is acceptable while grants last minutes and authority is single-host. If either changes, this decision should be reopened.

---

## 10. Part B — Conditions for adapters that perform work

An adapter MUST NOT accept a consequential grant until it shows all of the following:

- **B-1 (Containment).** All work for one grant runs inside a boundary the adapter can stop as a unit, such as a cgroup or container. A process group alone is not enough, because a child can leave it.
- **B-2 (Whole-unit stop).** Stopping is complete only when the boundary is empty, not when the first process exits.
- **B-3 (Separate acknowledgement).** Termination is reported as `CONFIRMED`, `UNCONFIRMED` or `NOT_APPLICABLE`, apart from revocation.
- **B-4 (Complete records).** Every start has one terminal record, including normal completion. Finished work is no longer tracked.
- **B-5 (Owner-only interruption).** Only the owning instance, or a new instance that has established the owner is gone, may mark work as interrupted.
- **B-6 (Remote effects).** Stopping a local process does not undo a remote effect. Such work reports `UNCONFIRMED` unless the remote system confirms.

Execution identifiers and records MUST follow the identity spine: they belong to a `Run`, with `execution_id` naming one attempt.

---

## 11. Acceptance criteria

Tests MUST run against Mandare's own classes. A reference implementation does not count as evidence.

### Part A

| ID | Criterion |
|---|---|
| A-01 | Revoke a grant, stop, delete the last ledger record, restart with the same signing key: the grant is denied. |
| A-02 | Restore any earlier copy of the ledger, or remove it, then restart: no earlier grant is allowed. |
| A-03 | Restart with a shared signing key: an unspent, unexpired grant is denied with `instance_mismatch`. |
| A-04 | A second process on the same data directory cannot gain authority, and leaves the first instance's grants and records unchanged. |
| A-05 | After the authority process is killed, a new one can start; no earlier grant works. |
| A-06 | Of many concurrent uses of one grant, exactly one is allowed. |
| A-07 | When consume and revoke race, either the grant was consumed first or the use is denied. No `allow` follows an acknowledged revoke. |
| A-08 | A process killed before the issue record is durable has returned no token. |
| A-09 | A process killed after consumption is durable but before the response: the grant never yields another `allow`. |
| A-10 | If the consume write fails, the result is `deny` and the grant is unusable. |
| A-11 | If the revoke write fails, the grant is denied and the response says `durable: false`. |
| A-12 | Lock, then return to `normal`: grants issued before the lock are denied. |
| A-13 | Issue is refused while `locked`. |
| A-14 | TTL of zero, negative, fractional or above the maximum is rejected. |
| A-15 | Moving the wall clock back does not extend a grant. |
| A-16 | A torn, malformed or altered ledger gives `HOLD` and leaves the file byte-identical. Read-only evaluation still works. |
| A-17 | Shortening or replacing the ledger while running gives `HOLD` at the next append. |
| A-18 | A dry run neither consumes a grant nor writes to the ledger. |
| A-19 | Revoking an unknown grant returns `UNKNOWN_GRANT`; repeating a revoke returns `ALREADY_REVOKED` and adds no record. |
| A-20 | Every record matches §8.3, and no signature or key appears in the ledger. |
| A-21 | A process that is not the authority instance returns `NO_AUTHORITY` for revoke and revoke-all, never `REVOKED` or `UNKNOWN_GRANT`. |
| A-22 | After any failed append the instance is in `HOLD`; revoking still withdraws grants in memory. |
| A-23 | Existing `decisions.jsonl` fixtures and replay output are unchanged. |

Crash criteria (A-05, A-08, A-09) MUST kill a real process. Raising an exception in-process is not a crash test. No test in this list proves survival of power loss; that claim needs separate evidence.

### Part B (per adapter)

| ID | Criterion |
|---|---|
| B-01 | The parent exits on the stop signal while a descendant ignores it: the descendant is stopped, or the result is `UNCONFIRMED`. |
| B-02 | A descendant that starts its own session is still stopped. |
| B-03 | Work that finishes normally has one terminal record and is no longer tracked. |
| B-04 | A second process starting does not mark live work as interrupted. |
| B-05 | A revoke that cannot confirm the stop never reports `CONFIRMED`. |

### 11.1 Gaps found in the harness

| Gap reproduced | Closed by |
|---|---|
| Deleting the last record revives a revoked grant | R-2, R-3; A-01, A-02 |
| A descendant survives an acknowledged revoke | B-1, B-2, B-3; B-01, B-02, B-05 |
| A second broker revokes, but the first broker's work continues | R-6; A-04 |
| A second broker marks live work as interrupted | R-6, B-5; A-04, B-04 |
| Normal completion is never recorded | B-4; B-03 |

### 11.2 Existing REV-FM tests

| Test | Disposition |
|---|---|
| 01, 11 | Keep, as A-16 |
| 02 | Change: after a crash the grant is dead, not `ACTIVE`; use a real process kill (A-05) |
| 03 | Change: a restart no longer needs the revoke record to deny the grant |
| 04 | Keep, as A-07 |
| 05 | Change: revoke-all replaces the epoch bump |
| 06, 07 | Keep the intent, as A-15 and A-03 |
| 08, 09 | Move to Part B; add the case where the parent exits first |
| 10 | Move to Part B, under the identity spine |
| 12 | Replace: a second process must be refused authority (A-04) |

---

## 12. Routing record and compatibility

```text
Routing Decision
----------------
Q1 (persisted schema / identity / event contract / replay-relevant?): Yes
Q2 (changes golden output?): Yes
Track: B
Reviewer: UNSPECIFIED
Date: UNSPECIFIED
Rationale: New persisted ledger, new signed token field, new denial rules and API
responses. Final routing is the reviewer's decision.
```

- **Existing tokens** have no `instance_id` and are denied after upgrade. They need to be issued again.
- **Existing logs** are not migrated or rewritten.
- **Replay** stays read-only. The authority ledger is not an input to posture or graph reconstruction.
- **Documentation** to update on implementation: `SECURITY.md`, `docs/API.md`, `docs/METASPLOIT_GOVERNANCE.md`, `spec/mcp/SPEC.md` §6 and OD-3.

---

## 13. Open decisions

| ID | Question | Answer | Status |
|---|---|---|---|
| OD-R1 | Default and maximum TTL | 300 s for both, matching SPEC §6.3 | Agreed by owner, 28 December 2026 |
| OD-R2 | Is one authority process per data directory acceptable? | Yes, until there is a real multi-worker need | Agreed by owner, 28 December 2026 |
| OD-R3 | Is an external anchor needed to detect evidence deletion? | Not for authority. Decide separately for audit. | Proposed |
| OD-R4 | JSONL or SQLite for the authority ledger | JSONL now; revisit when issue #20 is specified | Proposed |
| OD-R5 | Does `HOLD` also change runtime posture? | No. It blocks the broker path only. | Proposed |
| OD-R6 | How does a grant relate to a `Run`? | A grant is an input to a `Decision`, not a child of `Run`. Consumption records the `decision_id`. Confirm against the identity spine. | Proposed |
| OD-R7 | Does this contract belong in `spec/mcp/SPEC.md` once ratified? | Yes, as the resolution of OD-3, so the rules live in one place | Proposed |

---

## 14. Review checklist

- [ ] Confirm this review may become the active Track B thread.
- [ ] Accept or reject Option A.
- [x] Resolve OD-R1 and OD-R2.
- [ ] Resolve OD-R3 to OD-R7.
- [ ] Confirm the source of `decision_id`. It exists today in broker evidence (`metasploit_evidence.jsonl`) but not in `decisions.jsonl`.
- [ ] Confirm the consumer inventory: API, CLI, evidence, replay and fixtures.
- [ ] Record final routing in §12.
- [x] Add this document to the open-review table in `spec/README.md`.
- [ ] Sign off before any Builder work begins.
