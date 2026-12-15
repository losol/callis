# Callis

A [FHIRPath](https://hl7.org/fhirpath/N1/) engine for TypeScript, with no runtime dependencies, for Node.js and browsers.

[Try the playground](https://callis.losol.no/playground/) · [Read the guide](docs/guide.md) · [Follow the progress](https://callis.losol.no/progress)

> **Before 1.0.** 0.x releases are published on npm, and the API can still change before 1.0. Public API is designed with later work in mind to avoid breaking changes, and a breaking change states its reason and migration ([API changes](CONTRIBUTING.md#api-changes), [releasing](RELEASING.md)).

FHIRPath is the path-based query language of HL7 FHIR. An expression such as `Patient.name.given` selects values from a FHIR resource, and FHIR uses such expressions in search parameters, invariants, mappings and other places that need to point at data. Callis evaluates them.

- **Correct.** It follows FHIRPath N1 and the FHIR additions ([ADR-0001](docs/adr/0001-spec-baseline.md)) and is measured against the official HL7 test suite.
- **Exact values.** Decimals are not binary floating point, partial dates and times keep their precision, and quantities respect units ([`@callis/ucum`](packages/ucum/README.md) adds full UCUM conversion).
- **Compile once, evaluate many times.** Built for repeated evaluation, such as search parameters, invariants and mappings.
- **Clear errors.** Every error has a stable code, and syntax errors point at the source position.
- **No model needed, better with one.** Plain JSON goes in and plain arrays come out. A FHIR model adds choice elements, the extensions of primitives and checks of element names.

## Status

Callis is at 0.x: published, and not yet 1.0. The main branch has the operators, the standard functions and the math functions of FHIRPath N1, and the FHIR additions, on plain JSON or with a FHIR model, synchronously or asynchronously with host hooks. Every HL7 test for that part passes or is [listed with a reason](docs/spec-notes.md#phase-1-tests-that-do-not-pass), and the [conformance reports](https://callis.losol.no/conformance/r5) list every test. The trial-use additions of the specification, such as `aggregate()` and `sort()`, are the next phase; calling a function that is not available raises an error instead of guessing. The [guide](docs/guide.md#support-and-limits) lists what is supported and what is not.

This page and the guide follow the main branch, which can be ahead of the latest release. The [releases](https://github.com/losol/callis/releases) list what each one contains. The scope and criteria for 1.0 are not decided yet.

### FHIR versions

| FHIR | Support | Evidence |
| --- | --- | --- |
| R4 (4.0.1) | Supported | HL7 test suite, [report](https://callis.losol.no/conformance/r4) |
| R5 (5.0.0) | Supported | HL7 test suite, [report](https://callis.losol.no/conformance/r5) |
| R6 | Best effort | Built from the draft `6.0.0-snapshot1`, not final R6. There is no official R6 FHIRPath suite, so there is no R6 conformance result. |

Each version has a model package, listed [below](#packages), which the public API takes as its `model` option, for example for choice elements such as `value[x]` ([guide](docs/guide.md#fhir-models)).

## Install

```sh
npm install @callis/core
```

`@callis/core` is ESM only and needs Node.js 22 or later; to `import` it, a file has to be an ES module, with `"type": "module"` in `package.json` or the extension `.mjs` or `.mts`. It is also checked in a production Vite build in Chromium. Deno, Bun and edge workers are not verified yet. The other packages are optional and take `@callis/core` as a peer dependency.

## Quick start

Evaluate a resource given as plain JSON:

```ts
import { compile, evaluate } from '@callis/core';

export const patient: Readonly<{ resourceType: string; name: readonly { given: readonly string[] }[] }> = {
  resourceType: 'Patient', name: [{ given: ['Ada', 'Mina'] }],
};
export const given: unknown[] = evaluate(patient, 'Patient.name.given');
export const firstGiven: unknown[] = compile('name.given[0]').evaluate(patient);
```

`given` is `['Ada', 'Mina']` and `firstGiven` is `['Ada']`. Results are always plain arrays, and a path that finds nothing gives `[]`. `compile` parses once, and its result evaluates many resources. Errors extend `FhirPathError` and have a stable code. Decimals come out as JavaScript numbers by default; use `decimalOutput: 'string'` when the exact digits matter ([guide](docs/guide.md#exact-decimal-rendering)).

With a FHIR model, from `@callis/fhir-r4`, `@callis/fhir-r5` or `@callis/fhir-r6`, the engine knows the elements and their types:

```ts
import { r4 } from '@callis/fhir-r4';

export const fhirPatient: Readonly<Record<string, unknown>> = {
  resourceType: 'Patient',
  birthDate: '1974-12-25',
  _birthDate: {
    extension: [
      {
        url: 'http://hl7.org/fhir/StructureDefinition/patient-birthTime',
        valueDateTime: '1974-12-25T14:35:45-05:00',
      },
    ],
  },
  deceasedBoolean: false,
};
export const deceased: unknown[] = evaluate(fhirPatient, 'Patient.deceased', { model: r4 });
export const birthTime: unknown[] = evaluate(fhirPatient, 'Patient.birthDate.extension.value', {
  model: r4,
});
```

`deceased` is `[false]`: the element is `deceased[x]` in FHIR, and `deceasedBoolean` in JSON. `birthTime` is `['1974-12-25T14:35:45-05:00']`, from the extension next to the date.

The guide continues with [async evaluation and hooks](docs/guide.md#async-evaluation-and-hooks), [typed results](docs/guide.md#output-modes), [static analysis](docs/guide.md#static-analysis-and-strict-mode), and [syntax trees and the compile cache](docs/guide.md#syntax-trees-and-the-compile-cache). The [examples](examples/README.md) are complete scripts to run.

## Packages

| Package | What it is |
| --- | --- |
| [`@callis/core`](packages/core/README.md) | The FHIRPath engine |
| [`@callis/ucum`](packages/ucum/README.md) | Opt-in full UCUM unit conversion |
| [`@callis/fhir-r4`](packages/fhir-r4/README.md), [`@callis/fhir-r5`](packages/fhir-r5/README.md) | Immutable model metadata for FHIR R4 and R5 |
| [`@callis/fhir-r6`](packages/fhir-r6/README.md) | Immutable model metadata from the R6 draft, best effort |

## Documentation

- [Guide](docs/guide.md): the public API, the functions, what is supported, and an index of the exports
- [Examples](examples/README.md): plain JSON, R4, R5, the R6 draft, async hooks and typed output, as scripts to run
- [Browser playground](https://callis.losol.no/playground/): run expressions in your browser; it executes locally and does not automatically send your input anywhere
- [Project progress](https://callis.losol.no/progress): the project commit by commit, with conformance and roadmap
- [Architecture](docs/architecture.md), [roadmap](docs/roadmap.md) and [decisions](docs/adr/README.md)
- [Spec notes](docs/spec-notes.md): how Callis reads the ambiguous parts of the specification

## Contributing

Contributions are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) explains the workflow, and [AGENTS.md](AGENTS.md) has the rules for AI coding agents.

## License

[MIT](LICENSE). `@callis/ucum` includes the UCUM essence file under the UCUM License, and the FHIR model packages carry HL7 source notices; each package says so.
