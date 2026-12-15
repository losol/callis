/**
 * Every TypeScript snippet of the READMEs and the guide, executed by public-docs.test.ts. Each
 * documented snippet imports only the names it uses; this file has one import line per package
 * with all of them, because Biome merges imports from one module.
 */
import {
  analyze,
  type CompileCache,
  type CompiledExpression,
  compile,
  createCompileCache,
  DateTimeValue,
  DateValue,
  Decimal,
  type ExpressionNode,
  evaluate,
  evaluateAsync,
  FhirPathError,
  type FhirPathValue,
  isFhirPathNode,
  parse,
  parseJson,
  Quantity,
  TimeValue,
} from '@callis/core';
import { r4 } from '@callis/fhir-r4';
import { r5 } from '@callis/fhir-r5';
import { r6 } from '@callis/fhir-r6';
import { ucum } from '@callis/ucum';

export const patient: Readonly<{
  resourceType: string;
  name: readonly { given: readonly string[] }[];
}> = {
  resourceType: 'Patient',
  name: [{ given: ['Ada', 'Mina'] }],
};
export const given: unknown[] = evaluate(patient, 'Patient.name.given');
export const firstGiven: unknown[] = compile('name.given[0]').evaluate(patient);
export const filteredGiven: unknown[] = evaluate(patient, "name.where(given[0] = 'Ada').given");
export const questionnaire: Readonly<{
  resourceType: string;
  item: readonly { linkId: string; item?: readonly { linkId: string }[] }[];
}> = {
  resourceType: 'Questionnaire',
  item: [{ linkId: '1', item: [{ linkId: '1.1' }, { linkId: '1.2' }] }, { linkId: '2' }],
};
export const firstGivenPerName: unknown[] = evaluate(patient, 'name.select(given.first())');
export const linkIds: unknown[] = evaluate(questionnaire, 'Questionnaire.repeat(item).linkId');
export const onlyPatients: unknown[] = compile('ofType(Patient)').evaluate([
  patient,
  questionnaire,
]);
export const numberOfNames: unknown[] = evaluate(patient, 'name.count()');
export const hasAda: unknown[] = compile("name.exists(given[0] = 'Ada')").evaluate(patient);
export const filteredNameCount: unknown[] = evaluate(
  patient,
  "name.where(given[0] = 'Ada').count()",
);
export const noNames: unknown[] = evaluate(patient, 'name.empty()');
export const allGiven: unknown[] = compile('name.all(given.exists())').evaluate(patient);
export const someFalse: unknown[] = evaluate(null, 'true.combine(false).anyFalse()');
export const knownGiven: unknown[] = evaluate(
  patient,
  "name.given.subsetOf('Ada' | 'Mina' | 'Grace')",
);
export const uniqueGiven: unknown[] = evaluate(patient, "name.given.combine('Ada').distinct()");
export const givenDistinct: unknown[] = compile('name.given.isDistinct()').evaluate(patient);
export const selectedGiven: unknown[] = evaluate(patient, 'name.given.first()');
export const onlyName: unknown[] = compile('name.single()').evaluate(patient);
export const lastGiven: unknown[] = evaluate(patient, 'name.given.last()');
export const laterGiven: unknown[] = evaluate(patient, 'name.given.skip(1)');
export const firstTwoGiven: unknown[] = evaluate(patient, 'name.given.take(2)');
export const withoutAda: unknown[] = evaluate(patient, "name.given.exclude('Ada')");
export const withGrace: unknown[] = compile("name.given.union('Grace')").evaluate(patient);
export const adaTwice: unknown[] = evaluate(patient, "name.given.take(1).combine('Ada')");
export const named: unknown[] = evaluate(patient, "iif(name.exists(), 'named', 'unnamed')");
export const parsedDecimal: unknown[] = evaluate(null, "'1.50'.toDecimal()", {
  decimalOutput: 'string',
});
export const inHours: unknown[] = evaluate(null, "'4 days'.toQuantity('h').toString()");
export const rounded: unknown[] = evaluate(null, '12.3456.round(2) | 2.power(10) | (-7).abs()');
export const roundedDose: unknown[] = evaluate(null, "(2.375 'mg').round(1)", {
  decimalOutput: 'string',
});
export const sameMass: unknown[] = evaluate(null, "1 'kg' = 1000 'g'", { units: ucum });
export const unrelatedUnits: unknown[] = evaluate(null, "1 'kg' = 1000 'g'");
export const twoWeeks: unknown[] = evaluate(null, '2 weeks = 14 days');
export const exactDecimal: unknown[] = evaluate(null, '9007199254740993.1200', {
  decimalOutput: 'string',
});
export const quantityJson: string = JSON.stringify(
  evaluate(null, "1.200 'mg'", { decimalOutput: 'string' }),
);
export const variable: unknown[] = compile('%value').evaluate(null, {
  variables: { value: 'hello' },
});
export const lossless: unknown[] = evaluate(parseJson('{"value": 1.50}'), 'value', {
  decimalOutput: 'string',
});
export const organization: Readonly<{ resourceType: string; id: string; name: string }> = {
  resourceType: 'Organization',
  id: 'o1',
  name: 'Acme',
};
export const withContained: Readonly<{
  resourceType: string;
  contained: readonly object[];
  managingOrganization: { reference: string };
}> = {
  resourceType: 'Patient',
  contained: [organization],
  managingOrganization: { reference: '#o1' },
};
export const managedBy: unknown[] = evaluate(withContained, 'managingOrganization.resolve().name');
export const containerReference: unknown[] = evaluate(
  organization,
  '%rootResource.managingOrganization.reference',
  { rootResource: withContained },
);

