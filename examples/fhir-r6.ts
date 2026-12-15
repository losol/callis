/**
 * FHIRPath on the draft of FHIR R6, best effort: `r6` is built from `6.0.0-snapshot1`, not from
 * final R6, so its types and elements can still change, and there is no official R6 test suite.
 */
import { analyze, evaluate } from '@callis/core';
import { r5 } from '@callis/fhir-r5';
import { r6 } from '@callis/fhir-r6';

console.log(r6.version); // 6.0.0-snapshot1

// DeviceAlert is a resource of the R6 draft only.
const alert = { resourceType: 'DeviceAlert', status: 'completed', label: 'SpO2 low' };
console.log(evaluate(alert, 'DeviceAlert.label', { model: r6 })); // [ 'SpO2 low' ]
console.log(evaluate(alert, 'DeviceAlert is DomainResource', { model: r6 })); // [ true ]

for (const model of [r5, r6]) {
  const { diagnostics } = analyze('label', { model, inputType: 'DeviceAlert' });
  console.log(
    model.version,
    diagnostics.map(({ code }) => code),
  );
}
