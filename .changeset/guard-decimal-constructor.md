---
'@callis/core': patch
---

`Decimal` can no longer be made with parts that are not valid from JavaScript, where TypeScript's `private` does not apply. Calling its constructor directly, or `Decimal.of()` with a coefficient that is not a `bigint`, such as `Decimal.of(5)`, now raises `eval/invalid-argument`, as the date and time classes do. Such a value used to pass for a `Decimal` and fail later, in arithmetic, with a native `TypeError` or `RangeError`. `Decimal.of()` with a `bigint`, `Decimal.parse()`, `Decimal.fromNumber()` and `Decimal.fromInteger()` are unchanged.
