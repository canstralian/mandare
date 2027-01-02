Mandare
� � � � � � � � �
Mandare is a policy and governance runtime for agent-driven systems. An agent describes a proposed action using actor, action and target. Mandare evaluates the request against your rules, the active environment and the runtime’s posture. It returns allow, deny or review and records the matching rule and reason.
A model may propose. Mandare decides.
Mandare governs the actions you route through it. If your application calls the policy API directly, it must enforce the decision. Model output, confidence scores and provider credentials grant no authority to act.
Quick start
Use Bash and Python 3.12 or 3.13. The HTTP example also uses curl. Mandare retains the distribution name rif-runtime, the Typer CLI rif, the Python package rif_runtime and the RIF_* settings prefix.
git clone https://github.com/canstralian/mandare.git
cd mandare
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -e .
Compare two policy decisions
Use a fresh data directory to keep the example separate from your existing policies and history. These checks record decisions locally without contacting either host.
export RIF_DATA_DIR="$(mktemp -d)"
rif check agent:orchestrator http.request https://api.github.com
rif check agent:orchestrator http.request https://api.anthropic.com
rif replay
Both hosts appear on the environment allowlist. Only one has an explicit policy rule allowing http.request.
Target
decision
matched_rule
api.github.com
deny
policy.deny_unknown_by_default
api.anthropic.com
allow
policy.allow_known_model_hosts
Expect rif replay to report two decisions and one denial. Replay rebuilds the graph and derives posture from the log without repeating any actions.
[!IMPORTANT] The supplied policy denies unmatched requests through a catch-all rule. Without it, a request that passes all constraints and matches no rule falls through to default.allow. A locked runtime denies every policy request. Otherwise, selective rules run before environment constraints. See policy evaluation order.
Evaluate a request over HTTP
In the same terminal, enter one temporary key without commas before starting FastAPI. This example also protects governance reads such as GET /v1/audit, which are open by default.
(
  read -rsp 'Temporary local API key: ' RIF_CONTROL_PLANE_API_KEYS
  printf '\n'
  export RIF_CONTROL_PLANE_API_KEYS RIF_REQUIRE_READ_AUTH=true
  rif serve --host 127.0.0.1 --port 8000
)
In a second Bash terminal, check the service and enter the same key for the policy request.
curl -fsS -w '\n' http://127.0.0.1:8000/health
(
  read -rsp 'Temporary local API key: ' key
  printf '\n'
  printf 'X-API-Key: %s\n' "$key" | curl -fsS -w '\n' \
    -H @- -H 'Content-Type: application/json' \
    --data '{"actor":"agent:orchestrator","action":"http.request","target":"https://api.github.com"}' \
    http://127.0.0.1:8000/v1/policy/evaluate
)
Expect HTTP 200 with "decision": "deny". Mandare processed the request successfully and declined the proposed action. Only an allow decision permits the caller to proceed. Routes protected by X-API-Key return 401 for a missing or invalid key and 503 when no keys are configured.
Explore interactive docs or OpenAPI. Stop the server with Ctrl+C in the first terminal.
How Mandare governs execution
rif check and POST /v1/policy/evaluate record a decision and return it to the caller. To invoke a registered adapter, the Python runtime provides a separate path through RIFRuntime.execute_capability().
flowchart TD
    M["Execution manifest"] --> P["Evaluate policy and record the decision"]
    P -->|deny or review| D["Record denial and stop"]
    P -->|allow| A{"Does the capability pass admission?"}
    A -->|No| S["Stop before invocation"]
    A -->|Yes| X["Invoke the registered adapter"]
    X --> E["Record the returned result"]
The in-memory registry requires a capability record with integrity.verified set to true, at least one passing evaluation and an eligible lifecycle state. On this path, the runtime writes policy denials and returned results to capability_evidence.jsonl. See the governed execution tests.
Runtime state and evidence
Area
Current behaviour
Decisions
Mandare appends decisions to decisions.jsonl. GET /v1/audit reports the hash-chain check for retained records. A valid chain cannot prove the log is complete.
Posture
Repeated denials can raise the runtime’s posture. On restart, Mandare uses the last recorded transition in posture_history.jsonl or derives posture from decisions, then applies the configured minimum.
Inspection
The API exposes graph and telemetry summaries, persisted counts, recovered state and a read-only drift recommendation.
MCP
POST /v1/mcp/invoke and POST /v1/mcp/metasploit/evaluate simulate requests without recording decisions or changing posture.
Optional Supabase integration
POST /v1/runs requires a Supabase bearer JWT. When configured, it can send the user ID, full prompt and decision evidence to Supabase, including on denial.
Local state defaults to data/. Set RIF_DATA_DIR to relocate both the policy store and runtime history. See configuration and security limitations.
Project status
The package version is 0.3.0rc2, a release candidate. Check workflow results for the revision you intend to use and review the deployment requirements before exposing the service.
The identity migration awaits governance sign-off. The capability snapshot proposal remains a draft. A unified evidence record, general authorisation for remote inference and automated repair remain design work.
The release guide lists signed artefacts, software bills of materials and reproducible builds as future work.
Documentation
Task
Start here
Understand the runtime
Documentation index · Architecture
Integrate or operate it
HTTP API · CLI commands · Deployment
Develop and test
Development · Dependency locks · Testing
Review proposed changes
Roadmap · Reflexive evolution proposal · Contract status
Contributing
Mandare benefits from contributors who enjoy the awkward but important boundary between what an intelligent system wants to do and what a governed system is willing to let it do.
A useful regression test shows which action was proposed, which rule decided it, what ran and what evidence survived a restart. See Contributing to get started. Report security issues privately using the security policy.
Licence
MIT. See LICENSE.
