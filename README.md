# ReeKnee

A phone-first ACL recovery companion. This build is a **private synthetic-data preview**, not a clinical product or a replacement for a prescribed recovery plan.

The Expo app targets Android, iOS and a browser preview. A small TypeScript backend owns authenticated records, context, agent tools and durable follow-ups. Hive hosts model inference. No provider key belongs in the phone application.

## Run locally

Requirements: Node 22.13+ or 24.3+, pnpm 11.25, and Docker for the isolated development PostgreSQL database.

```sh
pnpm install
pnpm db:up
pnpm dev:api
# In a second terminal:
pnpm dev:mobile
# Optional durable follow-up worker, in a third terminal:
pnpm --filter @reeknee/api worker
```

On this Mac, `./scripts/run.sh` locates Codex's bundled Node runtime if Node is not on PATH. For example, `./scripts/run.sh dev:api`.

The API defaults to `http://127.0.0.1:3100`. The web development app runs on port 8081. A physical phone needs the Mac's reachable LAN API address in `EXPO_PUBLIC_API_URL`; do not put secrets in any `EXPO_PUBLIC_*` variable. Use a native development build for SQLCipher and speech recognition. Expo Go does not contain the required native modules.

## AI modes

`AI_PROVIDER=demo` is the default. It runs a deterministic preview of the recovery flows and is labeled as such. It is useful for offline verification and is not presented as a live model.

To use the existing Hive account, copy `.env.example` to the ignored `.env`, set `AI_PROVIDER=hive`, and set `HIVE_API_KEY_FILE` to the private credential file. The server reads that file; the value is never bundled into the app. Supported primary model: `deepseek-ai/deepseek-v4.1-flash-1017`. GLM requires a supported non-`none` reasoning setting and its own evaluation before use.

Before sending real patient data, verify the account agreement, end-user product use, personal-data permission, retention, training use and human-review terms. Clinical content/review and native device validation are separate release gates.

## Structure

- `apps/mobile`: four destinations, chat, concerns, learning plans, memory and preferences, encrypted native cache, retry queue and editable dictation.
- `apps/api`: authenticated API, isolated preview sessions, bounded chat execution and PostgreSQL-backed worker.
- `packages/contracts`: shared schemas and typed commands.
- `packages/domain`: canonical records, provenance, immutable plan revisions, idempotency, leases, audit and follow-up state.
- `packages/agent`: LangGraph runtime, Hive adapter, context assembly, permission-limited tools and deterministic demo mode.
- `packages/knowledge`: optional Brave source discovery and bounded fetching from approved publisher hosts. A missing provider key is reported explicitly; discovered content remains untrusted and reference-only.

## Verification

```sh
pnpm typecheck
pnpm test
pnpm build:web
```

Domain database tests use a uniquely named disposable schema; API tests create and delete their own synthetic sessions. The test suite checks account isolation, concurrent edits, duplicate requests, plan revision history, chat lease fencing and follow-up cancellation. All 53 automated tests and package typechecks passed. See `docs/BUILD_STATUS.md` for what was actually verified and what remains.

## Important behavior

- UI and AI use the same validated command service.
- A resolved concern means the user reports resolution, not verified healing.
- Learning plans can activate directly. Patient-entered clinical routines remain pending review and cannot be activated by a patient or agent command.
- Activity logs reference a plan revision. Material task edits get new task IDs so old completion cannot silently carry over.
- Follow-ups are opt-in, respect local quiet hours, and recheck the current concern before delivery. This preview delivers them in the app; APNs/FCM push is a separate integration.
- Dictation fills an editable draft. It never sends automatically, and device/browser recognition may use the platform vendor's servers unless on-device recognition is available and selected.
- Browser preview data is synthetic and stored for the browser session. Native sensitive caching requires SQLCipher and fails closed if encryption is unavailable.

## Deployment

The private synthetic-data preview is live at [ReeKnee preview](https://reeknee.129-154-239-50.sslip.io). Read the access code from `/Users/jangs/.config/reeknee/preview-access-code`; its value is not stored in this repository.

It runs on the existing Oracle ARM VM, with a dedicated unprivileged service account, private PostgreSQL, separate API and worker services, and its own Caddy route. Staged source is under `/srv/codeg/projects/reeknee`; runtime releases are under `/opt/reeknee/releases`, with `/opt/reeknee/current` selecting the active release. Runtime credentials are outside both source trees in `/etc/reeknee`.

Remote authentication, isolation, restart persistence, live model recall and in-app follow-up delivery checks passed. Existing `codeg`, `hive-gateway` and Caddy services remained active. One encrypted off-VM backup was restored successfully; automated retention is still outstanding. The session-boundary correction and final web deployment passed cloud browser checks, including logout/new-session isolation and icons. See `docs/OPERATIONS.md` for service and backup details and `docs/BUILD_STATUS.md` for the exact verification scope.
