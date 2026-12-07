/**
 * Output adapters: how result collections are handed to the caller
 * ([T0038: output modes](https://github.com/losol/callis/blob/main/docs/tasks/T0038-public-api-completion.md#public-api-sketch),
 * [T0038d](https://github.com/losol/callis/blob/main/docs/tasks/T0038d-public-typed-output.md),
 * [ADR-0012](https://github.com/losol/callis/blob/main/docs/adr/0012-evaluation-defaults.md)).
 */
import { FhirPathEvaluationError } from '../errors/fhirpath-error.ts';
import { JsonNumber } from '../model/lossless-json.ts';
import { ModelNode } from '../model/model-node.ts';
import type { ModelTypeInfo } from '../model/model-provider.ts';
import type { Collection, Item } from '../runtime/collection.ts';
import { UCUM_URL } from '../runtime/variables.ts';
import { DateValue } from '../values/datetime/date.ts';
import { DateTimeValue } from '../values/datetime/datetime.ts';
import { TimeValue } from '../values/datetime/time.ts';
import { Decimal } from '../values/decimal/decimal.ts';
import { isCalendarUnit } from '../values/quantity/calendar-units.ts';
import { Quantity } from '../values/quantity/quantity.ts';

/**
 * - `plain`: JSON-friendly JavaScript values.
 * - `typed`: the FHIRPath values themselves ({@link FhirPathValue}), without loss.
 */
export type OutputMode = 'plain' | 'typed';

/**
 * A piece of the input in a typed result: a resource, a complex value or a FHIR primitive, with
 * its model type. Typed output returns the engine's own node, so a node can be passed back as the
 * input or a variable of another evaluation and keeps its type and the resource it came from
 * (`%resource`, `%rootResource`, `resolve()` of a contained reference).
 *
 * The node is immutable; treat {@link FhirPathNode.value} as read-only, like plain output's
 * objects. Its other fields are internal and may change.
 */
export interface FhirPathNode {
  /**
   * The JSON value: an object for a resource or complex value; a string, number, Boolean or
   * {@link JsonNumber} for a primitive. Never an array: a repeating element gives one node per
   * item. `undefined` for a FHIR primitive that has only extensions (`_birthDate` without
   * `birthDate`).
   */
  readonly value: unknown;
  /**
   * The element name the node was reached by, such as `given`; a choice element without its type
   * suffix (`value`, not `valueQuantity`). At the root, an object is named by its own
   * `resourceType`; other input is `''`, and other variable values have the variable's name.
   */
  readonly name: string;
  /**
   * The model type, such as `FHIR.HumanName`. `undefined` without a model, or for data the model
   * has no type for.
   */
  readonly type: ModelTypeInfo | undefined;
  /**
   * For a FHIR primitive, its `_name` object from the JSON, which holds `id` and `extension`
   * ([FHIR JSON](https://hl7.org/fhir/R5/json.html#primitive)). `undefined` when there is none.
   */
  readonly primitiveElement: object | undefined;
  /**
   * The System value the node converts to ([FHIR types](https://hl7.org/fhir/R5/fhirpath.html#types)):
   * a FHIR `date` becomes a {@link DateValue}, a `decimal` a {@link Decimal}, a `Quantity` with a
   * UCUM code a {@link Quantity}, a plain JSON value its System type; a resource or complex value
   * is the node itself. `undefined` for a primitive that has only extensions.
   */
  systemValue(): FhirPathValue | undefined;
}

/**
 * One item of a typed result ([N1 §4](https://hl7.org/fhirpath/N1/#navigation-model)):
 *
 * | FHIRPath value | JavaScript |
 * | --- | --- |
 * | `System.Boolean`, `System.String` | `boolean`, `string` |
 * | `System.Integer` computed by the expression (a literal, `count()`, arithmetic) | `number` |
 * | `System.Long` (STU, [T0028](https://github.com/losol/callis/blob/main/docs/tasks/T0028-stu-long.md)) | `bigint` |
 * | `System.Decimal` | {@link Decimal} |
 * | `System.Date`, `System.DateTime`, `System.Time` | {@link DateValue}, {@link DateTimeValue}, {@link TimeValue} |
 * | `System.Quantity` | {@link Quantity} |
 * | anything from the input or a variable, typed by the model or not | {@link FhirPathNode} |
 *
 * Tell them apart with `typeof` and `instanceof`; what is left is a node. Values from the input
 * stay nodes even when they are primitives, so they keep their model type and extensions; a
 * node's {@link FhirPathNode.systemValue} gives its System value.
 */
export type FhirPathValue =
  | boolean
  | string
  | number
  | bigint
  | Decimal
  | DateValue
  | DateTimeValue
  | TimeValue
  | Quantity
  | FhirPathNode;

/** How Decimals appear in plain output: as a `number` (the default) or as exact text. */
export type DecimalOutput = 'number' | 'string';

/** The output options of an evaluation. */
export interface OutputOptions {
  readonly output?: OutputMode;
  readonly decimalOutput?: DecimalOutput;
}

