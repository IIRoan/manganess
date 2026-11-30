# MangaFire adapter recovery

The adapter reuses MangaFire's signing and decoding functions inside the existing
same-origin WebView. It never downloads repair code, guesses cryptography, bypasses
verification, changes sources, or publishes updates.

## Flow

1. Discover recognized legacy/current interfaces, including bounded namespace
   wrappers and known method aliases. Prefer a working adapter for each request kind.
2. Try at most **four attempts within 15 seconds**. Re-sign once for an explicit
   token error, or rediscover after a signing/decoding failure. A missing popular
   collection may fall back to the hot-title collection, never to a different manga.
3. Validate and normalize known envelopes, field names, page URLs and pagination
   before returning data to services/cache. Unknown success bodies fail explicitly;
   they must not become empty results or seal an incomplete chapter list.
4. If local repair fails, share **one WebView reload and retry** across concurrent
   reads, with a **60-second cooldown**. Generic API retries do not multiply this budget.

Challenges use the existing visible verification flow. Rate limits (`Retry-After`),
outages, permission denials, and missing titles/chapters do not trigger probing.
Transport timeouts bound network reads; a deadline also bounds hung site functions.
Shared taxonomy lookups have their own deadline so a hung lookup cannot poison
later genre reads. State is document/build-scoped.

Readiness uses one timer, even after repeated injection, and stops after 30 seconds
(or the existing 180-second challenge budget). Existing saved/offline data is retained
when validation or recovery fails. Diagnostics omit signing tokens and search queries.

## Code and checks

- `services/mangaFireProtectionScript.ts`: discovery, transports, bounded retry loop.
- `services/mangaFireV2Compat.ts`: request mapping and validated normalization.
- `services/mangaFireVrfBridge.ts`: shared reload/cooldown and verification UI.
- `services/mangaFireAdapterError.ts`: protocol mismatch classification.

```sh
~/.local/bin/zeron-check -- bun run test --runInBand --runTestsByPath \
  services/__tests__/mangaFireProtectionScript.test.ts \
  services/__tests__/mangaFireV2Compat.test.ts \
  services/__tests__/mangaFireAdapterRecovery.test.ts \
  services/__tests__/mangaFireVrfBridge.test.ts \
  utils/__tests__/httpErrors.test.ts
```

Tests execute the injected JavaScript against simulated site changes. An entirely
new signing protocol still needs a reviewed app/OTA update.

## Scheduled live check

`.github/workflows/mangafire-health.yml` runs at **00:23 and 12:23 UTC** and can
also be started manually. GitHub cron workflows only run from the default branch,
so this workflow must be merged into `main` to activate the schedule. Each run
tests the code on the selected/default branch, using the real adapter and live
catalogue IDs: feeds, search, details, two chapter pages when available, genres,
and one actual reader image.

Failures send a Discord message with the Actions log link, using the repository
secret `MANGAFIRE_DISCORD_WEBHOOK_URL`. A separate notification job keeps the
secret away from the browser runner and can alert even if the smoke job times out.
The URL is never stored in source. Only failed default-branch runs send alerts;
successes and development-branch test runs do not. Alerts can also indicate a
runner/setup problem or Cloudflare blocking the runner, not necessarily a global
site outage; the failed stage is recorded in the logs.

Run locally with `bunx playwright install chromium` followed by
`bun run check:mangafire`. An existing Chromium installation can be used via
`PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`. Playwright is a pinned development-only
dependency; it is not part of the mobile runtime.
