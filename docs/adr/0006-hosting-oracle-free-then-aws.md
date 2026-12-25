# 0006 — Kubernetes: free Oracle stack until launch, AWS Frankfurt after

## Context
Pre-launch, solo owner, $0/month target until real users; AWS preferred once paying. Checked 2026-10-02: Oracle Always Free Arm = "2 OCPUs and 12 GB of memory" (Oracle docs); LiveKit Build plan = 5,000 minutes (livekit.com/pricing). AWS Frankfurt estimate ≈ $156/mo with in-cluster Redpanda (≈ $233 with MSK), before networking (research figures, not a quote).

## Decision
- Dev, staging, closed beta: OKE Basic on Always Free Arm nodes. Redpanda (Kafka API) single node and Valkey run in-cluster; Postgres on Neon free; Media Blobs on Cloudflare R2; LiveKit Cloud Build plan.
- Public launch: AWS eu-central-1 — EKS, RDS Postgres, Redpanda or MSK, ElastiCache Valkey, S3; LiveKit Cloud paid plan.
- Helm charts and service config stay cloud-neutral (Kafka API, S3 API, Postgres URL, Redis protocol); the move is a Terraform swap plus data migration. Docker Compose mirrors the stack locally.
- LiveKit is reached only via `svc-calls`, keeping a later self-hosted LiveKit a configuration change.

## Consequences
- 12 GB RAM / 2 OCPU must hold ~10 services + Redpanda + Valkey: services need tight memory limits; staging is not load-test capable (load tests run on AWS before launch).
- Neon free is 1 GB per project; enough for accounts/keys, Mailbox churn needs monitoring.
- OKE Basic control plane at $0 is confirmed only by a third-party source (UNVERIFIED at Oracle).

## Alternatives
- AWS from day one: no migration, but ~$156–233/mo + networking before any users. Rejected for now.
- Free managed Kafka (Aiven free: 250 KiB/s, auto power-off) and Upstash Redis (500K commands/month): too limited for a messenger.

Status: accepted (2026-10-02), supersedes the earlier 0006 draft
