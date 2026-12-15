/**
 * FHIRPath on FHIR R4 (4.0.1): choice elements, the extensions of a primitive, inheritance, UCUM
 * units, and checks of an expression before it is used.
 */
import { analyze, compile, evaluate } from '@callis/core';
import { r4 } from '@callis/fhir-r4';
import { ucum } from '@callis/ucum';

const observation = {
  resourceType: 'Observation',
  status: 'final',
  code: { coding: [{ system: 'http://loinc.org', code: '29463-7' }] },
  effectiveDateTime: '2026-03-01',
  _effectiveDateTime: {
    extension: [{ url: 'https://example.org/precision', valueCode: 'day' }],
  },
  valueQuantity: { value: 72.5, unit: 'kg', system: 'http://unitsofmeasure.org', code: 'kg' },
};

// The model knows the element as value[x]: its name in FHIRPath is `value`.
console.log(evaluate(observation, 'Observation.value.unit', { model: r4 })); // [ 'kg' ]
console.log(evaluate(observation, 'Observation.value is Quantity', { model: r4 })); // [ true ]
console.log(evaluate(observation, 'Observation is DomainResource', { model: r4 })); // [ true ]

// The extensions of a primitive sit next to it in JSON, in `_effectiveDateTime`.
console.log(
  evaluate(observation, "effective.extension('https://example.org/precision').value", {
    model: r4,
  }),
); // [ 'day' ]

// @callis/ucum converts units; the built-in unit system only compares a unit with itself and time.
const isHeavy = compile("Observation.value > 70000 'g'", { model: r4, units: ucum });
console.log(isHeavy.evaluate(observation)); // [ true ]

// Analysis finds the mistake without any data. compile() throws the same errors.
const { diagnostics } = analyze('Observation.valueQuantity.unit', { model: r4 });
for (const { code, hint } of diagnostics) {
  console.log(code, '-', hint);
}
