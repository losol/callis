# T0038d — Public API: typed output

Part of the [roadmap](../roadmap.md). Phase 1 · wave 7 · size M.

- **Depends on:** [T0018](T0018-model-aware-evaluation.md), [T0025](T0025-public-api-release.md)
- **Area:** `area:core`
- **Tier hint:** `risk:high`: overloads of the public functions and new public value types, so the core tier with a second reviewer from the other vendor.
- **Parallel with:** [T0038a](T0038a-public-model-options.md), [T0038b](T0038b-public-async-hooks-limits.md), [T0038c](T0038c-public-parser-cache.md)
- **Parent:** [T0038](T0038-public-api-completion.md), split on 2026-11-12.

## Goal

Results without loss: the `output: 'typed'` mode of the [T0038 output modes](T0038-public-api-completion.md#public-api-sketch), and plain output completed against [ADR-0012](../adr/0012-evaluation-defaults.md).

## Scope

- The `output` evaluation option, `'plain'` (the default) or `'typed'`, with overloads on `evaluate()` and `CompiledExpression.evaluate()` that return `FhirPathValue[]` for `'typed'`.
- Public typed values: Boolean, String and Integer as primitives, `Decimal`, the Date, DateTime and Time values, `Quantity`, and a public node type for input and model values that gives the underlying JSON and its model type, without the internal navigation state of `ModelNode`.
- Plain output checked against every rule of the parent's output modes, with tests for each.
- Tests, type tests for the overloads, packed consumers, a guide section on output modes, and a `minor` changeset.

## Design notes

- Decide whether `decimalOutput` with `output: 'typed'` is an invalid combination or ignored, and document it; today the internal API ignores it.
- Expose classes only where callers need `instanceof` or methods (`Decimal` already is public); prefer types for the rest, so later tasks can change the implementation.
- Typed output from `evaluateAsync()` depends on [T0038b](T0038b-public-async-hooks-limits.md); whichever of the two lands second adds the overloads for the other's functions.

### Decisions

Made on 2026-12-07 in the implementation, on top of T0038b:

- **`FhirPathValue`** is `boolean | string | number | bigint | Decimal | DateValue | DateTimeValue | TimeValue | Quantity | FhirPathNode`. `number` is a `System.Integer` the expression computes; JSON data from the input or a variable stays a node, also a primitive, so it keeps its model type and extensions, while a value class or `bigint` passed as a variable comes back as itself. `bigint` is in the union now although `System.Long` is STU ([T0028](T0028-stu-long.md)): a bigint variable already reaches typed output.
- **The union may grow.** The STU reflection function `type()` ([T0031](T0031-stu-reflection.md)) returns type information, and the R4/R5 service APIs ([T0032](T0032-fhir-phase2.md)) return service values; each will be a new member, or a node, when its task decides. So hosts test for each kind positively, nodes with the exported guard `isFhirPathNode()`, and keep a branch for a kind they do not know; the guide's `typeName()` does so. Telling a node apart by elimination (what is not a primitive or a class) would stop compiling when a member is added, so the docs do not recommend it.
- **The value classes are exported** (`DateValue`, `DateTimeValue`, `TimeValue`, `Quantity`, with `Decimal` already public), with their field and precision types. Typed output needs `instanceof` to tell the values apart, and hosts can make such values for variables, as they already can a `Decimal`. Short of forging their prototype, only valid values can be made, also from JavaScript, where TypeScript's `private` does not hold: the date and time constructors require a module-private token that only their factories pass (one comparison per value), `DateTimeValue.fromDate()` takes only a real `DateValue`, and `new Quantity()` rejects a value that is not a `Decimal` of this copy of `@callis/core` or a unit that is not a string, each with `eval/invalid-argument`. A unit system that returns another copy's `Decimal` breaks its contract and now gets that error instead of passing through. `Decimal`'s own private constructor has the same gap and was public before this task ([#241](https://github.com/losol/callis/issues/241)).
- **`FhirPathNode` is a type, not a class.** Typed output returns the engine's own node, typed by an interface with `value`, `name`, `type`, `primitiveElement` and `systemValue()`; the navigation state (`parent`, `index`, `systemType`) is not part of it and may change. Returning the engine's node, rather than a copy, lets a host pass it back: as the input, or the `resource` option, it keeps the resource it came from for `%resource` and `%rootResource`, which [T0038e](T0038e-public-conformance-adapter.md) needs for the suite's `context` expressions, and as the input or a variable `resolve()` finds the resources contained where it came from. It keeps the model type it was given, also in an evaluation with another model or none. Since the engine trusts a node that comes back, typed output freezes it and the nodes it was reached through (the remembered System value is a private field, which freezing leaves alone); the host's JSON in `value` is not frozen.
- **`decimalOutput` with `output: 'typed'` is rejected** (`eval/invalid-argument`), for any value but `undefined`, which means absent as for every option: typed Decimals are exact, so the option could only mislead. Accepting it later would not break anyone. TypeScript does not reject the combination, since the plain overload accepts it; the runtime does.
- **Overloads**, not a conditional type: `evaluate()`, `evaluateAsync()` and both methods of `CompiledExpression` return `FhirPathValue[]` (or a promise of it) when the options say `output: 'typed'`, and `unknown[]` otherwise, including for an `output` whose type is the whole union. Options are read from own properties, so an inherited `output` is plain at runtime whatever its static type.
- **`CompiledExpression` is not for hosts to implement.** The overloads mean that an object literal written as a `CompiledExpression` with a single `evaluate` signature no longer type-checks; [T0038b](T0038b-public-async-hooks-limits.md)'s `evaluateAsync` member already had that effect, and the sketch's `ast` will again. Its TSDoc says so; `compile()` makes it.
- **Typed values are not all JSON.** `DateValue`, `DateTimeValue` and `TimeValue` have `toJSON()`, but a `Decimal`, and so a `Quantity`, holds a `bigint`, which `JSON.stringify()` rejects, and a node serializes as an object, not as its JSON. Plain output with `decimalOutput: 'string'` is the exact JSON form. Giving `Decimal` a `toJSON()` would need a decision on how it is written (a number loses digits, a string changes its JSON type), so it is not part of this task.
- The `trace` hook gets its values in the evaluation's output mode, as before (`toOutput()` with the same options).
- The internal output adapter checks every typed item (`toTypedValue()`): a function added through the internal `functions` option that returns another object raises `eval/invalid-argument` rather than reaching the caller.

## Acceptance criteria

From the [parent](T0038-public-api-completion.md#acceptance-criteria):

- [x] No future option is accepted as a silent no-op.
- [x] publint, attw, the zero-dependency check and the size budget all pass.
- [x] The guide examples for output modes are executed in CI.

And for this child:

- [x] `output: 'typed'` returns exact Decimal, date/time and Quantity values and typed nodes, and the type tests show the overloads' return types.
- [x] Plain output follows ADR-0012 in every case the parent lists, and no internal class leaks through it.
