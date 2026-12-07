# Poggle production checkpoint
7 December 2026 (UTC)

Poggle is the platform for evaluating and verifying coding-agent work. DUO defines the workflow that Poggle is meant to run inside a project. The owner approves a directive and its criteria. An agent submits an exact revision and evidence. A separate reviewer checks each criterion, can send a correction, and records a decision the owner can act on.

## Production status

Poggle has a dedicated Convex production database. The verification application still awaits release.

| Surface | Evidence on 7 December |
| --- | --- |
| Website | The Vercel project serving poggle.xyz is linked to this repository. Its Ready production deployment uses commit `7070fdae62fe7725885b82cde85bfa980d601272` on `main`. |
| Database | The dedicated `poggle-production` resource is ready and connected to that Vercel project's Production environment. An authenticated Convex inventory returned zero application functions. |
| Runtime configuration | Vercel Production has `CONVEX_DEPLOY_KEY` and `NEXT_PUBLIC_CONVEX_URL`. The current Next.js chat route reads `OPENROUTER_API_KEY` on Vercel. |
| UI | The home and sign-in pages loaded at desktop (1440 × 900) and phone (390 × 844) widths without horizontal overflow. Opening Projects while signed out redirected to sign-in. Authenticated project behavior still needs verification. |
| MCP | An unauthenticated initialize request to `https://www.poggle.xyz/api/mcp` returned HTTP 401 with a Bearer challenge. An authenticated work read, submission, and corresponding UI event are still outstanding. |

[Production website](https://www.poggle.xyz) · [Source for the deployed MCP route](https://github.com/mosnin/markdown/blob/7070fdae62fe7725885b82cde85bfa980d601272/src/app/api/mcp/route.ts)

## Recovering the tested application

The engineering checkpoint reports 1,218 passing local tests on `duo/poggle-directive-01` at `5190912f10d0b2e63f75472c8788014f6f19852f`. That implementation used the legacy datastore. The production release team has not reproduced that test run or recovered that commit from this repository.

The recorded archive is `poggle_duo_5190912.bundle`. Its expected SHA-256 is `11cd1cda20f5d2f0d85af322cf9c3680c6a6d96320466e01164aea28f2995033`. Once the engineering owner supplies it privately, run this from the checkpoint checkout with an existing parent directory for the restored source.

```sh
scripts/restore-duo /path/to/poggle_duo_5190912.bundle /path/to/existing-parent
```

The script copies the archive to a new private directory, checks its digest and Git prerequisites, restores the pinned commit, and prints the new checkout path. Its operations are local. [Recovery script](../../scripts/restore-duo)

## Next release check

Recover the source, reconcile its datastore integration with Poggle's production backend, and deploy its functions and application together. With an assigned agent on one authorized project, retrieve a task through MCP, submit a revision, observe the event in the project UI, then reload and verify the same revision and event are still present. Record the deployed commit and the sanitized results before declaring the workflow available to users.
