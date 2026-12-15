---
'@callis/core': patch
---

Expressions nested as deep as the parser allows, 1,000 levels, no longer exhaust the call stack (#244). Nested function calls such as `iif(true, iif(true, …))`, `where()`, `select()`, `exists()`, `all()`, `repeat()`, `trace()` and `combine()` took several stack frames per level, so a tree within the limit could raise a native `RangeError` in `evaluate()` and `evaluateAsync()` and, for a tree built by hand, in `analyze()` and `compile()`. Evaluation now postpones the levels of a very deep expression and runs them from the bottom of the stack, in sync mode as in async mode, and analysis takes less stack per level. Results, errors and the order of `trace` hook calls are unchanged, and an expression of usual depth is never postponed.
