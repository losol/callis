# @callis/core

A [FHIRPath](https://hl7.org/fhirpath/N1/) engine for TypeScript, with no runtime dependencies, for Node.js and browsers.

> **Before 1.0.** 0.x releases are published on npm, and the API can still change before 1.0. Public API is designed with later work in mind to avoid breaking changes, and a breaking change states its reason and migration in the [changelog](https://github.com/losol/callis/blob/main/packages/core/CHANGELOG.md) ([API changes](https://github.com/losol/callis/blob/main/CONTRIBUTING.md#api-changes)). This page follows the main branch, which can be ahead of the latest release.

- **Correct.** It follows FHIRPath N1 and the FHIR additions, and is measured with the official HL7 test suites for [R4](https://callis.losol.no/conformance/r4) and [R5](https://callis.losol.no/conformance/r5).
- **Works without a model, better with one.** Plain JSON is navigated by its keys. A model from a `@callis/fhir-*` package adds choice elements, the extensions of primitives, inheritance and checks of element names.
- **Compile once, evaluate many times.** Built for repeated evaluation, such as search parameters, invariants and mappings.
- **Precise values.** Decimals are exact, partial dates and times keep their precision, and quantities respect units.
- **No runtime dependencies.** One ESM build (ES2022) that generates no code at runtime. Node.js 22, 24 and 26 and a production Vite build in Chromium are tested; Deno, Bun and edge workers are not verified.

## Install

```sh
npm install @callis/core
```

Add `@callis/fhir-r4`, `@callis/fhir-r5` or `@callis/fhir-r6` for a FHIR model, and `@callis/ucum` for unit conversion. To `import` them in Node.js, a file has to be an ES module: set `"type": "module"` in `package.json`, which `npm init` may not do, or use the extension `.mjs` or `.mts`.

## Quick start

```ts
import { compile, evaluate } from '@callis/core';

export const patient: Readonly<{ resourceType: string; name: readonly { given: readonly string[] }[] }> = {
  resourceType: 'Patient', name: [{ given: ['Ada', 'Mina'] }],
};
export const given: unknown[] = evaluate(patient, 'Patient.name.given');
export const firstGiven: unknown[] = compile('name.given[0]').evaluate(patient);
```

Results are plain arrays: `['Ada', 'Mina']` and `['Ada']` here, and `[]` when a path finds nothing. Decimals become JavaScript numbers by default, which can lose digits; `decimalOutput: 'string'` gives their exact text. Errors extend `FhirPathError`, with a stable `code` and, where there is one, the place in the expression.

## With a FHIR model

```ts
import { r4 } from '@callis/fhir-r4';

export const weight: Readonly<Record<string, unknown>> = {
  resourceType: 'Observation',
  valueQuantity: { value: 185, unit: 'lbs', system: 'http://unitsofmeasure.org', code: '[lb_av]' },
};
export const weightUnit: unknown[] = evaluate(weight, 'Observation.value.unit', { model: r4 });
```

This gives `['lbs']`: the element is `value[x]` in FHIR, so its name in FHIRPath is `value`. `r5` and `r6` work the same way. R6 is best effort: the provider comes from the draft `6.0.0-snapshot1`, and there is no official R6 test suite. See [FHIR models](https://github.com/losol/callis/blob/main/docs/guide.md#fhir-models).

## Async evaluation and hooks

Functions that need the host, such as `resolve()` and `memberOf()`, call the hooks you supply. `evaluateAsync()` lets them answer with a promise:

```ts
import { evaluateAsync } from '@callis/core';

export const directory: Readonly<Record<string, unknown>> = {
  'Organization/o1': { resourceType: 'Organization', id: 'o1', name: 'Acme' },
};
export const referring: Readonly<{ resourceType: string; managingOrganization: { reference: string } }> = {
  resourceType: 'Patient', managingOrganization: { reference: 'Organization/o1' },
};
export const remoteName: unknown[] = await evaluateAsync(referring, 'managingOrganization.resolve().name', {
  hooks: { resolve: async (reference) => directory[reference] },
});
```

This gives `['Acme']`. The same options take a `signal` to cancel, a fixed clock and limits. See [async evaluation and hooks](https://github.com/losol/callis/blob/main/docs/guide.md#async-evaluation-and-hooks).

## Static analysis and strict mode

`analyze(expression)` reports the problems of an expression without evaluating it: the errors `compile()` throws, with a stable code and a source span, plus warnings. With a model and an `inputType` it also checks the element names. `strict: true` compiles with the strict evaluation of N1 §11.

```ts
import { analyze } from '@callis/core';

export const fractionDiagnostics: readonly unknown[] = analyze('@2020-01-01 + 1.5 days').diagnostics;
export const unknownFunction: readonly unknown[] = analyze('nothing()').diagnostics;
```

The first is one warning, `semantic/fraction-ignored` (the expression adds one day); the second is one error, `semantic/unknown-function`. See [static analysis and strict mode](https://github.com/losol/callis/blob/main/docs/guide.md#static-analysis-and-strict-mode).

## More

- **Functions.** The operators and the standard functions of FHIRPath N1, with the math functions and the FHIR additions: [the complete list](https://github.com/losol/callis/blob/main/docs/guide.md#operators-and-functions). The trial-use additions, such as `aggregate()` and `sort()`, are not available yet, and calling one raises `semantic/unknown-function` ([support and limits](https://github.com/losol/callis/blob/main/docs/guide.md#support-and-limits)).
- **Typed results.** `output: 'typed'` returns `Decimal`, `DateValue`, `DateTimeValue`, `TimeValue`, `Quantity` and nodes with their model type, without loss ([output modes](https://github.com/losol/callis/blob/main/docs/guide.md#output-modes)).
- **Lossless JSON.** `parseJson()` keeps numbers as they are written, so `1.50` stays `1.50` ([lossless JSON input](https://github.com/losol/callis/blob/main/docs/guide.md#lossless-json-input)).
- **Tooling.** `parse()` gives the syntax tree, and `createCompileCache()` makes a cache that `evaluate()` reuses compiled expressions from ([syntax trees and the compile cache](https://github.com/losol/callis/blob/main/docs/guide.md#syntax-trees-and-the-compile-cache)).
- **Examples.** [Scripts to run](https://github.com/losol/callis/blob/main/examples/README.md) for plain JSON, R4, R5, the R6 draft, async hooks and typed output.

## Links

- [Guide](https://github.com/losol/callis/blob/main/docs/guide.md)
- [Playground](https://callis.losol.no/playground/)
- [Architecture](https://github.com/losol/callis/blob/main/docs/architecture.md)
- [Roadmap](https://github.com/losol/callis/blob/main/docs/roadmap.md)
- [Contributing](https://github.com/losol/callis/blob/main/CONTRIBUTING.md)
- [Issues](https://github.com/losol/callis/issues)

## License

[MIT](https://github.com/losol/callis/blob/main/LICENSE)
