# ReeKnee agent runtime

The package exports `createAgent(options)`, `AgentError`, and the shared agent contract types. The returned object exposes `run(input, tools, { signal? })` and `getMetadata()`.

`provider: 'demo'` runs deterministic synthetic scenarios through the same LangGraph tool boundary as the hosted provider. It supports concern recording, explicit side correction, user-reported resolution, current-record recall, saved resources, educational checklists and requested check-ins. It is a scripted demo, not a medical model; the API and UI must display its provider label. Language preferences can be saved, but scripted replies do not fully translate themselves.

`provider: 'hive'` uses OpenAI-compatible Chat Completions at the configured Hive base URL. Keys belong on the server. Do not include keys in app bundles or logs. Both complete JSON responses and SSE are supported. Streamed function arguments are assembled before validation or dispatch; incomplete streams are rejected. Provider reasoning stays within the current tool loop and is not returned to the API or saved as patient memory.

## Bounds and persistence

- Four model calls and four tool attempts per turn; rejected attempts also consume the tool budget.
- Default 85-second overall deadline, capped at 90 seconds, plus a default 25-second provider-call timeout.
- Default process-wide provider pacing of two request starts per second, with a five-second maximum wait for a slot. No automatic provider retries or model switching. Multiple server processes need a shared limiter before production scaling.
- Model output defaults to 2,048 tokens and is capped at 4,096. Tool argument and provider response sizes are bounded.
- The caller's authenticated `AgentTools` is the only domain access. It supplies authoritative snapshots, transaction/version validation, operation IDs, message attribution, idempotency and durable storage. The agent validates command shapes and reads a fresh snapshot after every successful write. It does not hold an authoritative health record in graph checkpoints.
- `AgentError` exposes safe `code`, `message`, and optional `retryAfterSeconds`; it deliberately excludes upstream error bodies and causes.

## Knowledge and product scope

Memory is materialized from current structured records with provenance. Recent observation/activity histories provide context; cached memory summaries cannot override current records. `search_resources` searches the saved reference catalogue, not the web. Only existing resource IDs are returned for source cards. Learning plans use fixed educational task templates; the agent has no tool for prescribing exercises, medications or activity clearance.

The prompt, typed tool restrictions, limited escalation examples and response checks are prototype safeguards, not a clinically validated triage system. Clinical review, account-specific data-processing terms and real-user evaluation remain release requirements. Do not send identifiable patient data to a hosted provider before those requirements are met.

## Verification

Run `pnpm --filter @reeknee/agent typecheck` and `pnpm --filter @reeknee/agent test` from the workspace. Tests use synthetic fixtures and mock fetch; they make no paid model requests.
