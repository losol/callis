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

- **`FhirPathValue`** is `boolean | string | number | bigint | Decimal | DateValue | DateTimeValue | TimeValue | Quantity | FhirPathNode`. `number` is a `System.Integer` the expression computes; values from the input or a variable stay nodes, also primitives, so they keep their model type and extensions. `bigint` is in the union now although `System.Long` is STU ([T0028](T0028-stu-long.md)): a bigint variable already reaches typed output, and adding a member to the union later would break a host's exhaustive `switch`.
- **The value classes are exported** (`DateValue`, `DateTimeValue`, `TimeValue`, `Quantity`, with `Decimal` already public), with their field and precision types. Typed output needs `instanceof` to tell the values apart, and hosts can make such values for variables, as they already can a `Decimal`. Their factories validate: `DateTimeValue.fromDate()` checks an object that only looks like a `DateValue`, and `new Quantity()` rejects a value that is not a `Decimal` or a unit that is not a string (`eval/invalid-argument`), since JavaScript callers can pass anything.
- **`FhirPathNode` is a type, not a class.** Typed output returns the engine's own node, typed by an interface with `value`, `name`, `type`, `primitiveElement` and `systemValue()`; the navigation state (`parent`, `index`, `systemType`) is not part of it and may change. Returning the engine's node, rather than a copy, lets a host pass it back as the input or a variable with its type and the resource it came from (`%resource`, `%rootResource`, contained references), which [T0038e](T0038e-public-conformance-adapter.md) needs for the suite's `context` expressions. Hosts tell a node apart by elimination: what is not a primitive or one of the classes is a node, and TypeScript narrows it so.
- **`decimalOutput` with `output: 'typed'` is rejected** (`eval/invalid-argument`), whatever its value: typed Decimals are exact, so the option could only mislead. Accepting it later would not break anyone.
- **Overloads**, not a conditional type: `evaluate()`, `evaluateAsync()` and both methods of `CompiledExpression` return `FhirPathValue[]` (or a promise of it) when the options say `output: 'typed'`, and `unknown[]` otherwise, including for an `output` whose type is the whole union.
- **Typed values are not JSON.** A `Decimal` holds a `bigint`, so `JSON.stringify()` rejects it; plain output with `decimalOutput: 'string'` is the exact JSON form. Giving the classes a `toJSON()` would need a decision on how a Decimal is written (a number loses digits, a string changes its JSON type), so it is not part of this task.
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
