---
'@callis/core': patch
---

Comparing two different JavaScript objects that each contain a cycle raises `eval/limit-exceeded` instead of a `RangeError` (#236). `=`, `!=`, `~`, `!~`, `|`, `in`, `contains`, `union()`, `distinct()`, `isDistinct()`, `intersect()`, `exclude()`, `subsetOf()`, `supersetOf()` and `repeat()` no longer use the call stack for nested values, so they compare data nested up to 10,000 levels deep, and raise the error beyond that. Without a model, arrays nested directly in each other (`[[1]]`, which FHIR JSON never has) raise it beyond 1,000 levels; values typed by a model are compared through navigation, which does not bound such arrays yet (#266). Results for other data are unchanged. Comparing large plain JSON objects is also faster.
