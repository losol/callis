# T0038e — Conformance runner on the public API

Part of the [roadmap](../roadmap.md). Phase 1 · wave 8 · size S.

- **Depends on:** [T0038a](T0038a-public-model-options.md), [T0038b](T0038b-public-async-hooks-limits.md), [T0038c](T0038c-public-parser-cache.md), [T0038d](T0038d-public-typed-output.md)
- **Area:** `area:tooling`
- **Tier hint:** the tooling tier; a lost baseline entry or a changed exception raises `risk:high`.
- **Parallel with:** [T0038f](T0038f-phase-1-documentation.md)
- **Parent:** [T0038](T0038-public-api-completion.md), split on 2026-11-12.

## Goal

Measure the published surface: the conformance runner's adapter evaluates through the public `@callis/core` API instead of the internal API of [T0008](T0008-compiler-evaluator.md), as the [parent](T0038-public-api-completion.md#scope) requires.

## Scope

- `tools/conformance/src/engine-adapter.ts` uses the public `analyze()`, `compile()` and `evaluateAsync()` with the `model`, `inputType`, `lenient`, `strict`, `units` and `hooks` options and typed output, and its name in the reports says so.
- What still needs internals is listed with the reason, in the [tool's README](../../tools/conformance/README.md#plugging-in-an-evaluator). The planned functions and variables are detected with the public `analyze()`, and the public types describe the typed values, so only `compileUnchecked()` is left: in the static-analysis soundness test, which is a test tool and not public API, and in the adapter for the one test with `skipStaticCheck="true"` ([#217](https://github.com/losol/callis/issues/217)), since the public API always runs static analysis.
- A call of a terminology service function on `%terminologies` is reported as not implemented until [T0032](T0032-fhir-phase2.md) adds it ([#134](https://github.com/losol/callis/issues/134)), because the detection of planned features changes here anyway.
- The tool's README and the guide's note on how the reports were measured.

## Acceptance criteria

From the [parent](T0038-public-api-completion.md#acceptance-criteria):

- [x] Public API conformance matches the internal adapter without losing any baseline entries, including model, strict and async coverage (`pnpm conformance --check`).
