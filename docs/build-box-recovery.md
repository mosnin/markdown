# Poggle build box recovery

The recovery schema stores verified build exports separately from production notes. No account, membership, session, app grant, webhook or live workspace is created. The database administrator can access this schema. Keep it private and restrict connection access accordingly.

Use the release with the native migration runner through 0016. Check out the matching source and verify the full migration ledger with the existing runner. Provision an isolated Prisma Postgres target and supply the direct URL through the approved secret manager. Confirm the personal organization and verified owner against Admetos. Take the expected SHA256 from the release record independently of the ZIP.

```sh
node --import tsx scripts/stage-build-box-cli.ts --stage "$BOX" "$EXPECTED_DIGEST" "$PERSONAL_ORG" "$OWNER_SUBJECT"
```

The command accepts the Admetos build box format with a single guide, flat Space folders and stable source page identifiers. It validates the original ZIP and every page body, preserves parent relationships and reads the archive back. It holds a transaction lock shared with the existing migrations while creating the recovery schema. Running it twice with the same inputs verifies the stored copy. A failed transaction rolls back. After an interrupted connection, retry the same digest and owner to reconcile.

For the December 22 snapshot, expect 87 folders, 635 source pages, 548 parent references and one guide. The original ZIP contains references to attachments. Recover the attachment bytes separately.

Before serving any recovered notes, verify the original workspace membership, identities and permissions, reconcile changes from the original database and exercise a read and export through the real application. The old Poggle UI still needs its identity, document, object storage and realtime adapters. Do not substitute a new database URL into the existing Supabase client.
