/**
 * FHIRPath on FHIR R5 (5.0.0). The API is the same for every version, and only the model differs:
 * `Observation.triggeredBy` is new in R5, so the R4 model rejects it.
 */
import { analyze, compile, evaluate } from '@callis/core';
import { r4 } from '@callis/fhir-r4';
import { r5 } from '@callis/fhir-r5';

const observation = {
  resourceType: 'Observation',
  status: 'final',
  triggeredBy: [{ observation: { reference: 'Observation/tsh' }, type: 'reflex' }],
  component: [
    { code: { text: 'Systolic' }, valueQuantity: { value: 128, unit: 'mmHg' } },
    { code: { text: 'Comment' }, valueString: 'Taken at rest' },
  ],
};

console.log(evaluate(observation, 'Observation.triggeredBy.type', { model: r5 })); // [ 'reflex' ]

// The same expression, checked against both versions.
for (const model of [r4, r5]) {
  const { diagnostics } = analyze('triggeredBy.type', { model, inputType: 'Observation' });
  console.log(
    model.version,
    diagnostics.map(({ code }) => code),
  );
}

// component.value[x] holds values of different types; ofType() keeps one of them.
const quantities = compile('Observation.component.value.ofType(Quantity).value', { model: r5 });
console.log(quantities.evaluate(observation)); // [ 128 ]
