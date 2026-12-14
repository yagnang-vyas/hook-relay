# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [0.1.0] - Unreleased

First release.

### Security

- Replay protection from signed material: every accepted event stores a replay key (SHA-256 of the
  body, or of `<timestamp>.<body>` for timestamped schemes) with a unique `(source, replay key)`
  constraint, so a captured request replayed with an altered or dropped delivery-ID header, or a
  header-less timestamped request inside the tolerance window, is answered `200 duplicate`. The key
  is cleared when retention purges the body, so the window for plain schemes equals `retentionDays`.
  `dedupeIdenticalPayloads: false` on a source opts out for senders that repeat identical bodies.
- Config load fails if `retentionDays` is shorter than twice a timestamped source's
  `toleranceSeconds`, so replay keys outlive every acceptable signature.
- Sources with `deliveryIdHeader` reject requests that lack it (`400 missing_delivery_id`).
- Webhook source secrets must be at least 16 characters (startup fails otherwise).
- Admin API: failed-authentication rate limit (`429` with `Retry-After`), keyed per client address
  (IPv6 per /64) with bounded memory that never evicts blocked clients.

### Added

- `TRUST_PROXY` setting (`false` or a trusted proxy hop count 0-10) for Express `trust proxy`.
- Migration `add_event_replay_key` (nullable `events.replay_key`, unique with `source_id`).
- Repeated targets in a replay request are ignored.
- Rate limit on failed admin API authentications per client address (`ADMIN_AUTH_MAX_FAILURES`,
  `ADMIN_AUTH_WINDOW_SECONDS`): `429` with `Retry-After` once exceeded, cleared by a success.
- Optional web console in `web/`: an operations dashboard over the existing admin API and a
  browser-only playground that simulates signatures, retries, duplicates and dead letters. Adds an
  opt-in `ui` Compose profile and a `web` CI job; the service itself is unchanged.
- Webhook ingestion at `POST /hooks/:sourceId` with HMAC-SHA256 verification (`sha256=hex`, `hex`,
  `base64`) and Stripe-style timestamped signatures with tolerance, multiple `v1` values and secret
  rotation, always over the raw body bytes.
- Duplicate detection on `(source, delivery ID)` backed by a unique constraint, with generated IDs
  when the provider sends none.
- Transactional persistence of each event and its deliveries in PostgreSQL.
- Delivery workers claiming with `FOR UPDATE SKIP LOCKED`, leases and crash recovery, exponential
  backoff with full jitter, dead-letter handling, and an `X-HookRelay-Signature` on forwarded requests.
- SSRF protection that validates resolved addresses before the request and again at connect time.
- Admin API: event listing and inspection, replay, dead-letter listing, manual retry, metrics.
- Hourly body retention, graceful shutdown, health and readiness endpoints, request IDs and
  structured logs with redaction.
- `openapi.yaml` (OpenAPI 3.1) with tests that keep it in sync with the implementation.
- Docker image, `compose.yaml`, a demo echo target, and GitHub Actions CI.
