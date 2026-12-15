# Using the public API

Callis evaluates FHIRPath on JSON, without a model or with a FHIR R4, R5 or R6 model, synchronously or [asynchronously with host hooks](#async-evaluation-and-hooks). This guide covers the whole public API of `@callis/core`. It follows the main branch, which can be ahead of the latest release; the [changelog](../packages/core/CHANGELOG.md) says what each version added.

| You want to | Read |
| --- | --- |
| Evaluate an expression | [Evaluate or compile](#evaluate-or-compile), [options and results](#options-and-results), [errors](#errors) |
| Know which operators and functions there are | [Operators and functions](#operators-and-functions) |
| Use FHIR types, choice elements and extensions | [FHIR models](#fhir-models) |
| Keep decimals exact and convert units | [Exact Decimal rendering](#exact-decimal-rendering), [lossless JSON input](#lossless-json-input), [units](#units) |
| Get values with their types | [Output modes](#output-modes) |
| Resolve references, use a terminology service, cancel or limit an evaluation | [Async evaluation and hooks](#async-evaluation-and-hooks) |
| Check expressions before they run, or build a tool | [Static analysis and strict mode](#static-analysis-and-strict-mode), [syntax trees and the compile cache](#syntax-trees-and-the-compile-cache) |
| Know what is supported, and what is not yet | [Support and limits](#support-and-limits) |
| Look up an export | [API reference](#api-reference) |

The [examples](../examples/README.md) are complete scripts to run, and the [playground](https://callis.losol.no/playground/) evaluates expressions in your browser. The snippets below are executed by the tests of the repository.

## Evaluate or compile

```ts
import { compile, evaluate } from '@callis/core';

export const patient: Readonly<{ resourceType: string; name: readonly { given: readonly string[] }[] }> = {
  resourceType: 'Patient', name: [{ given: ['Ada', 'Mina'] }],
};
export const given: unknown[] = evaluate(patient, 'Patient.name.given');
export const firstGiven: unknown[] = compile('name.given[0]').evaluate(patient);
```

These return `['Ada', 'Mina']` and `['Ada']`. Every evaluation returns a fresh array. Missing paths, null inputs and empty expressions such as `{}` produce `[]`. Array-valued paths flatten into a collection. JSON property access uses own properties only. A root name such as `Patient` matches the input's own `resourceType`; this is not model-aware validation.

`compile(expression: string | ExpressionNode, options?: CompileOptions)` returns a frozen object with `expression`, its syntax tree `ast`, `evaluate(input: unknown, options?: EvaluateOptions): unknown[]` and `evaluateAsync(input: unknown, options?: EvaluateOptions): Promise<unknown[]>`. It retains no per-evaluation variables or results. `evaluate(input: unknown, expression: string | CompiledExpression, options?: CompileOptions & EvaluateOptions & CacheOptions): unknown[]` compiles a text on each call unless the `cache` option gives it a compile cache, and so does `evaluateAsync()` with the same parameters; a compiled expression takes the evaluation options only ([syntax trees and the compile cache](#syntax-trees-and-the-compile-cache)).

## Options and results

| Option | Where | Meaning |
| --- | --- | --- |
| `units?: UnitSystem` | compile / one-off evaluate | Pure synchronous unit provider; defaults to `minimalUnitSystem`. `ucum` from `@callis/ucum` adds full UCUM conversion ([units](#units)). |
| `model?`, `inputType?`, `lenient?` | compile / one-off evaluate | The FHIR model, the type of the input and the accepted deviations from the specification ([FHIR models](#fhir-models)). |
| `strict?: boolean` | compile / one-off evaluate | Strict evaluation: more expressions are rejected when they are compiled; off by default ([strict mode](#static-analysis-and-strict-mode)). |
| `knownVariables?: readonly string[]` | compile / one-off evaluate | The names of the variables the evaluations supply, so a `%name` that is neither one of them nor an environment variable is reported when the expression is compiled ([static analysis](#static-analysis-and-strict-mode)). |
| `cache?: CompileCache` | one-off evaluate with a text | A cache from `createCompileCache()` that keeps compiled expressions for reuse ([compile cache](#syntax-trees-and-the-compile-cache)). |
| `variables?: Readonly<Record<string, unknown>>` | each evaluation | Own properties keyed by names without `%`. Null and undefined values are defined empty variables; an absent variable raises `eval/undefined-variable`. `context` and `ucum` cannot be redefined; a variable named like a FHIR variable (`resource`, `sct`, …) hides it. |
| `resource?: unknown` | each evaluation | The value of `%resource`, converted like a variable; `null` and `[]` make it empty. By default `%resource` is the input. |
| `rootResource?: unknown` | each evaluation | The value of `%rootResource`, converted like a variable. By default it is `%resource`. `resolve()` looks up contained references (`#id`) in it. |
| `timezoneOffset?: number \| 'local'` | each evaluation | Whole minutes east of UTC within ±840; defaults to UTC. `'local'` reads the host's current offset and is host/time dependent. |
| `output?: 'plain' \| 'typed'` | each evaluation | `'plain'`, the default, gives JSON-friendly values; `'typed'` gives the FHIRPath values themselves ([output modes](#output-modes)). |
| `decimalOutput?: 'number' \| 'string'` | each evaluation | In plain output, Decimal and Quantity magnitude rendering; defaults to potentially lossy JavaScript numbers. Rejected with `output: 'typed'`. |
| `hooks?: EvaluationHooks` | each evaluation | Host functions for `resolve()`, terminology, `conformsTo()`, `htmlChecks()`, `matches()` and `replaceMatches()`, and `trace()` ([async evaluation and hooks](#async-evaluation-and-hooks)). |
| `signal?: CancellationSignal` | each evaluation | Any `AbortSignal`; an aborted one raises `eval/aborted`. |
| `concurrency?: number` | each evaluation | In `evaluateAsync()`, the most hook calls at once for the items of one collection; 8 by default, `Infinity` for no limit. |
| `now?: Date \| (() => Date)` | each evaluation | The time of `now()`, `today()` and `timeOfDay()`; the host's clock by default. |
| `limits?: EvaluationLimits` | each evaluation | `maxRepeatItems` (5,000), `maxCollectionSize` (1,000,000) and `maxStringLength` (10,000,000); beyond any of them, `eval/limit-exceeded`. |

An option that does not exist raises `eval/invalid-argument`, so a misspelled one is never ignored.

```ts
export const variable: unknown[] = compile('%value').evaluate(null, { variables: { value: 'hello' } });
```

By default results are plain values: booleans, strings and Integers are JavaScript primitives; Decimal becomes a number or exact string; Date, DateTime and Time become FHIR strings without `@`; Quantity becomes `{ value, unit, system?, code? }`. UCUM quantities include `system: 'http://unitsofmeasure.org'` and `code`; calendar durations omit them. Input objects come back by reference, without internal navigation/provenance wrappers. Treat returned objects as read-only. The `unknown[]` return type reflects arbitrary input object shapes; `PlainQuantity` describes rendered evaluator quantities. For the values without loss, with their FHIRPath types, use `output: 'typed'` ([output modes](#output-modes)).

## Exact Decimal rendering

```ts
export const exactDecimal: unknown[] = evaluate(null, '9007199254740993.1200', { decimalOutput: 'string' });
export const quantityJson: string = JSON.stringify(evaluate(null, "1.200 'mg'", { decimalOutput: 'string' }));
```

The first result is `['9007199254740993.1200']`; the second preserves `"value":"1.200"`. Set `decimalOutput: 'string'` for display or JSON serialization of exact evaluator Decimals and Quantity magnitudes. The default number conversion intentionally may round digits and removes trailing zeros ([ADR-0012](adr/0012-evaluation-defaults.md)). Plain results do not retain FHIRPath type tags, so a Decimal rendered as text cannot be distinguished from a String by its JavaScript type alone.

This option cannot recover digits already lost through `JSON.parse` or a JavaScript numeric literal. Navigated input numbers remain numbers even when `decimalOutput` is `'string'`; the option renders evaluator Decimal values, not every numeric property recursively. Supply an exact `Decimal` value through a variable when the caller already has one. Arbitrary non-JSON host objects, cyclic objects and BigInts are not promised JSON serialization by this API.

## Errors

```ts
import { FhirPathError } from '@callis/core';

export function expressionError(): string {
  try {
    compile('Patient.');
    return '';
  } catch (error) {
    if (error instanceof FhirPathError) return error.format();
    throw error;
  }
}
```

`compile()` and `evaluate()` throw; `evaluateAsync()` rejects its promise with the same errors. `FhirPathSyntaxError` describes invalid syntax; `FhirPathSemanticError` describes compile-time problems such as unknown functions or wrong arity, with `diagnostics`; `FhirPathEvaluationError` describes evaluation failures. All extend `FhirPathError`, with a stable `code`, human-readable `message`, optional `span` and `expression`, and `format()` for an error panel. A span uses UTF-16 offsets, an exclusive `end`, and 1-based `line` and `column`. Not every error has a source span, for example an invalid option.

Catch `FhirPathError` for expression diagnostics and keep other errors separate. JSON parsing is the caller's responsibility: a `JSON.parse` syntax error is not a FHIRPath error, while `parseJson()` below raises `eval/invalid-json`. Exceptions thrown by input accessors or a custom unit provider propagate; they are not converted to empty results. `UnitSystem` must be pure and synchronous. A thenable returned by one of its methods raises `eval/async-in-sync` rather than leaking a Promise.

The codes are stable, for programs; the messages are for people and may change:

| Code | Raised for |
| --- | --- |
| `syntax/unexpected-token`, `syntax/unexpected-character` | Text that is not a FHIRPath expression |
| `syntax/unterminated-string`, `syntax/unterminated-comment`, `syntax/invalid-escape`, `syntax/invalid-date-literal` | A malformed string, comment or date/time literal |
| `syntax/nesting-limit` | An expression nested more than 1,000 levels deep |
| `semantic/unknown-function`, `semantic/wrong-arity` | A function that does not exist, or a wrong number of arguments |
| `semantic/unknown-element`, `semantic/unknown-type` | An element or input type that the model does not define; as a warning, a type in `is`, `as` or `ofType()` that does not resolve |
| `semantic/type-mismatch`, `semantic/invalid-argument` | An operand, input or argument that can never be accepted, or one that is not a type name where one is needed |
| `semantic/undefined-variable` | A variable that `knownVariables` does not list |
| `semantic/singleton-expected`, `semantic/unordered-collection` | In strict mode, a value that may repeat where one item is needed, or an order-dependent operation on an unordered collection |
| `semantic/fraction-ignored` | As a warning, date/time arithmetic that ignores the fraction of a quantity |
| `eval/singleton-expected` | More than one item where one is needed |
| `eval/type-mismatch` | A value of a type that the operator or function does not take |
| `eval/undefined-variable`, `eval/unknown-type` | A variable the evaluation does not define, or a type that does not resolve |
| `eval/invalid-literal` | A literal with an impossible value, such as `@2020-13-01`, or an Integer outside the 32-bit range |
| `eval/invalid-argument` | An invalid option, hook answer, regular expression, syntax tree or other argument |
| `eval/invalid-json` | Text that `parseJson()` cannot parse |
| `eval/datetime-out-of-range`, `eval/invalid-calendar-unit` | Date/time arithmetic beyond the years 0001 to 9999, or with a unit that is not a time unit it accepts |
| `eval/async-in-sync` | A promise from a hook in `evaluate()`, or from a unit provider, which is always synchronous, also in `evaluateAsync()` |
| `eval/aborted`, `eval/limit-exceeded` | An aborted `signal`, or a passed [limit](#async-evaluation-and-hooks) |

An arithmetic operator without an answer gives an empty result, not an error: a division by zero, a numeric result outside the range of its type, or a sum of quantities whose units do not convert. Date/time arithmetic is the exception: a result before the year 0001 or after 9999, such as `@9999-12-31 + 1 day`, raises `eval/datetime-out-of-range`.

## Lossless JSON input

`JSON.parse` goes through JavaScript numbers, so `1.50` becomes `1.5` and `9.5e2` becomes `950`. FHIRPath can see that difference, and FHIR keeps the precision of decimals. `parseJson(text)` accepts the same JSON as `JSON.parse` and returns ordinary objects, arrays, strings, Booleans and `null`, with every number as a `JsonNumber` that holds its text (`text`, `toInteger()`, `toDecimal()`, `toNumber()`). Evaluation treats it as the Integer or Decimal it denotes: a number written without a fraction or exponent in the 32-bit range is an Integer, anything else a Decimal with the precision of the text.

```ts
import { parseJson } from '@callis/core';

export const lossless: unknown[] = evaluate(parseJson('{"value": 1.50}'), 'value', {
  decimalOutput: 'string',
});
```

This gives `['1.50']`; without `decimalOutput: 'string'`, `[1.5]`. A result that is an object keeps its `JsonNumber` values; `JSON.stringify()` writes them as numbers, and `String(number)` gives the text. Invalid text raises `eval/invalid-json` with the offset of the problem. Parsing is not limited by the call stack. A `__proto__` key becomes an own property, as with `JSON.parse`.

## Units

A Quantity is an exact Decimal with a unit: a UCUM unit in quotes, such as `5 'mg'`, or a calendar duration, such as `2 weeks`. The built-in unit system, `minimalUnitSystem`, relates identical units, calendar durations and the UCUM time units, which needs no table. For every other conversion, pass `ucum` from [`@callis/ucum`](../packages/ucum/README.md):

```ts
import { ucum } from '@callis/ucum';

export const sameMass: unknown[] = evaluate(null, "1 'kg' = 1000 'g'", { units: ucum });
export const unrelatedUnits: unknown[] = evaluate(null, "1 'kg' = 1000 'g'");
export const twoWeeks: unknown[] = evaluate(null, '2 weeks = 14 days');
```

These give `[true]`, `[]` and `[true]`: units that the unit system cannot relate make `=`, the comparisons and `+` empty, and `~` false. With `ucum`, `*` and `/` combine units too, such as `'cm'` and `'cm'` into `'cm2'`. With a [FHIR model](#fhir-models), a FHIR `Quantity` with a UCUM code takes part like a literal. The units `year` and `'a'`, and `month` and `'mo'`, are only equivalent (`~`), never equal, because a calendar year varies in length, and date/time arithmetic only takes the calendar durations for them. A host can also implement `UnitSystem` itself.

## Static analysis and strict mode

`analyze(expression: string | ExpressionNode, options?: CompileOptions): AnalysisResult` reports the problems of an expression without compiling it, for editors and other tooling. `diagnostics` lists them in source order, each with a `severity`, a stable `code`, a `message` for people, a `span` where the expression has one, and sometimes a `hint` with a suggested rewrite. An error is what `compile()` and `evaluate()` throw as `FhirPathSemanticError`, with the same list in its `diagnostics`; a syntax error is a diagnostic with its `syntax/…` code. A warning leaves the expression valid.

```ts
import { analyze } from '@callis/core';

export const fractionDiagnostics: readonly unknown[] = analyze('@2020-01-01 + 1.5 days').diagnostics;
export const unknownFunction: readonly unknown[] = analyze('nothing()').diagnostics;
```

The first gives one warning, `semantic/fraction-ignored`: date/time arithmetic ignores the fraction of `1.5 days`, so the expression adds one day, as [FHIRPath 3.0.0](https://hl7.org/fhirpath/STU3/#datetime-arithmetic) says and as before. The second gives one error, `semantic/unknown-function`. Analysis knows the types of literals, operators and functions, and reports what can never work: an operator whose operands it never accepts (`1 + 'a'`) is a warning, because evaluation raises `eval/type-mismatch` there; an input or argument of a type a function never accepts (`'a'.abs()`, `skip('1')`) is an error; a type that does not resolve in `is`, `as` or `ofType()` is a warning, and evaluation raises `eval/unknown-type` as before. Without a model it knows nothing about the elements of the input, so `name.given1` reports nothing; with the `model` and `inputType` options it also checks the elements ([FHIR models](#fhir-models)).

`strict: true`, a compile option, is the strict evaluation of [N1 §11](https://hl7.org/fhirpath/N1/#type-safety-and-strict-evaluation): analysis also rejects a value that may repeat where an operator or function takes a single item, equality between a single item and a collection, a value that is not a Boolean where one is expected, the operator warnings above, and `first()`, `last()`, `tail()`, `skip()`, `take()` or the indexer on `children()` or `descendants()`, whose order is undefined. It changes what compiles, never what an expression evaluates to, and a warning stays a warning.

```ts
import { compile, evaluate, FhirPathError } from '@callis/core';

export const addedDay: unknown[] = evaluate(null, '@2020-01-01 + 1.5 days', { strict: true });

/** The code of the error that strict mode raises, or '' when the expression compiles. */
export function strictCode(expression: string): string {
  try {
    compile(expression, { strict: true });
    return '';
  } catch (error) {
    if (error instanceof FhirPathError) return error.code;
    throw error;
  }
}
```

`addedDay` is `['2020-01-02']`. `strictCode('(1 | 2) < 3')` is `semantic/singleton-expected`, `strictCode('children().first()')` is `semantic/unordered-collection`, and `strictCode('name.given < 3')` is `''`: without a model, how many items `name.given` has is unknown, and strict mode never guesses.

Variables get their values when the expression is evaluated, so by default a misspelled `%name` is found only when the evaluation reaches it, as `eval/undefined-variable` ([N1 §9](https://hl7.org/fhirpath/N1/#environment-variables)). The `knownVariables` compile option names the variables the evaluations supply, and analysis then reports any other one as `semantic/undefined-variable` when the expression is compiled:

```ts
/** The code of the error for a variable that is not known, or '' when the expression compiles. */
export function variableCode(expression: string): string {
  try {
    compile(expression, { knownVariables: ['limit'] });
    return '';
  } catch (error) {
    if (error instanceof FhirPathError) return error.code;
    throw error;
  }
}
```

`variableCode('%limit < 3 and %resource.active')` is `''`, and `variableCode('%limt < 3')` is `semantic/undefined-variable`. The variables that every evaluation defines are always known and need not be listed: `%context`, `%ucum`, `%resource`, `%rootResource`, `%sct`, `%loinc`, `` %`vs-[name]` `` and `` %`ext-[name]` ``. An empty list allows only those. The option checks the expression, not the evaluations: a listed variable that an evaluation leaves out still raises `eval/undefined-variable` there.

## FHIR models

Without a model, Callis navigates JSON by its keys. With one, navigation is type-directed, as the [FHIR use of FHIRPath](https://hl7.org/fhir/R5/fhirpath.html#types) requires: a choice element is reached by its name without the type suffix (`Patient.deceased`, not `deceasedBoolean`), a FHIR primitive keeps the extensions in its `_name` object, FHIR primitives compare as System values, and `is`, `as` and `ofType()` know the model's types and their inheritance. Pass the model as a compile option: `r4` from `@callis/fhir-r4`, `r5` from `@callis/fhir-r5` or `r6` from `@callis/fhir-r6`. Each package takes `@callis/core` as a peer dependency.

```ts
import { analyze, evaluate } from '@callis/core';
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
export const elementDiagnostics: readonly unknown[] = analyze('name.given1', {
  model: r4,
  inputType: 'Patient',
}).diagnostics;
```

These give `[false]` (`[]` without the model, since the JSON key is `deceasedBoolean`), `['1974-12-25T14:35:45-05:00']`, and one error, `semantic/unknown-element`, which `compile()` and `evaluate()` throw as `FhirPathSemanticError`.

| Option | Where | Meaning |
| --- | --- | --- |
| `model?: ModelProvider` | compile / analyze / one-off evaluate | The data model. Any object that implements `ModelProvider` works; its `namespace` must not be empty or `System`, which would hide the System types. |
| `inputType?: string \| readonly string[]` | compile / analyze / one-off evaluate | The type of the input by its name in the model, such as `'Patient'`, or the types it may have, for analysis, and with one name for the evaluation of an input that does not say its type. Needs `model` and at least one name. |
| `lenient?: { choiceSuffix?: boolean }` | compile / analyze / one-off evaluate | Compatibility relaxations; none by default, and none has an effect without `model`. |

With `inputType`, analysis reports when the expression is compiled: an element the type does not have (`name.given1`), a leading type name that does not match (`Encounter.status` on a Patient), and a choice element written with its type suffix, with the hint `value.ofType(Quantity)`. A name the model does not define, such as `'DeviceAlert'` in R4, is a `semantic/unknown-type` error. With several types, an element is reported only when none of them has it. In strict mode, the model also tells analysis which elements may repeat, so `Patient.name.given = 'Peter'` is `semantic/singleton-expected`. Without `inputType`, analysis checks what the expression itself makes known, such as the elements after a leading `Patient`.

Evaluation uses `inputType` too, so it agrees with analysis. With one type name, an input that does not say its type is evaluated as a value of that type: an object without its own `resourceType`, such as a data type on its own, when the name is a resource, complex or backbone type, and a JSON string, number or boolean when it is a primitive type. Its FHIR primitives, choice elements and extensions are then found as in a resource, and `is`, `as` and `ofType()` see the type, as for an invariant on a data type:

```ts
import { evaluate } from '@callis/core';
import { r4 } from '@callis/fhir-r4';

export const validity: Readonly<Record<string, unknown>> = {
  start: '2020-01-01',
  _start: { extension: [{ url: 'https://example.org/precision', valueString: 'day' }] },
};
export const startsLater: unknown[] = evaluate(validity, 'start > @2019', {
  model: r4,
  inputType: 'Period',
});
export const startExtension: unknown[] = evaluate(validity, 'start.extension.url', {
  model: r4,
  inputType: 'Period',
});
```

These give `[true]` and `['https://example.org/precision']`. Without `inputType` the object is untyped JSON: `start` is a String, so the comparison raises `eval/type-mismatch`, and its `_start` extensions are not found. Each item of an array input is typed the same way. An input that says its own type keeps it: a resource is typed by its `resourceType`, even when `inputType` names another type. Analysis never sees the input, so that conflict is not reported; with `inputType: 'Patient'`, an Observation is still evaluated as an Observation. With several type names the input stays untyped. Resources are still recognized by their own `resourceType` where FHIR needs a resource: for `%resource`, `%rootResource` and `resolve()`, and in what host hooks receive ([spec notes](spec-notes.md#the-input-type-at-evaluation)).

Choice elements follow the specification by default ([ADR-0012](adr/0012-evaluation-defaults.md)): `Observation.valueQuantity` is a semantic error where analysis knows the type and empty where it does not, and the specification's form is `Observation.value.ofType(Quantity)`. `lenient: { choiceSuffix: true }` accepts the suffixed name, as other engines do. Any other key in `lenient` raises `eval/invalid-argument`.

```ts
import { evaluate } from '@callis/core';
import { r4 } from '@callis/fhir-r4';
import { r6 } from '@callis/fhir-r6';

export const weight: Readonly<Record<string, unknown>> = {
  resourceType: 'Observation',
  valueQuantity: { value: 185, unit: 'lbs', system: 'http://unitsofmeasure.org', code: '[lb_av]' },
};
export const weightUnit: unknown[] = evaluate(weight, 'Observation.value.unit', { model: r4 });
export const suffixedUnit: unknown[] = evaluate(weight, 'Observation.valueQuantity.unit', {
  model: r4,
  lenient: { choiceSuffix: true },
});
export const alertLabel: unknown[] = evaluate(
  { resourceType: 'DeviceAlert', label: 'SpO2 low' },
  'label',
  { model: r6, inputType: 'DeviceAlert' },
);
```

These give `['lbs']` twice, and `['SpO2 low']`. Results stay plain: a FHIR primitive comes out as its JSON value, and one that has only extensions as its `_name` object.

**Versions.** The engine has no version-specific code; R4, R5 and R6 differ only in the providers' data. `Observation.triggeredBy`, for example, is new in R5:

```ts
import { r5 } from '@callis/fhir-r5';

export const triggeredBy: string[][] = [r4, r5, r6].map((model) =>
  analyze('triggeredBy.type', { model, inputType: 'Observation' }).diagnostics.map(({ code }) => code),
);
```

This gives `[['semantic/unknown-element'], [], []]`. R4 (4.0.1) and R5 (5.0.0) are measured with the HL7 test suites ([R4 report](https://callis.losol.no/conformance/r4), [R5 report](https://callis.losol.no/conformance/r5)). R6 is best effort: `r6` is built from the draft [`6.0.0-snapshot1`](https://hl7.org/fhir/6.0.0-snapshot1/fhirpath.html), not final R6, and the engine's own tests evaluate with it. There is no official R6 FHIRPath suite, so there is no R6 conformance result. Known gaps of R6 in Callis: the Type Factory (`%factory`), General Service API (`%server`) and Terminology Service API (`%terminologies`), which the draft moved to an HL7 incubator guide and which wait for that guide to be published ([T0032](tasks/T0032-fhir-phase2.md) adds the R4 and R5 ones), and the new `weight()` function, which waits for final R6; `%profile` can be passed as a variable. The [roadmap](roadmap.md#fhir-versions) lists every difference between the draft and R5 and how each is handled.

A provider is immutable metadata, not a FHIR validator and not a set of resource classes. Tools can read it directly: `getType(name)` gives a type, and `getElement(type, name)` one of its elements, with the types it may have.

## Async evaluation and hooks

Some functions need the host. `resolve()` asks it for a reference that is not in the data, `memberOf()`, `subsumes()` and `subsumedBy()` ask a terminology provider, `conformsTo()` a profile validator, `htmlChecks()` a narrative checker, and `trace()` sends its output to it. The host supplies these as hooks with the `hooks` evaluation option; without its hook, a function gives empty, and `trace()` only returns its input. A `regex` hook replaces JavaScript's backtracking `RegExp` in `matches()` and `replaceMatches()` with an engine of the host's choice, such as one without catastrophic backtracking.

| Hook | Backs | Answers |
| --- | --- | --- |
| `resolve(reference, context)` | `resolve()`, for a reference that is not in the data | The resource as JSON |
| `terminology.memberOf(coded, valueSet, context)` | `memberOf()` | Whether the code is in the value set |
| `terminology.subsumes(a, b, context)` | `subsumes()`, `subsumedBy()` | `'equivalent'`, `'subsumes'`, `'subsumed-by'` or `'not-subsumed'` |
| `conformsTo(value, profile, context)` | `conformsTo()` | Whether the value conforms to the profile |
| `htmlChecks(html, context)` | `htmlChecks()` | Whether the narrative follows FHIR's rules |
| `regex(pattern, flags)` | `matches()`, `replaceMatches()` | A matcher with `test()` and `matchAll()`; always synchronous |
| `trace(event)` | `trace()` | Nothing; it receives the name and the values |

`evaluateAsync()` and `CompiledExpression.evaluateAsync()` take the options of `evaluate()` and return a promise, so a hook may answer with one, for example from `fetch()`:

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

This gives `['Acme']`. `resolve()` looks in the data first, for contained resources and Bundle entries, and asks the hook only for the rest; the resource the hook returns is typed by the `model` like the input, so a hook needs no version-specific code for R4, R5 or R6. Every hook gets the evaluation's `signal` in its context, to pass on to `fetch()`. The hook calls for the items of one collection run at the same time, at most `concurrency` of them (8 by default), and the results keep the order of the items. Every error rejects the promise, a syntax error or an invalid option too; `evaluateAsync()` never throws.

`evaluate()` takes the same hooks when they answer synchronously; a promise, or any other thenable, from a hook raises `eval/async-in-sync` there:

```ts
export const traced: string[] = [];
export const married: unknown[] = evaluate({ code: 'M' }, "code.trace('code').memberOf('http://example.org/vs')", {
  hooks: {
    terminology: { memberOf: (coded) => coded.codings.some((coding) => coding.code === 'M') },
    trace: (event) => {
      traced.push(event.name);
    },
  },
});
```

This gives `[true]`, and `traced` is `['code']`. A hook answers `undefined` when it cannot tell, which makes the function empty; an error it throws ends the evaluation with that error, so a host that follows the R4 text, where an unknown value set or profile is an error, throws. An answer of the wrong type raises `eval/invalid-argument`, and so does a name in `hooks` that is not a hook, so a misspelled hook is never ignored. The [spec notes](spec-notes.md#hook-backed-functions-errors-and-empty-results) give the details.

**Cancellation, the clock and limits.** An aborted `signal`, any `AbortSignal`, stops an evaluation with `eval/aborted` and the signal's `reason` as the error's `cause`: before it starts, before each hook call and after each hook result it waited for. `now` fixes the time of `now()`, `today()` and `timeOfDay()`, for repeatable results. `limits` bounds the work of one evaluation: `maxRepeatItems` is the most items one `repeat()` call may produce (5,000 by default), `maxCollectionSize` the most items of any collection the evaluation builds (1,000,000 by default), checked as the items are made by a navigation step, `children()`, `descendants()`, `repeat()`, `select()`, `trace()`, `resolve()`, `|`, `union()`, `combine()` and `toChars()`, so the rest is never made. `maxStringLength` is the most UTF-16 code units (JavaScript's `length`) of any String the evaluation builds (10,000,000 by default), checked before `&`, `+`, `replace()`, `replaceMatches()`, `upper()`, `lower()` and `toString()` build it. Beyond any of them, `evaluate()` and `evaluateAsync()` raise `eval/limit-exceeded`. That also stops `descendants()` on a JavaScript object graph with a cycle, which JSON cannot express; the input and the variables themselves are not counted.

```ts
export const fixedDay: unknown[] = evaluate(null, 'today()', { now: new Date('2026-01-02T12:00:00Z') });
export async function cancelledCode(): Promise<string> {
  const controller = new AbortController();
  const pending = evaluateAsync(referring, 'managingOrganization.resolve()', {
    hooks: { resolve: async (reference) => directory[reference] },
    signal: controller.signal,
  });
  controller.abort();
  try {
    await pending;
    return '';
  } catch (error) {
    if (error instanceof FhirPathError) return error.code;
    throw error;
  }
}
export function limitCode(): string {
  try {
    evaluate(null, '(1 | 2 | 3).combine(4 | 5)', { limits: { maxCollectionSize: 4 } });
    return '';
  } catch (error) {
    if (error instanceof FhirPathError) return error.code;
    throw error;
  }
}
```

These give `['2026-01-02']`, `'eval/aborted'` and `'eval/limit-exceeded'`: the hook call has started when the signal is aborted, and the evaluation stops when its answer arrives.

## Output modes

Plain output, the default, is for JSON and display. `output: 'typed'` returns the FHIRPath values themselves, without loss, typed as `FhirPathValue[]` ([T0038d](tasks/T0038d-public-typed-output.md)):

| FHIRPath value | Typed output |
| --- | --- |
| `Boolean`, `String` | `boolean`, `string` |
| `Integer`, computed by the expression | `number` |
| `Decimal` | `Decimal`, exact, with its scale |
| `Date`, `DateTime`, `Time` | `DateValue`, `DateTimeValue`, `TimeValue`, with their precision and offset |
| `Quantity` | `Quantity`, a `Decimal` value and a unit |
| JSON data from the input or a variable | a node (`FhirPathNode`), with its model type |

```ts
import {
  DateTimeValue,
  DateValue,
  Decimal,
  evaluate,
  type FhirPathValue,
  isFhirPathNode,
  Quantity,
  TimeValue,
} from '@callis/core';
import { r4 } from '@callis/fhir-r4';

export const exact: FhirPathValue[] = evaluate(null, "1.50 | @2020-02 | 3 'mg'", {
  output: 'typed',
});
export const weighed: FhirPathValue[] = evaluate(weight, 'Observation.value', {
  model: r4,
  output: 'typed',
});

/** The FHIRPath type of a typed value, such as `System.Decimal` or `FHIR.Quantity`. */
export function typeName(value: FhirPathValue): string {
  if (isFhirPathNode(value)) {
    return value.type === undefined ? 'untyped' : `${value.type.namespace}.${value.type.name}`;
  }
  if (typeof value === 'boolean') return 'System.Boolean';
  if (typeof value === 'string') return 'System.String';
  if (typeof value === 'number') return 'System.Integer';
  if (typeof value === 'bigint') return 'System.Long';
  if (value instanceof Decimal) return 'System.Decimal';
  if (value instanceof DateValue) return 'System.Date';
  if (value instanceof DateTimeValue) return 'System.DateTime';
  if (value instanceof TimeValue) return 'System.Time';
  if (value instanceof Quantity) return 'System.Quantity';
  return 'unknown'; // a kind that a later version adds
}
```

`exact.map(typeName)` is `['System.Decimal', 'System.Date', 'System.Quantity']`, and `String(exact[0])` is `'1.50'`: the Decimal keeps its trailing zero, the Date its month precision. `weighed.map(typeName)` is `['FHIR.Quantity']`. Tell the values apart with `isFhirPathNode()`, `typeof` and `instanceof`, as `typeName()` does, and keep a branch for a kind you do not know: later versions may add one, such as the type information that the STU function `type()` returns ([T0031](tasks/T0031-stu-reflection.md)).

A node is a piece of the input: a resource, a complex value or a FHIR primitive. Its `value` is the JSON it holds, by reference, `type` its model type (`undefined` without a model), `name` the element it was reached by, and `primitiveElement` the `_name` object of a FHIR primitive, with its extensions. `systemValue()` gives the System value it converts to: `weighed[0].systemValue()` is the `Quantity` 185 `'[lb_av]'`, a FHIR `date` gives a `DateValue`, and a resource or complex value is the node itself. A primitive that has only extensions is a node whose `value` and `systemValue()` are `undefined`; plain output gives its `_name` object instead. JSON data stays a node even when it is a primitive, so it keeps its model type and extensions.

Typed values can be passed back. Nodes are frozen, together with the nodes they were reached through. A node given as the input of another evaluation, or as its `resource` option, keeps the resource it came from for `%resource` and `%rootResource`; as the input or a variable, `resolve()` still finds the resources contained where it came from. A node keeps the model type it was given, so pass it to an evaluation with the same `model`. A `Decimal`, date, time or `Quantity` is used as it is, and comes back as itself. The classes are exported, so a host can also make such values for variables (`DateValue.create({ year: 2020, month: 2 })`, `new Quantity(decimal, 'mg')`); their constructors and factories only make valid values.

Typed values are not all JSON: a `Decimal`, and so a `Quantity`, holds a `bigint`, which `JSON.stringify()` rejects, and a node is not its JSON. Use plain output with `decimalOutput: 'string'` for exact JSON. `decimalOutput` applies to plain output only and raises `eval/invalid-argument` together with `output: 'typed'`. The values the `trace` hook gets follow the `output` option. `evaluateAsync()` and both methods of a compiled expression take the option too, and their TypeScript return type follows it.

## Syntax trees and the compile cache

`parse(expression, options?)` gives the syntax tree of an expression, for tools such as editors, linters and query builders ([T0038c](tasks/T0038c-public-parser-cache.md)). Its nodes (`ExpressionNode`) are told apart by `kind`, and each has a `span` with the UTF-16 offsets of its source text. The tree is syntax only: names are not resolved and literal values not built, so `parse()` raises only syntax errors. It is frozen, and `analyze()` and `compile()` take it in place of the text, so the text is not parsed again. `compile(parse(text))` evaluates and fails as `compile(text)` does, with the same `expression` and the same error locations, and a compiled expression keeps its tree as `ast`.

```ts
import { compile, type ExpressionNode, parse } from '@callis/core';

export const tree: ExpressionNode = parse("name.where(given[0] = 'Ada').given");
export const fromTree: unknown[] = compile(tree).evaluate(patient);

/** The names of the %variables an expression reads, walked without recursion. */
export function variablesOf(root: ExpressionNode): string[] {
  const names = new Set<string>();
  const pending: ExpressionNode[] = [root];
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    switch (node.kind) {
      case 'Variable':
        names.add(node.name);
        break;
      case 'Member':
        pending.push(node.target);
        break;
      case 'FunctionCall':
        if (node.target !== null) pending.push(node.target);
        for (const arg of node.args) pending.push(arg);
        break;
      case 'Indexer':
        pending.push(node.target, node.index);
        break;
      case 'Binary':
        pending.push(node.left, node.right);
        break;
      case 'Unary':
      case 'TypeOperation':
        pending.push(node.operand);
        break;
      case 'This':
      case 'Index':
      case 'Total':
        if (node.target !== null) pending.push(node.target);
        break;
      default:
        break; // a literal, a name, or a kind that a later version adds
    }
  }
  return [...names].sort();
}
```

`fromTree` is `['Ada', 'Mina']`, and `variablesOf(parse('%limit < value and %resource.id = %id'))` is `['id', 'limit', 'resource']`, the names a host may pass as `knownVariables`. The shape of the tree is not frozen before 1.0, and later versions may add node kinds, such as the Long literals of FHIRPath 3.0.0, so code that walks a tree keeps a branch for a kind it does not know, as `variablesOf()` does. A tree is at most 1,000 levels deep, `maxDepth` levels if that option is lower: each parenthesized group and each step of a chain such as `a.b.c`, `a[0][0]` or `a and b and c` is a level, and a longer chain raises `syntax/nesting-limit`. Walk a tree without recursion, as `variablesOf()` does: a small call stack, as in some browsers and workers, can run out within 1,000 levels ([#244](https://github.com/losol/callis/issues/244)).

A tree can also be built by hand, or changed by copying the nodes on the path to the change. `compile()` and `analyze()` check such a tree before they use it and copy it, so a later change to it does not reach the compiled expression: it must have the node shape of `ExpressionNode`, with own properties only and no others, each node an object of its own, so copy a sub-tree to use it twice, with `structuredClone()` for example; a literal's `raw` text must be that literal, and the tree no deeper than 1,000 levels. Anything else raises `eval/invalid-argument`, and a deeper tree `syntax/nesting-limit`, before anything walks it recursively. The text of such a tree is unknown, so its compiled expression's `expression` is empty and its errors give the offsets of its spans, on line 1:

```ts
import { type CompiledExpression } from '@callis/core';

export const handMade: CompiledExpression = compile({
  kind: 'Member',
  target: { kind: 'Identifier', name: 'name', delimited: false, span: { start: 0, end: 4 } },
  name: 'given',
  delimited: false,
  span: { start: 0, end: 10 },
});
```

`handMade.evaluate(patient)` is `['Ada', 'Mina']`. `evaluate()` and `evaluateAsync()` take a compiled expression in place of the text, with the evaluation options; a compile option or `cache` with it raises `eval/invalid-argument`, since the expression is compiled already.

**The compile cache.** `evaluate()` and `evaluateAsync()` compile a text on each call. A host that evaluates the same expressions again and again makes a compile cache with `createCompileCache()` and passes it as the `cache` option; the calls then compile each text once for each set of compile options, and reuse the compiled expression while the cache keeps it:

```ts
import { type CompileCache, createCompileCache } from '@callis/core';

export const cache: CompileCache = createCompileCache({ maxSize: 500 });
export const cachedGiven: unknown[] = evaluate(patient, 'name.given', { cache });
export const cachedAgain: unknown[] = evaluate(referring, 'name.given', { cache });
```

These give `['Ada', 'Mina']` and `[]`, and `cache.size` is `1`: the second call reused the expression the first compiled. A compiled expression is reused only with the same text and compile options: the same `model` and `units` objects, by identity, and the same `strict`, `inputType`, `lenient` and `knownVariables` values. The evaluation options play no part, so options built for each call, with their own `variables`, still share the cache. An expression that fails to compile is not kept. A cache keeps at most `maxSize` compiled expressions, 1,000 by default, and forgets the least recently used one first; `maxSize: 0` turns it off, and `cache.clear()` empties it, for example to release a model that is no longer used. There is no cache by default, so the host decides how long compiled expressions, and the models they refer to, stay in memory; one cache can serve overlapping `evaluateAsync()` calls.

## Operators and functions

Callis has the operators and functions of the normative [FHIRPath N1](https://hl7.org/fhirpath/N1/) specification, its math functions and the [FHIR additions](https://hl7.org/fhir/R5/fhirpath.html#functions). They are available without a model and with one, in `evaluate()` and `evaluateAsync()`. A function that is not listed here raises `semantic/unknown-function`; what is planned is under [support and limits](#support-and-limits).

| Operators | |
| --- | --- |
| `+` `-` `*` `/` `div` `mod` | Exact arithmetic. `+` also joins two Strings, and `+` and `-` move a date or time by a duration (`@2026-01-31 + 1 month`). |
| `&` | Joins Strings, with an empty operand as `''`. |
| `=` `!=` `~` `!~` | Equality and equivalence. `=` is empty when the answer is not known, as for `@2020 = @2020-01`. |
| `<` `<=` `>` `>=` | Order of numbers, Strings, dates, times and quantities. |
| `\|` `in` `contains` | Union without duplicates, and membership. |
| `and` `or` `xor` `implies` | Boolean logic with three values: true, false and empty. |
| `is` `as` | Type test and cast. |

| Group | Functions |
| --- | --- |
| [Filtering and projection](#filtering-and-projection) | `where()`, `select()`, `repeat()`, `ofType()` |
| [Existence](#existence) | `empty()`, `exists()`, `count()`, `all()`, `allTrue()`, `anyTrue()`, `allFalse()`, `anyFalse()`, `subsetOf()`, `supersetOf()`, `distinct()`, `isDistinct()` |
| [Subsetting and combining](#subsetting-and-combining) | `first()`, `last()`, `single()`, `tail()`, `skip()`, `take()`, `intersect()`, `exclude()`, `union()`, `combine()` |
| [Math](#math) | `abs()`, `ceiling()`, `exp()`, `floor()`, `ln()`, `log()`, `power()`, `round()`, `sqrt()`, `truncate()` |
| [Strings](#strings) | `indexOf()`, `substring()`, `startsWith()`, `endsWith()`, `contains()`, `upper()`, `lower()`, `replace()`, `matches()`, `replaceMatches()`, `length()`, `toChars()` |
| [Conversion](#conversion) | `iif()`, `toBoolean()`, `toInteger()`, `toDecimal()`, `toDate()`, `toDateTime()`, `toTime()`, `toString()`, `toQuantity()`, `convertsToBoolean()`, `convertsToInteger()`, `convertsToDecimal()`, `convertsToDate()`, `convertsToDateTime()`, `convertsToTime()`, `convertsToString()`, `convertsToQuantity()` |
| [Tree, clock and tracing](#tree-clock-and-tracing) | `children()`, `descendants()`, `now()`, `today()`, `timeOfDay()`, `trace()` |
| Logic and types | `not()`, `is()`, `as()` |
| [FHIR](#fhir-functions-and-variables) | `extension()`, `hasValue()`, `getValue()`, `resolve()`, `memberOf()`, `subsumes()`, `subsumedBy()`, `conformsTo()`, `htmlChecks()` |

Two errors are common to most of them. More than one item where one is needed raises `eval/singleton-expected`. A value of the wrong type raises `eval/type-mismatch`, or `semantic/type-mismatch` already when the expression is compiled, if its type is known then: `'a'.abs()` does not compile.

### Filtering and projection

`where(criteria)` keeps the items for which the criterion is true. It preserves their order, duplicates and object identity. The criterion is evaluated for each item, with the item as `$this` and its zero-based position as `$index`; nested filters have their own. A criterion follows FHIRPath's singleton rule: a single item that is not a Boolean counts as true, including `0` and `''`, which is not JavaScript truthiness; empty counts as false, and more than one item raises `eval/singleton-expected`.

```ts
export const filteredGiven: unknown[] = evaluate(patient, "name.where(given[0] = 'Ada').given");
```

`select(projection)` evaluates the projection for each item, with the item as `$this` and its position as `$index`, and lists the results in order. `repeat(projection)` applies the projection to the input, then to every new item it gives, until no new item comes; an item is new unless it equals (`=`) one already found or is the same element. It walks nested data such as `Questionnaire.item` breadth first, and stops a projection that keeps making new values, such as `'x'.repeat($this & 'x')`, with `eval/limit-exceeded` after 5,000 items. `ofType(type)` keeps the items of a type. Without a model, a resource name such as `Patient` keeps the objects whose own `resourceType` is that name, and a qualified name that does not resolve, such as `FHIR.Patient`, raises `eval/unknown-type`.

```ts
export const questionnaire: Readonly<{
  resourceType: string;
  item: readonly { linkId: string; item?: readonly { linkId: string }[] }[];
}> = {
  resourceType: 'Questionnaire',
  item: [{ linkId: '1', item: [{ linkId: '1.1' }, { linkId: '1.2' }] }, { linkId: '2' }],
};
export const firstGivenPerName: unknown[] = evaluate(patient, 'name.select(given.first())');
export const linkIds: unknown[] = evaluate(questionnaire, 'Questionnaire.repeat(item).linkId');
export const onlyPatients: unknown[] = compile('ofType(Patient)').evaluate([patient, questionnaire]);
```

These give `['Ada']`, `['1', '2', '1.1', '1.2']` and the patient.

### Existence

`exists()` tells whether the input has any items, and `count()` how many, duplicates included; for empty input they give `[false]` and `[0]`. `exists(criteria)` takes the same criteria as `where()` and stops at the first item that matches, so later items are not evaluated.

```ts
export const numberOfNames: unknown[] = evaluate(patient, 'name.count()');
export const hasAda: unknown[] = compile("name.exists(given[0] = 'Ada')").evaluate(patient);
export const filteredNameCount: unknown[] = evaluate(patient, "name.where(given[0] = 'Ada').count()");
```

`empty()` is the opposite of `exists()`. `all(criteria)` is true when the criterion matches every item, under the same rules as `exists(criteria)`: it stops at the first item that does not match, and empty input gives true. `allTrue()`, `anyTrue()`, `allFalse()` and `anyFalse()` take a collection of Booleans; any other item raises `eval/type-mismatch`. For empty input, `allTrue()` and `allFalse()` give true, and `anyTrue()` and `anyFalse()` false.

```ts
export const noNames: unknown[] = evaluate(patient, 'name.empty()');
export const allGiven: unknown[] = compile('name.all(given.exists())').evaluate(patient);
export const someFalse: unknown[] = evaluate(null, 'true.combine(false).anyFalse()');
```

`subsetOf(other)` is true when every input item is in `other`, and `supersetOf(other)` when every item of `other` is in the input. Membership uses `=`, as `intersect()` does: an item whose equality is undetermined is not a member. `distinct()` leaves out repeated items, keeping the last of equal ones in input order, and `isDistinct()` tells whether nothing repeats. Items repeat only when `=` is true, as for membership: values that cannot be compared, such as `@2020` and `@2020-01-01`, are distinct, as FHIRPath 3.0.0 says (the HL7 tests expect empty there), and an element that holds only extensions is never equal to another item.

```ts
export const knownGiven: unknown[] = evaluate(patient, "name.given.subsetOf('Ada' | 'Mina' | 'Grace')");
export const uniqueGiven: unknown[] = evaluate(patient, "name.given.combine('Ada').distinct()");
export const givenDistinct: unknown[] = compile('name.given.isDistinct()').evaluate(patient);
```

### Subsetting and combining

`first()` returns the first item in input order. `single()` returns the item only when there is at most one; multiple items raise `eval/singleton-expected`, including duplicate items. Both return empty for empty input and preserve the selected input object and its provenance.

```ts
export const selectedGiven: unknown[] = evaluate(patient, 'name.given.first()');
export const onlyName: unknown[] = compile('name.single()').evaluate(patient);
```

`last()` returns the last item and `tail()` all items but the first. `skip(num)` leaves out the first `num` items and `take(num)` keeps them, both in input order: a `num` of zero or less gives the input from `skip()` and empty from `take()`, and an empty `num` gives empty from both. `num` is a single Integer; more than one item raises `eval/singleton-expected` and any other type `eval/type-mismatch`.

```ts
export const lastGiven: unknown[] = evaluate(patient, 'name.given.last()');
export const laterGiven: unknown[] = evaluate(patient, 'name.given.skip(1)');
export const firstTwoGiven: unknown[] = evaluate(patient, 'name.given.take(2)');
```

`intersect(other)`, `exclude(other)`, `union(other)` and `combine(other)` compare items with `=`. `intersect()` lists each shared item once, `exclude()` keeps the other items and their duplicates, `union()` is the `|` operator and merges without duplicates, and `combine()` appends `other` and keeps duplicates. Items whose equality is undetermined, such as dates of different precision, are not equal. Every function returns the input items themselves, with their object identity and provenance, in a fixed order: the input first, then the new items of `other`.

```ts
export const withoutAda: unknown[] = evaluate(patient, "name.given.exclude('Ada')");
export const withGrace: unknown[] = compile("name.given.union('Grace')").evaluate(patient);
export const adaTwice: unknown[] = evaluate(patient, "name.given.take(1).combine('Ada')");
```

### Math

The math functions take one number: empty input gives empty, more than one item raises `eval/singleton-expected`, and a value that is not a number `eval/type-mismatch`. `ceiling()`, `floor()` and `truncate()` give an Integer, `round([precision])` a Decimal with at most `precision` decimals (0 by default), and `abs()` the type of its input. `sqrt()`, `exp()`, `ln()`, `log(base)` and `power(exponent)` give a Decimal. `abs()`, `ceiling()`, `floor()`, `round()` and `truncate()` also take a Quantity and keep its unit.

```ts
export const rounded: unknown[] = evaluate(null, '12.3456.round(2) | 2.power(10) | (-7).abs()');
export const roundedDose: unknown[] = evaluate(null, "(2.375 'mg').round(1)", { decimalOutput: 'string' });
```

These give `[12.35, 1024, 7]` and `[{ value: '2.4', unit: 'mg', system: 'http://unitsofmeasure.org', code: 'mg' }]`. A result that cannot be represented is empty, such as `(-1).sqrt()`, `0.ln()` and a whole number outside the Integer range. `log()` of zero or a negative number, and a negative `round()` precision, raise `eval/invalid-argument` ([spec notes](spec-notes.md#math-functions)).

### Strings

The string functions work on one String. An empty input or argument gives an empty result; more than one item raises `eval/singleton-expected` and a value that is not a String `eval/type-mismatch`. Characters are Unicode scalar values, as in FHIRPath 3.0.0, so `'a🔥b'.length()` is `3` and `toChars()` never splits a surrogate pair. `matches()` and `replaceMatches()` use JavaScript regular expressions with the `u` flag in single-line mode: `.` also matches a line break, `^` and `$` match only at the ends of the string, and a pattern that is not valid raises `eval/invalid-argument`. A `replaceMatches()` substitution refers to groups as `${name}` or `${1}`, as in the specification's example, or in JavaScript's forms `$1` and `$<name>`. The patterns run on JavaScript's backtracking engine, so supply a `regex` hook when you do not trust them ([hooks](#async-evaluation-and-hooks)). An operator or function that would build a String longer than `limits.maxStringLength`, 10,000,000 UTF-16 code units by default, raises `eval/limit-exceeded` before it builds it; reading, comparing and cutting a longer String is not limited.

### Conversion

`iif(criterion, then[, else])` chooses a result, `toX()` converts one item to a type, and `convertsToX()` tells whether that works:

```ts
export const named: unknown[] = evaluate(patient, "iif(name.exists(), 'named', 'unnamed')");
export const parsedDecimal: unknown[] = evaluate(null, "'1.50'.toDecimal()", { decimalOutput: 'string' });
export const inHours: unknown[] = evaluate(null, "'4 days'.toQuantity('h').toString()");
```

These give `['named']`, `['1.50']` and `["96 'h'"]`. `iif()` evaluates only the branch it selects, with the input as `$this`. A conversion takes one item: empty input gives empty, more than one item raises `eval/singleton-expected`, and a value that does not convert gives empty from `toX()` and false from `convertsToX()`. `toString()` keeps the precision of a Decimal (`1.0` gives `'1.0'`) and writes dates and times without `@`.

### Tree, clock and tracing

`children()` returns the properties of each input object in document order, with arrays flattened, but not `resourceType` or keys that start with `_`; `descendants()` returns everything below the input, depth first in document order. `now()`, `today()` and `timeOfDay()` give the same value every time within one evaluation, in UTC unless `timezoneOffset` says otherwise. `trace(name[, projection])` returns its input unchanged and sends it, or its projection, to the `trace` hook ([async evaluation and hooks](#async-evaluation-and-hooks)).

### FHIR functions and variables

The FHIR additions are `extension(url)`, `hasValue()`, `getValue()`, `resolve()`, the functions that answer through a host hook, and the variables `%resource`, `%rootResource`, `%sct`, `%loinc`, `` %`vs-[name]` `` and `` %`ext-[name]` ``. `resolve()` finds what is in the data: a contained resource for `#id`, and an entry of the Bundle around the reference by its `fullUrl`, with a relative `Type/id` taken against the base of the entry the reference is in. Anything else goes to the `resolve` hook, and is empty without one.

```ts
export const organization: Readonly<{ resourceType: string; id: string; name: string }> = {
  resourceType: 'Organization', id: 'o1', name: 'Acme',
};
export const withContained: Readonly<{
  resourceType: string;
  contained: readonly object[];
  managingOrganization: { reference: string };
}> = {
  resourceType: 'Patient', contained: [organization], managingOrganization: { reference: '#o1' },
};
export const managedBy: unknown[] = evaluate(withContained, 'managingOrganization.resolve().name');
export const containerReference: unknown[] = evaluate(
  organization,
  '%rootResource.managingOrganization.reference',
  { rootResource: withContained },
);
```

These give `['Acme']` and `['#o1']`. `%resource` and `%rootResource` are the input unless the `resource` and `rootResource` options say otherwise, as in the second example, which evaluates a contained resource on its own. `hasValue()` is true for a single item with a primitive value and false otherwise. Without a model, `extension()` finds the extensions of resources and complex values, but not those of a primitive, which sit in its `_name` object; with the `model` option it finds those too ([FHIR models](#fhir-models)). `memberOf()`, `subsumes()`, `subsumedBy()`, `conformsTo()` and `htmlChecks()` answer through the host's hooks, and give empty without them; `resolve()` asks its hook for a reference that is not in the data ([async evaluation and hooks](#async-evaluation-and-hooks)). The interpretations behind these are in the [spec notes](spec-notes.md#fhir-functions).

## Support and limits

| | Supported | Not yet |
| --- | --- | --- |
| FHIRPath | The normative content of [N1](https://hl7.org/fhirpath/N1/) and its math functions. Where [3.0.0](https://hl7.org/fhirpath/STU3/) clarifies a rule, Callis follows 3.0.0 ([ADR-0001](adr/0001-spec-baseline.md)). | The trial-use (STU) parts, as separate [tasks](roadmap.md#overview): `aggregate()` and `$total`, `defineVariable()`, `sort()`, `coalesce()`, the `Long` type, `type()`, `lowBoundary()` and `highBoundary()`, date and time components, and the newer string functions, such as `split()`, `join()`, `trim()`, `encode()` and `matchesFull()` |
| FHIR | R4 (4.0.1), R5 (5.0.0) and, best effort, the R6 draft `6.0.0-snapshot1` ([versions](#fhir-models)), as JSON | `elementDefinition()`, `slice()`, `checkModifiers()` and the service APIs `%terminologies`, `%server` and `%factory` ([T0032](tasks/T0032-fhir-phase2.md)); FHIR XML; validation |
| Extension points | [Hooks](#async-evaluation-and-hooks), `UnitSystem` and `ModelProvider` | Custom functions ([T0045](tasks/T0045-public-custom-functions.md)) |
| Runtimes | Node.js 22, 24 and 26, and a production Vite build in Chromium, tested in CI. ESM only, ES2022, no runtime dependencies | Deno, Bun, edge workers, Firefox and Safari are not verified |

**Conformance.** The reports for [R4](https://callis.losol.no/conformance/r4) and [R5](https://callis.losol.no/conformance/r5) list every test of the official HL7 suites that passes, fails or is skipped, for the main branch. They measure the public API, with the FHIR model of each version, UCUM units, typed output and fake host hooks ([how they are measured](../tools/conformance/README.md#plugging-in-an-evaluator)), so they are not a result for evaluation without a model. They count three phases: *Phase 1* is what this guide describes, and every test of it passes or is [listed with a reason](spec-notes.md#phase-1-tests-that-do-not-pass). *STU* is the trial-use content, which fails until its task is done. *Unsupported* is out of scope: functions of the HL7 Java engine, and CDA. There is no official R6 suite, so there is no R6 conformance result. [Spec notes](spec-notes.md) records how Callis reads the ambiguous parts of the specification, and the [release notes](releases/README.md) what each release supported.

**Untrusted expressions.** Callis generates no code from an expression and reads only own properties of the input. The [limits](#async-evaluation-and-hooks) bound the items that `repeat()` and every collection may have and the length of every String an evaluation builds. They do not bound the time an evaluation takes, or the memory that many long Strings use together ([#257](https://github.com/losol/callis/issues/257)), and the patterns of `matches()` and `replaceMatches()` need a `regex` hook to be safe. A synchronous evaluation cannot be interrupted from the same thread, so run expressions from people you do not trust in a worker that you can stop.

**Stability.** Before 1.0, the API can still change. Breaking changes are a last resort, and the [changelog](../packages/core/CHANGELOG.md) says how to migrate ([API changes](../CONTRIBUTING.md#api-changes)). The scope of 1.0 is not decided.

## API reference

Everything that `@callis/core` exports. Each export has documentation in its type declarations, which editors show; this table is an index to them.

| Exports | |
| --- | --- |
| `evaluate`, `evaluateAsync`, `compile` | [Evaluate an expression](#evaluate-or-compile), or compile it for reuse |
| `analyze`, `parse`, `createCompileCache` | [Diagnostics](#static-analysis-and-strict-mode), [syntax trees and the compile cache](#syntax-trees-and-the-compile-cache) |
| `parseJson`, `JsonNumber`, `JsonValue` | [Lossless JSON input](#lossless-json-input) |
| `CompileOptions`, `EvaluateOptions`, `CacheOptions`, `LenientOptions`, `EvaluationLimits`, `ParseOptions`, `CompileCacheOptions` | [Options](#options-and-results) |
| `CompiledExpression`, `CompileCache`, `AnalysisResult`, `Diagnostic` | What those functions return |
| `FhirPathValue`, `FhirPathNode`, `isFhirPathNode`, `PlainQuantity` | [Results](#output-modes) |
| `Decimal`, `DateValue`, `DateTimeValue`, `TimeValue`, `Quantity`, `MAX_DECIMAL_DIGITS` | The value classes of typed output, also for variables |
| `DateFields`, `DateTimeFields`, `TimeFields`, `DatePrecision`, `TimePrecision`, `Precision` | What the date and time classes are made of |
| `FhirPathError`, `FhirPathSyntaxError`, `FhirPathSemanticError`, `FhirPathEvaluationError` | [Errors](#errors) |
| `ErrorCode`, `SyntaxErrorCode`, `SemanticErrorCode`, `EvaluationErrorCode`, `SourceSpan`, `FhirPathErrorOptions`, `FhirPathSemanticErrorOptions` | Their codes, locations and constructor options |
| `EvaluationHooks`, `HookContext`, `HookResult`, `ResolveContext`, `TerminologyProvider`, `CodedValue`, `Coding`, `SubsumptionOutcome`, `HtmlChecksContext`, `RegexMatcher`, `TraceEvent`, `CancellationSignal` | [Hooks](#async-evaluation-and-hooks) |
| `ModelProvider`, `ModelTypeInfo`, `ModelTypeKind`, `ElementInfo`, `SystemTypeName` | The contract of a [model](#fhir-models) |
| `UnitSystem`, `minimalUnitSystem`, `ParsedUnit`, `UnitConversionOptions`, `UnitProduct` | The contract of a [unit provider](#units) |
| `ExpressionNode`, `AstNode`, `NodeSpan`, `LiteralNode`, `IdentifierNode`, `VariableNode`, `MemberNode`, `FunctionCallNode`, `IndexerNode`, `UnaryNode`, `BinaryNode`, `BinaryOperator`, `TypeOperationNode`, `TypeSpecifierNode`, `ThisNode`, `IndexNode`, `TotalNode` | The nodes of a [syntax tree](#syntax-trees-and-the-compile-cache) |

`@callis/ucum` exports `ucum`, and `@callis/fhir-r4`, `@callis/fhir-r5` and `@callis/fhir-r6` export `r4`, `r5` and `r6`.
