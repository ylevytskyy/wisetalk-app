# 0017 — WiseTalk source is licensed under AGPL-3.0-only

## Context
ADR 0001 assumed a closed-source product. The owner now plans to publish the source.

## Decision
- WiseTalk's own code is licensed under `AGPL-3.0-only`: the text is in `LICENSE`, and every own package and crate manifest names it.
- Copied third-party code keeps its own license. OpenMLS 0.9.0 (`libs/client/crypto/core/vendor/openmls`) and its test vectors (`libs/client/crypto/core/vectors`) stay MIT, with the license text beside them.
- The dependency allowlist does not change: AGPL and GPL dependencies are still refused.

## Consequences
- Whoever runs a modified WiseTalk service for others must offer them its source.
- The choice of OpenMLS in ADR 0001 stands; only its closed-source premise is replaced.

## Alternatives
- MIT: allows closed copies of the service. Rejected.

Status: accepted (2026-12-25)