/** A Quantity in plain output, shaped like a FHIR `Quantity`. */
export interface PlainQuantity {
  readonly value: number | string;
  readonly unit: string;
  /** `http://unitsofmeasure.org` for a UCUM unit; absent for a calendar duration keyword. */
  readonly system?: string;
  /** The UCUM code; absent for a calendar duration keyword. */
  readonly code?: string;
}

/**
 * Converts a result collection for the caller: {@link toPlainValue} for each item, or with
 * `output: 'typed'`, {@link toTypedValue}. `decimalOutput` applies to plain output only.
 *
 * @throws {@link FhirPathEvaluationError} `eval/invalid-argument` for an unknown `output` or
 *   `decimalOutput` option, or an item that is no FHIRPath value.
 */
export function toOutput(items: Collection, options: OutputOptions = {}): unknown[] {
  const output = options.output ?? 'plain';
  const decimalOutput = options.decimalOutput ?? 'number';
  if (output !== 'plain' && output !== 'typed') {
    throw invalidOption('output', String(output));
  }
  if (decimalOutput !== 'number' && decimalOutput !== 'string') {
    throw invalidOption('decimalOutput', String(decimalOutput));
  }
  if (output === 'typed') {
    return items.map(toTypedValue);
  }
  const values: unknown[] = [];
  for (const item of items) {
    const value = toPlainValue(item, decimalOutput);
    if (value !== undefined) {
      values.push(value);
    }
  }
  return values;
}

/**
 * The plain form of one item:
 *
 * - Boolean, String and Integer as JavaScript primitives
 * - Decimal as a `number`, or as its exact text with `decimalOutput: 'string'`
 * - Date, DateTime and Time as FHIR-formatted strings, without `@`
 * - Quantity as `{ value, unit, system?, code? }`
 * - input nodes as the JSON they hold; a primitive with only extensions as its `_name` object
 * - a lossless JSON number (`parseJson()`) as the Integer or Decimal it denotes, so `1.50` is
 *   `1.5` or, with `decimalOutput: 'string'`, `'1.50'`
 *
 * A node that holds an object gives that object as it is, so one from `parseJson()` still
 * contains `JsonNumber` values, which `JSON.stringify()` writes as numbers. Undefined only for a
 * node that holds nothing.
 */
export function toPlainValue(item: Item, decimalOutput: DecimalOutput = 'number'): unknown {
  if (item instanceof ModelNode) {
    if (item.value instanceof JsonNumber) {
      return plainNumber(item.value, decimalOutput);
    }
    return item.value !== undefined ? item.value : item.primitiveElement;
  }
  if (item instanceof Decimal) {
    return plainDecimal(item, decimalOutput);
  }
  if (item instanceof DateValue || item instanceof DateTimeValue || item instanceof TimeValue) {
    return item.toString();
  }
  if (item instanceof Quantity) {
    const value = plainDecimal(item.value, decimalOutput);
    const quantity: PlainQuantity = isCalendarUnit(item.unit)
      ? { value, unit: item.unit }
      : { value, unit: item.unit, system: UCUM_URL, code: item.unit };
    return quantity;
  }
  return item;
}

/**
 * The typed form of one item: the item itself, which is one of the {@link FhirPathValue} kinds.
 * Every item the engine makes is; the check guards against a function added through the internal
 * `functions` option that returns something else, so no other object reaches the caller.
 *
 * @throws {@link FhirPathEvaluationError} `eval/invalid-argument` for any other item.
 */
export function toTypedValue(item: Item): FhirPathValue {
  if (
    typeof item === 'boolean' ||
    typeof item === 'string' ||
    typeof item === 'number' ||
    typeof item === 'bigint' ||
    item instanceof Decimal ||
    item instanceof DateValue ||
    item instanceof DateTimeValue ||
    item instanceof TimeValue ||
    item instanceof Quantity ||
    item instanceof ModelNode
  ) {
    return item;
  }
  // The message names no property of the item: it may be any host object.
  throw new FhirPathEvaluationError(
    'eval/invalid-argument',
    'A result item is not a FHIRPath value, so it cannot be returned as typed output',
  );
}

function plainDecimal(value: Decimal, decimalOutput: DecimalOutput): number | string {
  return decimalOutput === 'string' ? value.toString() : value.toNumber();
}

/** A lossless JSON number as plain output: an Integer stays a number, a Decimal follows the option. */
function plainNumber(value: JsonNumber, decimalOutput: DecimalOutput): number | string {
  const integer = value.toInteger();
  if (integer !== undefined) {
    return integer;
  }
  const decimal = value.toDecimal();
  return decimal === undefined ? value.toNumber() : plainDecimal(decimal, decimalOutput);
}

function invalidOption(name: string, value: string): FhirPathEvaluationError {
  return new FhirPathEvaluationError(
    'eval/invalid-argument',
    `The ${name} option cannot be ${JSON.stringify(value)}`,
  );
}
