# My Ritual Library — pilot operations

Disabled by default. The manual Upload path stays available. Use a personal browser profile per member: this is download authorization, not account-scoped device storage or cloud progress sync. Removing access cannot recall saved files. Previously manually imported copies have separate progress; do not delete them to switch versions.

## Publish only with owner approval

1. Use a dedicated **private** Vercel Blob store, not public assets, Drive links or source control. Connect only the approved production environment. The server uses BLOB_STORE_ID and the Blob SDK with Vercel-managed OIDC. No static read-write token is required. Never expose credentials to client code or untrusted previews.
2. Prepare one flat ordinary ZIP per package with encrypted .mram files sharing a passphrase. Use neutral filenames and no other content. No nested ZIPs. Use a trusted publisher; verify contents and uncompressed size before upload. Limit 32 files and 128 MiB per ZIP; use smaller batches on phones. Upload as `<id>.zip` at the store root, no random suffix. Use a new id for a revision.
3. Set server-only RITUAL_LIBRARY to a JSON array. Example shape (replace all sample values):

```json
[{"id":"demo-v1","title":"Demo","bytes":1234,"count":1,"sha256":"<64 lowercase hex digits from sha256sum of the ZIP>","members":["sample@example.org"]}]
```

Each member must also be on the current sign-in allowlist. Use `"members":"active-allowlist"` instead of an array only to include all currently approved members and future additions. Both listing and retrieval recheck the signed session and deployed allowlist. Never store passphrases here. Changing assignments requires a new deployment. Protect obsolete deployment URLs; old deployments can retain old environment settings. Remove private objects or revoke old storage credentials where immediate cutoff is needed.

4. Verify first with synthetic data and one approved account, including an unassigned account, real iPhone, largest expected file and interrupted transfer. Confirm the direct object is not publicly readable. In Study, add and unlock, open practice, reload and confirm no duplicate. Keep passphrases separate. If needed disable by removing RITUAL_LIBRARY and redeploying. No database upgrade required.
