# Current build

ReeKnee v0.3 is deployed and verified on branch `codex/recovery-foundation` at the private [ReeKnee preview](https://reeknee.129-154-239-50.sslip.io). The access code and existing sessions are preserved.

- Confirmed the reported Morning apple task already existed. Fixed Today prioritization and Recovery navigation; new server-authored receipt cards open and highlight actual saved records.
- Contextual task/reminder creation, time clarification, reminder changes and equivalent-habit reuse passed live regressions. Planning is private; the final grounded reply streams only after command outcomes are known. Streamed and persisted text match exactly.
- Interrupted writes recover from the durable audit journal without re-running committed mutations or silently finishing unconfirmed work. Saved writes survive subsequent read failures. No-op startup migrations avoid a reproduced request/DDL deadlock.
- Full workspace typecheck and 120 automated tests passed. Six integration fault cases passed. Live regression harnesses exercised 22 synthetic turns; six additional manual browser turns informed the fixes; reload/history/390px checks passed. Cloud verification passed: the exact three-message apple flow, record links, Today, reload, 390px layout and clean browser console. The research/stream/replay and scheduled reminder/progress/export smoke check also passed. Only disposable test accounts were deleted.
- Web export and Android/iOS JavaScript/Hermes exports passed. Native binaries and physical devices remain unverified.
- Encrypted backups restored successfully before and after deployment. All 25 pre-upgrade messages/plans/reminders were fingerprint-verified unchanged. Web HTML, JavaScript and font assets matched the local export; existing cloud services remained active.
- Reminders are in-app only. Device voices and free scholarly/public-reference search remain in use. Broad Reddit retrieval, push notifications, real-patient agreements and clinical readiness are not claimed.

See `README.md`, `docs/BUILD_STATUS.md` and `docs/OPERATIONS.md` for commands, regression evidence and release boundaries. No secrets belong in this project.
