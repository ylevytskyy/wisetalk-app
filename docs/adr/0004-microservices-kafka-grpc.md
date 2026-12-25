# 0004 — NestJS microservices with Kafka and gRPC

## Context
The product targets large scale. The recommended alternative was a modular monolith with three process roles; the owner chose microservices from day one.

## Decision
- One NestJS service per bounded context (identity, keys, messaging, groups, media, calls, notifications, contacts), plus `edge` (public REST BFF) and `realtime` (WebSocket gateway).
- Async integration over Kafka with schemas in `libs/contracts/proto`, a transactional outbox per service, and idempotent consumers.
- Sync calls over gRPC only when the caller needs an answer now.
- Database-per-service (own Postgres schema), no cross-service SQL.
- The latency-critical online delivery hop uses Redis pub/sub keyed by Device connection; Kafka carries the durable log.

## Consequences
- Independent scaling and deploys per context; higher local-dev and ops cost (Kafka, many deployables, distributed tracing required from day one).
- Contract changes need versioning discipline: proto is the single source of truth.

## Alternatives
- Modular monolith with 3 roles and Redis Streams: cheaper to run; rejected by owner.
- NATS JetStream instead of Kafka: lighter; rejected for Kafka's ecosystem and scale record.

Status: accepted (2026-10-02)