export const fractionDiagnostics: readonly unknown[] =
  analyze('@2020-01-01 + 1.5 days').diagnostics;
export const unknownFunction: readonly unknown[] = analyze('nothing()').diagnostics;
export const addedDay: unknown[] = evaluate(null, '@2020-01-01 + 1.5 days', { strict: true });

/** The code of the error that strict mode raises, or '' when the expression compiles. */
export function strictCode(expression: string): string {
  try {
    compile(expression, { strict: true });
    return '';
  } catch (error) {
    if (error instanceof FhirPathError) return error.code;
    throw error;
  }
}

/** The code of the error for a variable that is not known, or '' when the expression compiles. */
export function variableCode(expression: string): string {
  try {
    compile(expression, { knownVariables: ['limit'] });
    return '';
  } catch (error) {
    if (error instanceof FhirPathError) return error.code;
    throw error;
  }
}

export const fhirPatient: Readonly<Record<string, unknown>> = {
  resourceType: 'Patient',
  birthDate: '1974-12-25',
  _birthDate: {
    extension: [
      {
        url: 'http://hl7.org/fhir/StructureDefinition/patient-birthTime',
        valueDateTime: '1974-12-25T14:35:45-05:00',
      },
    ],
  },
  deceasedBoolean: false,
};
export const deceased: unknown[] = evaluate(fhirPatient, 'Patient.deceased', { model: r4 });
export const birthTime: unknown[] = evaluate(fhirPatient, 'Patient.birthDate.extension.value', {
  model: r4,
});
export const elementDiagnostics: readonly unknown[] = analyze('name.given1', {
  model: r4,
  inputType: 'Patient',
}).diagnostics;
export const weight: Readonly<Record<string, unknown>> = {
  resourceType: 'Observation',
  valueQuantity: { value: 185, unit: 'lbs', system: 'http://unitsofmeasure.org', code: '[lb_av]' },
};
export const weightUnit: unknown[] = evaluate(weight, 'Observation.value.unit', { model: r4 });
export const suffixedUnit: unknown[] = evaluate(weight, 'Observation.valueQuantity.unit', {
  model: r4,
  lenient: { choiceSuffix: true },
});
export const alertLabel: unknown[] = evaluate(
  { resourceType: 'DeviceAlert', label: 'SpO2 low' },
  'label',
  { model: r6, inputType: 'DeviceAlert' },
);
export const validity: Readonly<Record<string, unknown>> = {
  start: '2020-01-01',
  _start: { extension: [{ url: 'https://example.org/precision', valueString: 'day' }] },
};
export const startsLater: unknown[] = evaluate(validity, 'start > @2019', {
  model: r4,
  inputType: 'Period',
});
export const startExtension: unknown[] = evaluate(validity, 'start.extension.url', {
  model: r4,
  inputType: 'Period',
});
export const triggeredBy: string[][] = [r4, r5, r6].map((model) =>
  analyze('triggeredBy.type', { model, inputType: 'Observation' }).diagnostics.map(
    ({ code }) => code,
  ),
);
export const directory: Readonly<Record<string, unknown>> = {
  'Organization/o1': { resourceType: 'Organization', id: 'o1', name: 'Acme' },
};
export const referring: Readonly<{
  resourceType: string;
  managingOrganization: { reference: string };
}> = {
  resourceType: 'Patient',
  managingOrganization: { reference: 'Organization/o1' },
};
export const remoteName: unknown[] = await evaluateAsync(
  referring,
  'managingOrganization.resolve().name',
  { hooks: { resolve: async (reference) => directory[reference] } },
);
export const traced: string[] = [];
export const married: unknown[] = evaluate(
  { code: 'M' },
  "code.trace('code').memberOf('http://example.org/vs')",
  {
    hooks: {
      terminology: { memberOf: (coded) => coded.codings.some((coding) => coding.code === 'M') },
      trace: (event) => {
        traced.push(event.name);
      },
    },
  },
);
export const fixedDay: unknown[] = evaluate(null, 'today()', {
  now: new Date('2026-01-02T12:00:00Z'),
});
export async function cancelledCode(): Promise<string> {
  const controller = new AbortController();
  const pending = evaluateAsync(referring, 'managingOrganization.resolve()', {
    hooks: { resolve: async (reference) => directory[reference] },
    signal: controller.signal,
  });
  controller.abort();
  try {
    await pending;
    return '';
  } catch (error) {
    if (error instanceof FhirPathError) return error.code;
    throw error;
  }
}
export function limitCode(): string {
  try {
    evaluate(null, '(1 | 2 | 3).combine(4 | 5)', { limits: { maxCollectionSize: 4 } });
    return '';
  } catch (error) {
    if (error instanceof FhirPathError) return error.code;
    throw error;
  }
}

