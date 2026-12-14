/**
 * FHIRPath on plain JSON, without a model: navigation, functions, a compiled expression, exact
 * decimals and errors.
 */
import { compile, evaluate, FhirPathError, parseJson } from '@callis/core';

const patient = {
  resourceType: 'Patient',
  name: [
    { use: 'official', family: 'Lovelace', given: ['Ada', 'King'] },
    { use: 'nickname', given: ['Countess'] },
  ],
};

// A path gives an array, whatever it finds.
console.log(evaluate(patient, 'Patient.name.given')); // [ 'Ada', 'King', 'Countess' ]
console.log(evaluate(patient, "name.where(use = 'official').given.first()")); // [ 'Ada' ]
console.log(evaluate(patient, 'name.family.upper() | name.count()')); // [ 'LOVELACE', 2 ]
console.log(evaluate(patient, 'telecom')); // []

// Compile once, evaluate many times; variables get their values at each evaluation.
const hasGiven = compile('name.given contains %wanted');
for (const wanted of ['Ada', 'Grace']) {
  console.log(wanted, hasGiven.evaluate(patient, { variables: { wanted } })); // [ true ], [ false ]
}

// Decimals are exact, not binary floating point. parseJson() keeps numbers as they are written.
const doses = parseJson('{ "dose": [0.1, 0.20] }');
console.log(evaluate(doses, 'dose[0] + dose[1]', { decimalOutput: 'string' })); // [ '0.30' ]
console.log(evaluate(null, '(10 / 3).round(2)')); // [ 3.33 ]

// An error has a stable code, and format() points at its place in the expression.
try {
  evaluate(patient, 'name.where(use = ');
} catch (error) {
  if (!(error instanceof FhirPathError)) throw error;
  console.log(error.code); // syntax/unexpected-token
  console.log(error.format());
}
