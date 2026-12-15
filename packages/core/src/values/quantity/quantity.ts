import { FhirPathEvaluationError } from '../../errors/fhirpath-error.ts';
import { Decimal } from '../decimal/decimal.ts';
import { CALENDAR_UNITS, normalizeCalendarUnit } from './calendar-units.ts';

/**
 * Immutable `System.Quantity`: a Decimal value and a unit, a UCUM code or a calendar duration
 * keyword ([N1 §2.1.4](https://hl7.org/fhirpath/N1/#quantity)). Unit validity is deliberately
 * delegated to the unit system (`UnitSystem`).
 */
export class Quantity {
  /** The value, exact. */
  readonly value: Decimal;
  /**
   * The unit: a UCUM code (`mg`, `[lb_av]`, `1` for a unitless quantity) or a calendar duration
   * keyword in its singular form (`year`, `week`, `day`, …).
   */
  readonly unit: string;

  /**
   * A quantity of `value` in `unit`, `'1'` by default. A plural calendar keyword (`days`) is
   * stored in its singular form.
   *
   * @throws {@link FhirPathEvaluationError} `eval/invalid-argument` when `value` is not a
   *   {@link Decimal} of this copy of `@callis/core`, or `unit` is not a string, as JavaScript
   *   callers can pass. A unit system that returns another copy's Decimal raises this too.
   */
  constructor(value: Decimal, unit: string = '1') {
    if (!(value instanceof Decimal) || typeof unit !== 'string') {
      throw new FhirPathEvaluationError(
        'eval/invalid-argument',
        'Expected a Quantity of a Decimal value and a string unit; a Decimal from another copy of @callis/core, such as one a unit system returns, does not count',
      );
    }
    this.value = value;
    this.unit = normalizeCalendarUnit(unit);
    Object.freeze(this);
  }

  /** FHIRPath quantity text, with singular calendar keywords and quoted UCUM codes.
   * @see https://hl7.org/fhirpath/N1/#tostring-string
   */
  toString(): string {
    const calendar = CALENDAR_UNITS.some((unit) => unit === this.unit);
    const unit = calendar
      ? this.unit
      : `'${this.unit.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\r/g, '\\r').replace(/\n/g, '\\n').replace(/\t/g, '\\t').replace(/\f/g, '\\f')}'`;
    return `${this.value.toString()} ${unit}`;
  }
}

/** The characters that `Quantity.toString()` escapes in a quoted unit, each with a backslash. */
const ESCAPED: ReadonlySet<string> = new Set("\\'\r\n\t\f");

/**
 * The length of `quantity.toString()` in UTF-16 code units, without building its unit. A unit can be
 * as long as any String, since `toQuantity()` takes it from one, and escaping can double it.
 */
export function quantityTextLength(quantity: Quantity): number {
  const { unit, value } = quantity;
  let length = value.toString().length + 1 + unit.length;
  if (!CALENDAR_UNITS.some((calendar) => calendar === unit)) {
    length += 2;
    for (const character of unit) {
      if (ESCAPED.has(character)) {
        length++;
      }
    }
  }
  return length;
}
