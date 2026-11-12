# Current build

Private synthetic-data preview on branch `codex/recovery-foundation`, deployed at [ReeKnee preview](https://reeknee.129-154-239-50.sslip.io). Read the local access code from `/Users/jangs/.config/reeknee/preview-access-code`.

- Shared contracts, PostgreSQL records, authenticated API, LangGraph/Hive agent and four-screen Expo app are implemented.
- All 53 automated tests passed: 18 agent, 14 domain, 10 knowledge, 6 API and 5 mobile session tests. Package typechecks passed.
- A live Hive test recorded a synthetic concern through tools and recalled a later UI correction.
- Desktop browser checks, the 390-pixel mobile layout and Android/iOS JavaScript exports passed. Native binaries were not built; Xcode and the Android SDK are absent, and physical-device validation remains outstanding.
- Follow-ups deliver in-app notifications after consent, quiet-hour and concern-state checks. Device push is not implemented.
- The optional Brave search adapter is implemented and covered by mocked-network tests. No search key is configured; the app reports that live search is unavailable. Curated resources remain reference-only.
- HTTPS deployment checks passed for access-code enforcement, authentication, account isolation, command deduplication and version conflicts. Restarting only ReeKnee's API and worker preserved the session, corrected concern and scheduled follow-up. Deployed DeepSeek read the corrected side, repeated message IDs replayed without another model call, and pg-boss delivered one in-app notification.
- Existing `codeg`, `hive-gateway` and Caddy services remained active. One encrypted backup was copied off the VM and successfully restored into a disposable local database. Automated backup retention is not configured.
- The session-boundary fix and complete web export are deployed. Final cloud browser QA passed for masked access, icons, logout/new-session isolation, desktop and 390-pixel layouts, with no new browser errors or warnings.
- Use synthetic data only. Real patient use requires an applicable provider data-processing agreement and clinical readiness work, including review of content, urgent routing and rehabilitation authority.

See `README.md` for run commands, `docs/BUILD_STATUS.md` for verification and release gates, and `docs/OPERATIONS.md` for deployment and backup details. No secrets belong in this project.
