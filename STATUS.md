# Current build

ReeKnee v0.2 is deployed and verified on branch `codex/recovery-foundation` at [ReeKnee preview](https://reeknee.129-154-239-50.sslip.io). Read the local access code from `/Users/jangs/.config/reeknee/preview-access-code`.

- Implemented streaming chat/status, source cards and suggestions; separate conversations with shared memory, history and bookmarks; flexible personal plans; recurring reminders; check-ins/calendar streaks; and community aliases, reporting, blocking and operator moderation.
- The final full workspace typecheck and all 94 automated tests passed (26 agent, 29 domain, 14 knowledge, 12 API and 13 mobile). Interrupted attempts persist before transport and require manual retry after restoration; retries retain their conversation ID.
- Local desktop and 390-pixel UI flows passed. Current web and Android/iOS JavaScript exports passed. Native binaries and physical-device behavior remain unverified; Xcode and the Android SDK are absent.
- A live Hive research turn produced 147 deltas, first text at about 5.95 seconds and completion at 9.6 seconds, with three Europe PMC citations and no write for a conditional unsupported food claim. A second explicit personal-choice request produced 45 deltas and saved a user-defined 10 g habit with 08:00/20:00 reminders. This verifies the workflow, not medical efficacy.
- Scholarly background references were found; broad Reddit anecdotes were not retrieved in that check. Optional Brave search remains unconfigured. Missing sources must be disclosed, and anecdotes are not clinical evidence.
- Reminders deliver in-app only. The calendar displays the account timezone; streaks count completed check-in days, not adherence or rest-day credit. Read-aloud uses available OS voices and speaking-rate settings, with no guaranteed neural voice.
- Cloud v0.2 checks passed: genuine SSE over HTTPS (109 deltas; first text 16.47 s, finish 17.50 s), four retrieved citations, replay, conversation/bookmark persistence, suggestions, routines, scheduled in-app reminder delivery, check-ins and export. The isolated test account was deleted; no community content was published by the smoke test.
- All ten pre-upgrade messages were fingerprint-verified unchanged. HTML, JavaScript and font assets matched the export. Final cloud desktop/390-pixel checks had no new errors or warnings. Existing cloud services stayed active. Both pre-upgrade and migrated-schema encrypted backups restored successfully; the latter contains 26 public tables.
- Use synthetic data only. Applicable provider data agreements and clinical readiness remain release gates. Community publication is explicit; the agent's community tool is read-only and requires a user request.

See `README.md`, `docs/BUILD_STATUS.md` and `docs/OPERATIONS.md` for run commands, verification, moderation and backup details. No secrets belong in this project.
