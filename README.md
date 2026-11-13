# ReeKnee

A phone-first ACL recovery companion. This build is a **private synthetic-data preview**, not a clinical product or a replacement for a prescribed recovery plan.

The Expo app targets Android, iOS and a browser preview. A TypeScript backend owns authenticated records, shared memory, agent tools and durable reminders. Hive hosts model inference. No provider key belongs in the phone application. The v0.4 authentication foundation adds Clerk production integration while the existing private preview remains active. Production sign-in awaits an owned domain and DNS verification. Details are in `STATUS.md` and `docs/AUTHENTICATION.md`.

## Run locally

Requirements: Node 22.13+ or 24.3+, pnpm 11.25, and Docker for the isolated development PostgreSQL database.

```sh
pnpm install
pnpm db:up
pnpm dev:api
# In a second terminal:
pnpm dev:mobile
# Optional durable reminder worker, in a third terminal:
pnpm --filter @reeknee/api worker
```

On this Mac, `./scripts/run.sh` locates Codex's bundled Node runtime if Node is not on PATH. For example, `./scripts/run.sh dev:api`.

The API defaults to `http://127.0.0.1:3100`. The web development app runs on port 8081. A physical phone needs the Mac's reachable LAN API address in `EXPO_PUBLIC_API_URL`; do not put secrets in any `EXPO_PUBLIC_*` variable. Use a native development build for SQLCipher and speech recognition. Expo Go does not contain the required native modules.

## Authentication

`AUTH_MODE=preview` and `EXPO_PUBLIC_AUTH_MODE=preview` preserve the current private preview. Clerk mode requires verified production configuration and live keys; it never falls back to a development Clerk instance. Existing preview records can be explicitly imported after sign-in, with account isolation and safe retry. Production email sign-in, webhook delivery and physical-device auth remain unverified. Follow `docs/AUTHENTICATION.md` before activation.

## AI modes

`AI_PROVIDER=demo` is the default. It runs a deterministic preview of recovery flows and is labeled as such; it is not presented as a live model.

To use the existing Hive account, copy `.env.example` to the ignored `.env`, set `AI_PROVIDER=hive`, and set `HIVE_API_KEY_FILE` to the private credential file. The server reads that file; the value is never bundled into the app. Supported primary model: `deepseek-ai/deepseek-v4.1-flash-1017`. GLM requires a supported non-`none` reasoning setting and its own evaluation before use.

Before sending real patient data, verify the account agreement, end-user product use, personal-data permission, retention, training use and human-review terms. Clinical review and native device validation are separate release gates.

## Structure

- `apps/mobile`: streaming chat, history/bookmarks, personal plans, reminders, progress calendar, community, memory/preferences, encrypted native cache, retry queue and editable dictation.
- `apps/api`: authenticated API, SSE transport, isolated preview sessions, community endpoints, bounded agent execution and PostgreSQL-backed worker.
- `packages/contracts`: shared schemas and typed commands.
- `packages/domain`: canonical records, source provenance, plan revisions, conversations, recurring reminders, check-ins, calendar progress, community privacy/moderation, idempotency, leases and audit.
- `packages/agent`: LangGraph runtime, Hive adapter, context assembly, bounded tools and deterministic demo mode.
- `packages/knowledge`: Europe PMC scholarly discovery, bounded public-reference fetching and optional Brave search. Missing sources are disclosed; discovered content remains untrusted and reference-only.

## Verification

```sh
pnpm typecheck
pnpm test
pnpm build:web
```

The full workspace typecheck and 156 automated tests pass across the current package suites. Domain tests use a disposable schema; API tests create and remove their own synthetic sessions. Current web and Android/iOS JavaScript exports passed. Native binaries and physical-device behavior remain unverified. See `docs/BUILD_STATUS.md` for the exact scope.

## Important behavior

- UI and AI use the same validated command service. New conversations retain shared recovery memory while keeping separate message histories. Conversations and replies can be bookmarked.
- Saved-action cards link to committed records. Personal tasks appear on Today and open directly in My Recovery.
- Tool planning remains private; the final answer streams after action outcomes are known. A response is durable after completion is saved. Chat attempts persist an attempted marker before opening transport; interrupted attempts restored after a crash require an explicit retry, using the same message and conversation IDs. If actions committed before interruption, retry recovers those outcomes without rerunning the model or silently executing unfinished actions.
- A resolved concern means the user reports resolution, not verified healing.
- Learning and user-defined personal plans can activate directly. Exercise, nutrition, supplement and general tracking records describe user choices, not certified medical benefit. Explicit clinician-routine records remain pending review.
- Activity logs reference a plan revision. Material task edits get new task IDs so old completion cannot silently carry over.
- Independent or plan-linked reminders support local times, weekdays and timezones. Explicitly enabling a personal reminder is consent for that routine; the separate concern preference governs concern check-ins. Both respect quiet hours. Delivery is in-app only; APNs/FCM push is not implemented.
- The calendar displays contributions in the account timezone and counts logged entries and consecutive calendar days with completed check-ins. It does not measure adherence or automatically credit rest days.
- Research distinguishes scholarly, clinical, general and community sources. Related papers are not proof of a specific food or graft-healing claim. A request conditioned on evidence does not authorize a habit when the claim remains unsupported; a later explicit personal choice can be tracked without endorsing it.
- Community requires a separate public alias and consent. Only explicitly submitted posts/comments are shared. Reports hide content pending operator review. The agent can read community content on explicit request and cannot automatically post or share health records.
- Dictation fills an editable draft and never sends automatically. Recognition may use the device/browser vendor's servers unless on-device recognition is available and selected. Read-aloud uses available OS voices and a selectable speaking rate; no particular neural voice is guaranteed.
- Browser preview data is synthetic and session-scoped. Native sensitive caching requires SQLCipher and fails closed if encryption is unavailable.

## Deployment

The existing private preview is live at [ReeKnee preview](https://reeknee.129-154-239-50.sslip.io). Read the access code from `/Users/jangs/.config/reeknee/preview-access-code`; its value is not stored in this repository. The v0.3 release is deployed and verified.

The preview uses the existing Oracle ARM VM, a dedicated unprivileged service account, private PostgreSQL, separate API/worker services and its own Caddy route. Source staging is `/srv/codeg/projects/reeknee`; runtime releases are under `/opt/reeknee/releases`, selected through `/opt/reeknee/current`. Credentials are outside both source trees in `/etc/reeknee`.

The v0.3 release passed live HTTPS streaming/research, reply replay, conversation/bookmark, reminder delivery, progress, export and browser checks. The exact timer → contextual task → repeated task flow saved one reminder and one task; both opened correctly and survived reload. All 25 pre-upgrade message/plan/reminder records were verified unchanged, while `codeg`, `hive-gateway` and Caddy remained active. Encrypted backups before and after migration were restored successfully. See `docs/OPERATIONS.md` and `docs/BUILD_STATUS.md` for evidence and release gates.
