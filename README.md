# ReeKnee

The December 2026 workspace backup and restoration instructions are in [Workspace archive](docs/WORKSPACE_ARCHIVE.md).

A phone-first ACL recovery companion. Version 0.5 adds Firebase accounts and native build preparation. It remains a **private preview using synthetic recovery data for verification**, not a clinical release or a replacement for a prescribed recovery plan.

The Expo app targets Android, iOS and a browser preview. A TypeScript backend owns authenticated records, shared memory, agent tools and durable reminders. Hive hosts model inference. No provider key belongs in the phone application. Firebase Authentication uses the project’s free provided domains; a purchased domain is not required for this setup. Clerk is historical, inactive integration code. Deployment and live-login results are recorded separately in `STATUS.md` and `docs/AUTHENTICATION.md`.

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

`AUTH_MODE=firebase` and `EXPO_PUBLIC_AUTH_MODE=firebase` select Firebase accounts. Server credentials stay outside the repository; only Firebase public client configuration and OAuth client IDs enter the app. Google and verified email/password flows are implemented on web/Android. iOS currently offers email/password; Google/Apple remain gated until Apple provider and signing prerequisites are met. Blank onboarding, explicit preview import, account-scoped caches, deletion and session-bound token refresh are implemented.

`preview` remains an explicit development mode. It does not silently activate when Firebase configuration is missing. Existing preview records can be reviewed or explicitly imported after verified sign-in. Follow [authentication setup](docs/AUTHENTICATION.md) and [mobile build notes](apps/mobile/README.md); a passing JavaScript export does not prove native login or installed-device behavior.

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

The current test inventory is **230** across independently verified suites: 106 domain/API, 55 mobile, 56 agent/knowledge and 13 public-site tests. The 54-test mobile suite passed before the final hydration regression; its affected 12-test suite and mobile typecheck passed afterward. Workspace typechecking passed before that narrow fix. This is not a fresh integrated 230-test run. Firebase-configured web and Android/iOS Hermes exports passed. Live checks and exact revision scope are recorded in [build status](docs/BUILD_STATUS.md). Native binary inspection and installed-device checks are recorded separately.

## Important behavior

- UI and AI use the same validated command service. New conversations retain shared recovery memory while keeping separate message histories. Conversations and replies can be bookmarked.
- Saved-action cards link to committed records. Personal tasks appear on Today and open directly in My Recovery.
- Tool planning remains private; the final answer streams after action outcomes are known. A response is durable after completion is saved. Chat attempts persist an attempted marker before opening transport; interrupted attempts restored after a crash require an explicit retry, using the same message and conversation IDs. If actions committed before interruption, retry recovers those outcomes without rerunning the model or silently executing unfinished actions.
- A resolved concern means the user reports resolution, not verified healing.
- Learning and user-defined personal plans can activate directly. Exercise, nutrition, supplement and general tracking records describe user choices, not certified medical benefit. Explicit clinician-routine records remain pending review.
- Activity logs reference a plan revision. Material task edits get new task IDs so old completion cannot silently carry over.
- Independent or plan-linked reminders support local times, weekdays and timezones. Explicitly enabling a personal reminder is consent for that routine; the separate concern preference governs concern check-ins. Both respect quiet hours. The server still delivers an in-app inbox. The mobile app additionally implements opt-in local OS notifications for saved personal reminders: at most 60 occurrences over a rolling 14-day horizon, refreshed when the app opens/syncs. Their text is generic; account changes and pending schedule edits cancel local alarms. One background delivery and tap-through passed on the final Android APK in an emulator; it arrived after the requested minute. Physical-device, battery-restriction and wider recurrence testing remain pending. This is not remote APNs/FCM push or an always-running phone agent.
- The calendar displays contributions in the account timezone and counts logged entries and consecutive calendar days with completed check-ins. It does not measure adherence or automatically credit rest days.
- Research distinguishes scholarly, clinical, general and community sources. Related papers are not proof of a specific food or graft-healing claim. A request conditioned on evidence does not authorize a habit when the claim remains unsupported; a later explicit personal choice can be tracked without endorsing it.
- Community requires a separate public alias and consent. Only explicitly submitted posts/comments are shared. Reports hide content pending operator review. The agent can read community content on explicit request and cannot automatically post or share health records.
- Dictation fills an editable draft and never sends automatically. Recognition may use the device/browser vendor's servers unless on-device recognition is available and selected. Read-aloud uses available OS voices and a selectable speaking rate; no particular neural voice is guaranteed.
- Recovery caches in the browser are tab-scoped; Firebase owns its browser authentication persistence. Native sensitive caching and Firebase SDK persistence use SQLCipher with its key in secure storage. An initial-APK check found that the first 16 cache-file bytes were not a plain SQLite header, without reading keys or health content; that limited observation is not a cryptographic audit. Broader native storage/deletion validation remains pending.
- Real-account AI chat requires explicit, versioned permission to send messages and relevant recovery context to Hive. Permission can be withdrawn in Preferences. Assistant responses have a report button backed by an operator review queue; reporting is not urgent medical support.
- Persistent user/global daily AI-turn limits bound new provider attempts. Completed replay does not spend another model turn. This is a usage safeguard, not a subscription or payment system.

## Deployment and release scope

The application keeps its existing [private preview URL](https://reeknee.129-154-239-50.sslip.io). Public information, draft privacy, support and deletion pages use [Firebase Hosting](https://reeknee.web.app). Public pages and account sign-in do not constitute store approval or permission for patient launch.

The existing Oracle ARM VM hosts private PostgreSQL, separate API/worker services and Caddy. Source staging is `/srv/codeg/projects/reeknee`; runtime releases are under `/opt/reeknee/releases`, selected by `/opt/reeknee/current`. Privileged credentials remain in `/etc/reeknee`. Read deployment evidence, rollback and backup procedures in [operations](docs/OPERATIONS.md).

EAS profiles, native identity, icons, splash and module configuration are prepared. Reviewed-source Android APK/App Bundle and iOS simulator artifacts are compiled, downloaded and statically inspected. Exact checksums and the remaining installed-device checks are tracked in [mobile readiness](apps/mobile/README.md). No store submission, legal-entity setup, paid membership or payment has been performed. See [launch readiness](docs/LAUNCH_READINESS.md) for the remaining release requirements.
