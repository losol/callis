# T0038c — Public API: parser, AST input and compile cache

Part of the [roadmap](../roadmap.md). Phase 1 · wave 7 · size M.

- **Depends on:** [T0024b](T0024b-strict-mode.md), [T0025](T0025-public-api-release.md)
- **Area:** `area:core`
- **Tier hint:** `risk:high`: a public `parse()`, public AST types and a cache in `evaluate()`, so the core tier with a second reviewer from the other vendor.
- **Parallel with:** [T0038a](T0038a-public-model-options.md), [T0038b](T0038b-public-async-hooks-limits.md), [T0038d](T0038d-public-typed-output.md)
- **Parent:** [T0038](T0038-public-api-completion.md), split on 2026-11-12.

## Goal

Expressions as data for tooling, and repeated string evaluation without repeated compilation: `parse()`, AST input, the compiled `ast` property, compile-time variable names and the bounded compile cache of the [T0038 sketch](T0038-public-api-completion.md#public-api-sketch). The parser counts chains towards its nesting limit since [#201](https://github.com/losol/callis/pull/201), which resolved the [#107](https://github.com/losol/callis/issues/107) prerequisite.

## Scope

- `parse(expression, options?)` with `ParseOptions`, returning the public, immutable AST: `ExpressionNode` and its node types, with spans.
- `analyze()` and `compile()` accept an `ExpressionNode`. A hand-made tree is checked before analysis: known node kinds, own properties only, and the nesting limit (`syntax/nesting-limit`, never a `RangeError`).
- `CompiledExpression.ast`, and `evaluate()` and `evaluateAsync()` with a `CompiledExpression` made by `compile()`.
- The `knownVariables` compile option of the sketch: the names of the `%variables` the evaluations will supply, so analysis can report an unknown `%name` when the expression is compiled instead of `eval/undefined-variable` when it is evaluated. Decide how it combines with the FHIR environment variables (`%resource`, `%sct`, …), which are always known.
- The compile cache: `evaluate()` with a string reuses compiled expressions from a bounded LRU cache, keyed by the expression and the identity of its compile options. Its size is configurable, and it can be turned off.
- Tests, including bounded-tree regressions for `parse()` and for hand-made trees, type tests, packed consumers, a guide section on the parser and the cache, and a `minor` changeset.

## Design notes

- The code style forbids mutable module-level state, and a default cache shared by every `evaluate()` call is exactly that. Choose between an explicit cache object passed with an option (for example `createCompileCache({ size })`) and a default cache as a documented exception, and ask the owner before the second.
- Two option objects with the same content are different keys, so a host that builds options per call gets no reuse but never a wrong result. A model, unit system or registry is part of the key by identity.

### Decisions

Made on 2026-12-08 in the implementation, on top of T0038a, T0038b and T0038d:

- **`parse()`** returns the parser's own tree, deeply frozen: every node, span and array. Its root remembers the text it was parsed from, as private fields that a module-private class adds to the plain object (`api/private-state.ts`), so `compile(parse(text))` has the `expression`, the error spans and the `format()` of `compile(text)`, and `compile(compiled.ast)` compiles again with the same text. A module-level `WeakMap` would do the same, but it is mutable module state, which the code style forbids; a property on the tree could be copied onto a tree it does not belong to. The nodes keep their plain prototype, so `structuredClone()`, JSON and deep equality treat them as data. `maxDepth` is checked by the facade like every option: a value that is not an integer from 1 to 1,000 is `eval/invalid-argument`, where the internal parser raises `syntax/nesting-limit` ([T0002](T0002-parser.md#ast)).
- **Hand-made trees.** `compile()` and `analyze()` take `string | ExpressionNode`. A tree that Callis sealed (from `parse()` or a compiled expression's `ast`) is used as it is. Any other tree is checked and copied in one pass with an explicit stack (`parser/syntax-tree.ts`), before anything walks it recursively, and the copy is sealed: own properties only, each read once, so a getter cannot give the check one value and the compiler another, and no other property, symbol keys included; a known `kind`, and for each kind the fields the parser makes, with their types and operators; a span `{ start, end }` of offsets with `start <= end`; a type specifier with at least one identifier; and a literal whose `raw` text parses on its own as exactly that literal, with the same decoded `value`, `unit` and `number`, since the compiler builds Integers, Decimals, Booleans, dates and times from `raw` (`BigInt('0x10')` would read a hexadecimal literal). Each node must be an object of its own: a node met twice, in a cycle or shared by two parents, is rejected, since expanding a shared node in a graph can make a tree exponentially larger than its objects; `structuredClone()` copies a sub-tree to use it twice. A tree deeper than 1,000 levels raises `syntax/nesting-limit`; `analyze()` returns it as a diagnostic, as for a text, and throws `eval/invalid-argument` for anything else that is not a tree. A later change to the host's tree does not reach the compiled expression.
- **The text of a hand-made tree is unknown.** Its compiled expression's `expression` is empty, its errors carry the offsets of its spans on line 1, and `FhirPathError.format()` prints only the header for an empty expression instead of an empty excerpt. A sub-tree of a parsed tree, or a changed copy of one, is a hand-made tree. Writing a tree back as text would need a printer, which is not part of this task.
- **`CompiledExpression.ast`** is the sealed tree: `parse()`'s tree when compiled from one, otherwise the tree parsed from the text, or the checked copy. A compiled expression stays a frozen plain object with own properties `expression`, `ast`, `evaluate` and `evaluateAsync`; it carries the internal compiled expression as a private field, so `evaluate()` and `evaluateAsync()` take one that `compile()` made and reject a copy or a look-alike.
- **`evaluate()` with a compiled expression** takes the evaluation options only. A compile option or `cache` with it raises `eval/invalid-argument`, since it would otherwise be ignored. The signatures keep the sketch's `string | CompiledExpression` with one options type, so a host can pass either, and the runtime check catches the misplaced options rather than TypeScript.
- **`knownVariables`** is a compile option, an array of names without `%`, copied after it is checked. With it, analysis reports a `%name` that is neither listed nor defined by every evaluation as the error `semantic/undefined-variable`, also inside lambdas. The variables every evaluation defines are always known and need not be listed: `%context`, `%ucum`, `%resource`, `%rootResource`, `%sct`, `%loinc`, `` %`vs-[name]` `` and `` %`ext-[name]` `` with a non-empty name (`isEnvironmentVariable()`, tested against evaluation). Listing one is harmless, and an empty array allows only those. Without the option, analysis does not look at variables and evaluation raises `eval/undefined-variable` as before. The option checks the expression, not the evaluations: a listed variable that one leaves out still raises `eval/undefined-variable` when it is evaluated, and unlisted variables an evaluation supplies are allowed. `defineVariable()` ([T0026](T0026-stu-aggregates.md)) will have to add the names it defines to the scope of the expressions after it.
- **The compile cache is an explicit object.** `createCompileCache({ maxSize })` makes it, and `evaluate()` and `evaluateAsync()` use it when it is their `cache` option with an expression text. There is no default cache shared by every call: it would be mutable module state, which the code style forbids and the owner has not agreed to, and it would keep compiled expressions, with the models they refer to, for the life of the process. Without the option every call compiles, as before; `maxSize: 0` turns a cache off and `clear()` empties it. The option is `maxSize` rather than `size`, because `size` is the number of entries, as on a `Map`. A cache is a frozen plain object with `maxSize`, `size` and `clear()`, with its entries as private fields, so a look-alike is rejected and a later version can add members. `compile()` and `analyze()` reject the `cache` option; taking it in `compile()` later would be an addition.
- **The cache key** is the expression text, the `model` and `units` objects by identity, and the checked values of `strict`, `inputType`, `lenient.choiceSuffix` and `knownVariables`; evaluation options play no part. This deviates from the design note above, which keyed by the identity of the options object: hosts pass `variables` and other evaluation options in the same object, usually built for each call, which would never reuse anything. The key still covers everything that compiling reads, with every object by identity, so a hit never gives an expression compiled with other options. The options are checked on every call, also on a hit. An expression that fails to compile is not kept. The least recently used entry goes first (a `Map` in insertion order). The default `maxSize` is **1,000**: a compiled search-parameter-sized expression takes about 6 KB of heap with the R4 model (measured on Node 22), so a full cache holds about 6 MB, and compiling one takes about 0.1 ms, against 0.016 ms for evaluating a cached one on an empty input.
- **[#239](https://github.com/losol/callis/issues/239)**: `assertNever()` describes an unexpected value without serializing it (`errors/describe-value.ts`, shared with the model option's message), so a bigint or a cyclic value in a hand-made tree raises `eval/invalid-argument`, never a `TypeError`.
- **Size budget.** The parser entry point, the checks of hand-made trees and the cache add about 3.5 kB gzip to a core bundle of 48.7 kB, so its budget in `scripts/report-size.ts` goes from 50 kB to 54 kB, as for the analyzer in T0024a.

## Acceptance criteria

From the [parent](T0038-public-api-completion.md#acceptance-criteria):

- [x] The [#107](https://github.com/losol/callis/issues/107) parser-depth prerequisite is covered: `parse()` raises `syntax/nesting-limit` for long chains and long left-associative operator sequences, and a hand-made tree deeper than the limit is rejected before any recursive walk.
- [x] No future option is accepted as a silent no-op.
- [x] publint, attw, the zero-dependency check and the size budget all pass.

And for this child:

- [x] `compile(parse(expression))` evaluates like `compile(expression)`, and the AST cannot be changed through the public API.
- [x] The cache never returns an expression compiled with other options, stays within its size, and can be turned off.
- [x] With `knownVariables`, a `%name` that is neither listed nor an environment variable is reported when the expression is compiled; without it, variables are checked at evaluation as before.
