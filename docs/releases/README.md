# Releases

What each published release supports, and how the documentation of a release is prepared. What changed is in the changelog of each package, for example [`@callis/core`](../../packages/core/CHANGELOG.md), and in the [GitHub Releases](https://github.com/losol/callis/releases). The [guide](../guide.md) describes the main branch. How to release is in [RELEASING.md](../../RELEASING.md).

## Published releases

| `@callis/core` | Date (UTC) | Companions | Support | Phase 1, R4 | Phase 1, R5 |
| --- | --- | --- | --- | ---: | ---: |
| [0.3.0](https://github.com/losol/callis/releases/tag/%40callis%2Fcore%400.3.0) | 2026-11-22 | 0.1.2 | The standard, math and FHIR functions, the model options with R4, R5 and the R6 draft, static analysis and strict mode, and lossless JSON input. Hooks and async evaluation were internal only. | 924 / 934 | 1050 / 1062 |
| [0.2.0](https://github.com/losol/callis/releases/tag/%40callis%2Fcore%400.2.0) | 2026-11-07 | 0.1.1 | 0.1.0, with `where()`, `exists()` and `count()` | 435 / 934 | 486 / 1062 |
| [0.1.0](https://github.com/losol/callis/releases/tag/%40callis%2Fcore%400.1.0) | 2026-11-06 | 0.1.0 | Operators on plain JSON ([support matrix](0.1.0.md#support-matrix)) | 413 / 934 | 462 / 1062 |

The companions are `@callis/ucum`, `@callis/fhir-r4`, `@callis/fhir-r5` and `@callis/fhir-r6`. The last two columns are the phase-1 tests of the official HL7 suites that passed at the release commit, with the engine's model and unit packages. Up to 0.3.0 they were measured on the internal API, so they include capabilities that the public API of that release did not have yet; since [T0038e](../tasks/T0038e-public-conformance-adapter.md) the runner uses the public API. Since 0.3.0, each phase-1 test that does not pass is [listed with a reason](../spec-notes.md#phase-1-tests-that-do-not-pass). There is no official R6 suite, so no release has an R6 number.

`@callis/core` 0.4.0, with the companions at 0.1.3, has a changelog entry but was not published: its version PR was merged while another changeset was pending ([RELEASING](../../RELEASING.md#when-something-goes-wrong)). Its changes are in the next release after 0.3.0.

## Before a release

The documentation is part of each change, so a release needs a check, not a rewrite. Before the version PR is merged:

1. **Support.** [Support and limits](../guide.md#support-and-limits) in the guide, the *Status* section of the [README](../../README.md#status) and the READMEs of the packages match what the release contains. R6 is described as best effort on its pinned draft, with its known gaps and no conformance number.
2. **Conformance.** CI's *Conformance* job passed on the commit. Every phase-1 test passes or is [listed with a reason](../spec-notes.md#phase-1-tests-that-do-not-pass). The counts are in the job summary, and in the `conformance-results` artifact.
3. **Examples.** `pnpm check:release` passed: it installs the packed packages in a new project, and runs the [examples](../../examples/README.md) and the snippets of the guide and the READMEs there, in Node.js, and the packages in a production Vite build in Chromium.
4. **Changelog.** Every entry reads well for a user of the package, and a breaking change says how to migrate.

After the release is [checked on npm](../../RELEASING.md#3-every-release), add its row to the table above, in a `docs` PR. [0.1.0.md](0.1.0.md) is the record of the first release, which needed more preparation; later releases do not need a file of their own.
