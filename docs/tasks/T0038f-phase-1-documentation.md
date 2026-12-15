# T0038f — Phase-1 documentation and examples

Part of the [roadmap](../roadmap.md). Phase 1 · wave 8 · size M.

- **Depends on:** [T0038a](T0038a-public-model-options.md), [T0038b](T0038b-public-async-hooks-limits.md), [T0038c](T0038c-public-parser-cache.md), [T0038d](T0038d-public-typed-output.md)
- **Area:** `area:core`, `area:docs`, `area:tooling`
- **Tier hint:** the executable documentation tests are in `packages/core/test`, and an API reference generator would add a dependency (`risk:high`), so the core tier.
- **Parallel with:** [T0038e](T0038e-public-conformance-adapter.md)
- **Parent:** [T0038](T0038-public-api-completion.md), split on 2026-11-12.

## Goal

Documentation for the complete phase-1 API as one whole. Each sibling documents what it adds; this task completes the quick start, the guide, the reference decision, the examples and the support documentation, as in the [parent's scope](T0038-public-api-completion.md#scope).

## Scope

- The README quick start, in the root and core READMEs.
- `docs/guide.md`: model-less use, R4, R5 and R6, units, async hooks, errors and output modes, as one guide.
- A generated API reference (TypeDoc), or a recorded decision not to generate one.
- `docs/spec-notes.md` completed, with the conformance reports linked: every phase-1 conformance test passes or is listed with a reason.
- An `examples/` folder with runnable examples (model-less, R4, R5 and R6, async hooks, typed output), executed in CI.
- The release documentation for later 0.x releases, extended in [RELEASING.md](../../RELEASING.md) and `docs/releases/`, reusing the existing workflow and owner process.

## Design notes

### Decisions

Made on 2026-12-14 in the implementation, on top of T0038a–T0038d:

- **One guide.** `docs/guide.md` goes from plain JSON to the models, units, async, errors, output modes, analysis and syntax trees, and ends with what is supported. The anchors that other documents link to are unchanged. The support matrix of 0.1 is release history, so it moved to the [record of 0.1.0](../releases/0.1.0.md#support-matrix).
- **Reference tables are tested, not generated.** `packages/core/test/public-guide.test.ts` fails when the guide misses, or has too many, built-in functions, error codes or exports of `@callis/core`, so a PR that adds one documents it ([#199](https://github.com/losol/callis/issues/199) was such a gap). It also checks that a page's snippets declare the values they use, and that the spec notes list every conformance exception.
- **Examples are separate files in `examples/`**, one for each topic, that a reader can copy and run. `packages/core/test/examples.test.ts` runs each one against the source and compares its output, and `pnpm check:release` runs the same files against the packed tarballs in a new project. `examples/public-api.ts` stays the source of the snippets in the guide and the READMEs.
- **Phase-1 tests that do not pass** are one table in the [spec notes](../spec-notes.md#phase-1-tests-that-do-not-pass), each linked to the entry with the interpretation.
- **Release documentation** is a [list of releases](../releases/README.md) with the per-phase conformance of each, and a checklist to go through before the version PR is merged. The version, date and scope of the next release stay the owner's.

### API reference

No reference is generated in this task. The TSDoc comments are in the published `.d.ts` files, so an editor shows them, and the [guide](../guide.md#api-reference) lists every export with a link to the section that explains it. Whether to generate a reference too is **open, for the owner**, because it needs new development dependencies:

| Option | What it takes |
| --- | --- |
| A. No generated reference (now) | Nothing. The list of exports in the guide is tested. |
| B. [TypeDoc](https://typedoc.org) with `typedoc-plugin-markdown`, as pages of the site | Two development dependencies (Apache-2.0 and MIT), and TypeScript 6.0 next to the repository's TypeScript 7, which TypeDoc 0.28 does not support. They would be in `apps/site` only, and the pages made by the site build and not committed. |
| C. A generator of our own | No dependency, but TypeScript 7 has only an unstable compiler API to build it on. |

The proposal is A now, and B when TypeDoc supports the TypeScript version of the repository. Choosing B later changes nothing in what this task delivers.

## Acceptance criteria

From the [parent](T0038-public-api-completion.md#acceptance-criteria):

- [x] Every phase-1 conformance test passes, or is listed with a reason in `spec-notes.md`.
- [x] The README and guide examples are executed in CI.
- [x] Later 0.x package tarballs install and run in fresh Node and Vite projects; publication remains an owner action.
- [x] Support, limitations and per-phase conformance documentation describe this release; 1.0 scope and criteria remain open.
