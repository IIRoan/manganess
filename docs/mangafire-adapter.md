# MangaFire adapter recovery

The adapter reuses MangaFire's signing and decoding functions inside the existing
same-origin WebView. It never downloads repair code, guesses cryptography, bypasses
verification, changes sources, or publishes updates.

## Flow

1. Discover recognized legacy/current interfaces, including bounded namespace
   wrappers and known method aliases. Prefer a working adapter for each request kind.
   When no global exists (ES-module builds, Dec 2026), read the page's own module
   chunks to map the internal names to their minified exports, then import that chunk.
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
