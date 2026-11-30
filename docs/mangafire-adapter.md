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

## Scheduled reader compatibility check

`.github/workflows/mangafire-health.yml` runs at **00:23 and 12:23 UTC**, or by
manual dispatch on a selected branch. Scheduled runs use the default branch.
This tests **MangaNess's reading method, not MangaFire's uptime**: production
signing/decoding and normalization, title and chapter discovery, pagination,
page extraction, and decoding an actual reader image. Live IDs avoid fixture rot.

Before adapter requests, an independent control observes MangaFire's own
successful JSON catalogue request and rendered manga links. An explicit
production adapter/contract error can alert only when this control succeeds,
after bounded request recovery and one fresh-session retry. An incompatible
protection interface on an otherwise working site also counts as adapter failure.

HTTP failures, rate limits, outages, incomplete verification, runner/setup errors,
empty samples, and image/network timeouts are **inconclusive**, not adapter
regressions. They remain non-passing checks with an Actions summary, but send
**no Discord message**. They are never reported as a healthy reader check.
Without a working source control, an adapter failure cannot be confirmed.

Only confirmed adapter failures on the default branch notify Discord, using
`MANGAFIRE_DISCORD_WEBHOOK_URL`. The separate notification job never gives this
secret to the browser runner. Its branded embed names the MangaNess reader
failure, branch, stage, details, timestamp, and log link—not a site outage.
Successes and development-branch runs stay silent.

CI uses ordinary full Chromium under Xvfb, without stealth settings or challenge
automation, and allows the site's normal verification to finish. Run locally with
`bunx playwright install chromium` then `bun run check:mangafire` (headless by
default). Set `PLAYWRIGHT_HEADLESS=false` with a display for full Chromium, or
`PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` for an existing installation. Playwright is
pinned and development-only; it is not part of the mobile runtime.
