---
'@callis/core': patch
---

Make `|`, `union()`, `intersect()`, `exclude()`, `distinct()`, `isDistinct()`, `subsetOf()` and `supersetOf()` fast on large collections. They compared every item with every other, so the time grew with the square of the number of items; now it grows with the number of items, and 16,000 Integers take milliseconds instead of seconds (#190). The results are the same.

A custom `UnitSystem` must follow its documented contract for this: `compare()`, if it has one, does not round, `convert()` keeps every digit of a result that ends, and whether two units can be related does not depend on the values.
