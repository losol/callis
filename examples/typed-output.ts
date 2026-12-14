/**
 * Typed output: the FHIRPath values themselves, exact and with their types, instead of JSON.
 */
import {
  DateTimeValue,
  DateValue,
  Decimal,
  evaluate,
  type FhirPathValue,
  isFhirPathNode,
  parseJson,
  Quantity,
} from '@callis/core';
import { r4 } from '@callis/fhir-r4';

const observation = parseJson(`{
  "resourceType": "Observation",
  "status": "final",
  "effectiveDateTime": "2026-03",
  "valueQuantity": { "value": 72.50, "unit": "kg", "system": "http://unitsofmeasure.org", "code": "kg" }
}`);

/** A typed value as text. JSON data is a node, and systemValue() gives the value it holds. */
function asText(value: FhirPathValue): string {
  if (isFhirPathNode(value)) {
    const system = value.systemValue();
    const held = system === undefined || isFhirPathNode(system) ? 'JSON' : asText(system);
    return `${value.type?.namespace}.${value.type?.name} holding ${held}`;
  }
  if (value instanceof Decimal) return `Decimal ${value}`;
  if (value instanceof Quantity) return `Quantity ${value}`;
  if (value instanceof DateValue) return `Date ${value} (${value.precision})`;
  if (value instanceof DateTimeValue) return `DateTime ${value} (${value.precision})`;
  return `${typeof value} ${value}`;
}

const expression = 'Observation.value | Observation.effective | status | 0.10 + 0.20 | @2026-03-01';
for (const value of evaluate(observation, expression, { model: r4, output: 'typed' })) {
  console.log(asText(value));
}

// The same values as plain output, the default: JSON-friendly, with exact decimals as text.
console.log(JSON.stringify(evaluate(null, '0.10 + 0.20', { decimalOutput: 'string' }))); // ["0.30"]

// A typed value can go back in as a variable, with nothing lost.
const [weight] = evaluate(observation, 'Observation.value', { model: r4, output: 'typed' });
console.log(
  evaluate(null, "%weight > 72.49 'kg'", { model: r4, variables: { weight } }), // [ true ]
);
