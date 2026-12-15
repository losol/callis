/**
 * Asynchronous evaluation with host hooks: references that a server resolves, a terminology
 * service, trace() output, a timeout and a compile cache. The "server" is an object here; a real
 * hook would call fetch() and pass on the `signal` it gets.
 */
import { createCompileCache, type EvaluationHooks, evaluateAsync } from '@callis/core';
import { r4 } from '@callis/fhir-r4';

const server: Readonly<Record<string, unknown>> = {
  'Practitioner/1': { resourceType: 'Practitioner', id: '1', name: [{ family: 'Hopper' }] },
  'Organization/2': { resourceType: 'Organization', id: '2', name: 'Acme Hospital' },
};
const patient = {
  resourceType: 'Patient',
  gender: 'female',
  generalPractitioner: [{ reference: 'Practitioner/1' }, { reference: 'Organization/2' }],
};

const hooks: EvaluationHooks = {
  // Called only for references that are not in the data. undefined: the host cannot resolve it.
  resolve: async (reference) => server[reference],
  terminology: {
    memberOf: async ({ codings }, valueSet) =>
      valueSet === 'http://hl7.org/fhir/ValueSet/administrative-gender' &&
      codings.some(({ code }) => code === 'female' || code === 'male'),
  },
  trace: ({ name, values }) => console.log(`trace ${name}:`, values),
};
const cache = createCompileCache();
const options = { model: r4, hooks, cache, signal: AbortSignal.timeout(5_000) };

console.log(await evaluateAsync(patient, 'generalPractitioner.resolve().name', options));
console.log(
  await evaluateAsync(
    patient,
    'generalPractitioner.resolve().ofType(Practitioner).name.family',
    options,
  ),
); // [ 'Hopper' ]
console.log(
  await evaluateAsync(
    patient,
    "gender.trace('gender').memberOf('http://hl7.org/fhir/ValueSet/administrative-gender')",
    options,
  ),
); // [ true ]
console.log(cache.size); // 3: the cache keeps each compiled expression for the next call