export const exact: FhirPathValue[] = evaluate(null, "1.50 | @2020-02 | 3 'mg'", {
  output: 'typed',
});
export const weighed: FhirPathValue[] = evaluate(weight, 'Observation.value', {
  model: r4,
  output: 'typed',
});

/** The FHIRPath type of a typed value, such as `System.Decimal` or `FHIR.Quantity`. */
export function typeName(value: FhirPathValue): string {
  if (isFhirPathNode(value)) {
    return value.type === undefined ? 'untyped' : `${value.type.namespace}.${value.type.name}`;
  }
  if (typeof value === 'boolean') return 'System.Boolean';
  if (typeof value === 'string') return 'System.String';
  if (typeof value === 'number') return 'System.Integer';
  if (typeof value === 'bigint') return 'System.Long';
  if (value instanceof Decimal) return 'System.Decimal';
  if (value instanceof DateValue) return 'System.Date';
  if (value instanceof DateTimeValue) return 'System.DateTime';
  if (value instanceof TimeValue) return 'System.Time';
  if (value instanceof Quantity) return 'System.Quantity';
  return 'unknown'; // a kind that a later version adds
}

export const tree: ExpressionNode = parse("name.where(given[0] = 'Ada').given");
export const fromTree: unknown[] = compile(tree).evaluate(patient);

/** The names of the %variables an expression reads, walked without recursion. */
export function variablesOf(root: ExpressionNode): string[] {
  const names = new Set<string>();
  const pending: ExpressionNode[] = [root];
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    switch (node.kind) {
      case 'Variable':
        names.add(node.name);
        break;
      case 'Member':
        pending.push(node.target);
        break;
      case 'FunctionCall':
        if (node.target !== null) pending.push(node.target);
        for (const arg of node.args) pending.push(arg);
        break;
      case 'Indexer':
        pending.push(node.target, node.index);
        break;
      case 'Binary':
        pending.push(node.left, node.right);
        break;
      case 'Unary':
      case 'TypeOperation':
        pending.push(node.operand);
        break;
      case 'This':
      case 'Index':
      case 'Total':
        if (node.target !== null) pending.push(node.target);
        break;
      default:
        break; // a literal, a name, or a kind that a later version adds
    }
  }
  return [...names].sort();
}

export const handMade: CompiledExpression = compile({
  kind: 'Member',
  target: { kind: 'Identifier', name: 'name', delimited: false, span: { start: 0, end: 4 } },
  name: 'given',
  delimited: false,
  span: { start: 0, end: 10 },
});

export const cache: CompileCache = createCompileCache({ maxSize: 500 });
export const cachedGiven: unknown[] = evaluate(patient, 'name.given', { cache });
export const cachedAgain: unknown[] = evaluate(referring, 'name.given', { cache });

/** Keep non-expression errors distinguishable from FHIRPath diagnostics. */
export function expressionError(): string {
  try {
    compile('Patient.');
    return '';
  } catch (error) {
    if (error instanceof FhirPathError) return error.format();
    throw error;
  }
}
