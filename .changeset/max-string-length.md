---
'@callis/core': minor
---

Add `limits.maxStringLength`, the most UTF-16 code units (JavaScript's `length`) of any String an evaluation builds, 10,000,000 by default. `&`, `+`, `replace()`, `replaceMatches()`, `upper()`, `lower()` and `toString()` check it before they build their result, and raise `eval/limit-exceeded` beyond it, in `evaluate()` and `evaluateAsync()`. A short expression that multiplies a String at each step, such as `'x'.repeat($this & $this)` or a chain of `replace('', 'xx')`, used to end in a native `RangeError` or run the process out of memory (#238).

Behaviour change: an evaluation that builds a String of more than 10,000,000 code units, also from a longer one in the input, such as `data & ''`, now raises `eval/limit-exceeded`; set `limits.maxStringLength` for longer Strings. Strings that are only read, compared, searched or cut into parts are not limited.
