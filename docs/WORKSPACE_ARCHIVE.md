# Workspace archive — 17 December 2026

The current ReeKnee workspace is preserved in [Rahuljangs/ReKnee](https://github.com/Rahuljangs/ReKnee). The updated `main` tree contains the Expo/Firebase/Hive/PostgreSQL implementation documented in this repository. The earlier GitHub implementation remains in Git history; the update does not rewrite that history. The original local source tip is `f9b8144738dedeb74c5c890915c7b4d8d64ab170`, also preserved on `codex/recovery-foundation`.

The repository owner's draft release `v0.5.0-workspace-archive-2026-12-17` preserves the final Android APK/App Bundle, final iOS simulator build, and an evidence archive. It is an archival draft, not an App Store or Google Play launch. The native checks recorded in the evidence occurred on 13 November 2026; archiving does not rerun those checks or establish present deployment health.

## Restore the project

Clone the repository and follow the setup instructions in the root README. Dependencies are reproducible from `pnpm-lock.yaml`; `node_modules`, Expo device state and machine caches are not included.

An authorized repository owner/collaborator can download the draft assets using GitHub or `gh release download v0.5.0-workspace-archive-2026-12-17 --repo Rahuljangs/ReKnee`. Verify downloads against the release's `SHA256SUMS.txt`. Extract `reeknee-workspace-evidence-2026-12-17.tar.gz` into the clone to restore its included `artifacts/` evidence and artwork. Put separately downloaded APK/AAB/iOS build archives under `artifacts/builds/` when using the historical verification paths. The archive inventory records excluded disposable/generated files, including superseded binaries, compiled exports and stale native prebuild copies.

Private provider keys, Firebase Admin credentials, signing private keys and database backups are not repository or release assets. Restore these separately from their existing protected locations. The Android artifact inspection helpers preserved under `artifacts/qa/` depend on the local Android/JDK tools and signing-certificate metadata documented in the mobile build notes.

## Local removal scope

This archival task removes the local checkout at `/Users/jangs/Documents/ChatGPT/ReeKnee` after verifying GitHub source and asset integrity. It does not shut down Oracle/Firebase/Expo services or erase separate credentials, signing material, encrypted database backups, the backup scheduler or shared development tools. The installed backup workflow is independent of the checkout. Its last observed local status before this archival task reported Docker unavailable; see the operational instructions before relying on scheduled backups.

See [build verification](BUILD_STATUS.md), [mobile verification](../apps/mobile/README.md), [operations](OPERATIONS.md) and [remaining launch work](LAUNCH_READINESS.md) for the preserved state and its limits.
