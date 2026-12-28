# Course and thesis requirements

The original is the [project brief](../sources/2026-12-22-project-brief.md). This page says where the proof for each requirement is.

| Requirement | Proof | Status |
| --- | --- | --- |
| UML and ER diagrams before coding | [Design documents](../design/README.md) | Complete. Still has to be imported into StarUML or Astah |
| Deep Tech really used in the system | The table in the [overview](overview.md) | See the [plan](plan.md) |
| No NoSQL in place of an RDB | PostgreSQL with foreign keys holds all metadata. ClickHouse only holds telemetry | Done |
| Install with one Docker Compose command | `docker-compose.yml` and `tests/e2e/first-run.test.ts` | Done |
| Tail-based Sampling is measurable | Load test results in [Tail-based sampling](sampling.md) and `bun run load-test` | Done |
| Error Fingerprinting is measurable | The accuracy table against 6 methods in [Error grouping](error-grouping.md) and `bun run eval:fingerprint` | Done |
| Trace-Deploy Correlation is measurable | The table against fixed thresholds in [Issue detection](detection.md) and `bun run eval:regressions` | Done on simulated systems |
| Measure the SDK's overhead | Tables with confidence intervals against standard OpenTelemetry in [Evaluation](evaluation.md), and `bun run eval:overhead` | Done |
| Measure whether a cause is found faster than with logs | The [study guide](../../evaluation/root-cause/README.md) and its tools | Ready to run. Needs 12 to 16 participants |

The thesis is written in Thai. The system and its documents are in English, so screenshots and terms in the thesis need a Thai caption or explanation.

## What chapters 1 and 2 say about the system

Both chapters and the abstract match version 0.14.0. When one of these changes, the thesis has to change with it.

| In the thesis | Says |
| --- | --- |
| Abstract, 1.1, 1.2.2, 1.3.2, 1.5.1, 1.5.2 and 2.2.4 | Adapters for 14 frameworks in 5 languages, see [Framework adapters](adapters.md). 1.3.2 names every one |
| 1.3.6 | What an alert can watch: response time, failure rate, new errors and uptime |
| 1.3.7 | What is [detected](detection.md) without a rule, and that AI explains it from the evidence |
| 1.3.9 | Several organizations on one installation. Billing and clusters are out of scope |
| 1.5 | The tools that the system is built with |
| Table 2.1 | How we compare with Sentry, SigNoz, NestJS Observe and Grafana. Its rows about detection and AI were checked in their documentation in December 2026 |

## Schedule

- End of January 2027, Midway: the first 3 chapters and a demo of key functions
- February 2027: query API, dashboard, alerts
- March 2027: testing, evaluation, the complete thesis and the final defense
