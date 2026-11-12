# ReeKnee agent runtime

The package exports `createAgent(options)`, `AgentError`, and the shared agent contract types. The returned object exposes `run(input, tools, { signal?, onDelta?, onStatus? })`, `suggest(snapshot, conversationId?)` and `getMetadata()`. A run returns content, existing resource IDs, retrieved source citations and 1–4 suggested replies. Suggestions are generated in the same model response, with a hidden metadata trailer; welcome suggestions use local history and current records without an extra billed call.

`provider: 'demo'` runs deterministic synthetic scenarios through the same LangGraph tool boundary as the hosted provider. It supports concern recording, explicit side correction, user-reported resolution, current-record recall, saved resources, educational checklists and requested check-ins. It is a scripted demo, not a medical model; the API and UI must display its provider label. Language preferences can be saved, but scripted replies do not fully translate themselves.

`provider: 'hive'` uses OpenAI-compatible Chat Completions at the configured Hive base URL. Keys belong on the server. Do not include keys in app bundles or logs. Both complete JSON responses and SSE are supported. Real content deltas are delivered while the provider stream is open, with citation/metadata prefixes held across chunk boundaries. The client resets its draft at each `onStatus({phase:'writing',label:...})` because a model round can contain a brief tool preamble. The final result replaces the draft. Streamed function arguments are assembled before validation or dispatch; incomplete streams are rejected. Provider reasoning stays within the current tool loop and is not returned to the API or saved as patient memory.

## Bounds and persistence

- Four model calls and four tool attempts per turn; rejected attempts also consume the tool budget.
- Default 85-second overall deadline, capped at 90 seconds, plus a default 25-second provider-call timeout.
- Default process-wide provider pacing of two request starts per second, with a five-second maximum wait for a slot. No automatic provider retries or model switching. Multiple server processes need a shared limiter before production scaling.
- Model output defaults to 2,048 tokens and is capped at 4,096. Tool argument and provider response sizes are bounded.
- The caller's authenticated `AgentTools` is the only domain access. It supplies authoritative snapshots, transaction/version validation, operation IDs, message attribution, idempotency and durable storage. The agent validates command shapes and reads a fresh snapshot after every successful write. It does not hold an authoritative health record in graph checkpoints.
- `AgentError` exposes safe `code`, `message`, and optional `retryAfterSeconds`; it deliberately excludes upstream error bodies and causes.

## Knowledge and product scope

Memory is materialized from current structured records with provenance. Recent observation/activity histories provide context; cached memory summaries cannot override current records. The current conversation's messages are separate from cross-chat history, which is available through a scoped read tool. A fresh greeting does not revive previous worries. Personal plans, recurring reminders, check-ins and bookmarks share the same validated command boundary as UI writes. User-selected food/supplement/exercise routines are allowed without inventing quantities or endorsing treatment benefits. An unverified conditional request cannot create a routine; exact reminder clock times require user choice.

`search_resources` searches the saved catalogue. `research_evidence` and proactive factual-health lookup use `@reeknee/knowledge`: credential-free Europe PMC title/abstract search, actual trusted-publisher retrieval, and optional Brave discovery. Only actual retrieved IDs become citations. Research reports explain missing full text, unavailable community content and broadened searches. Clinical/general/community/scholarly labels describe source origin, not a guarantee of evidentiary quality. Search queries minimize personal data; the automatic route projects known topic terms rather than sending chat transcripts.

The prompt, typed tool restrictions, limited escalation examples and response checks are prototype safeguards, not a clinically validated triage system. Clinical review, account-specific data-processing terms and real-user evaluation remain release requirements. Do not send identifiable patient data to a hosted provider before those requirements are met.

## Verification

Run `pnpm --filter @reeknee/agent typecheck` and `pnpm --filter @reeknee/agent test` from the workspace. Tests use synthetic fixtures and mock fetch; they make no paid model requests.

The opt-in `scripts/smoke-companion.ts` makes two paid synthetic Hive turns and public scholarly requests. It reads an explicitly supplied `HIVE_API_KEY_FILE` into memory without printing the credential. It verifies real incremental output, citations, suggestions, conditional-action restraint and a subsequent explicitly chosen recurring food routine.
