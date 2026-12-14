/**
 * Finds equal items without comparing every pair, for `|`, `union()`, `intersect()`, `exclude()`,
 * `distinct()`, `isDistinct()`, `subsetOf()` and `supersetOf()`.
 *
 * Equality (`=`) is not a plain hash: an Integer equals a Decimal and a Quantity in `'1'`,
 * quantities convert units, dates respect offsets, and it is not even transitive (`1 year` equals
 * both `12 months` and `365 days`, which differ). So {@link itemEquals} still decides every
 * match, and this module only rules out pairs that it cannot call equal.
 *
 * Each item has one or more {@link Slot}s. The rule that keeps the results the same as comparing
 * every pair: **two items for which `=` is true have slots in the same family, and if these are
 * in the same group, they have the same key.** A lookup therefore compares an item with the items
 * of its own key and with the other groups in the family: with all of their items, or, for
 * quantities, with those of the key it has in the other unit. A key may be shared by items
 * that differ, which costs a comparison, but equal items must never be kept apart. When in
 * doubt, leave something out of the key.
 *
 * @see https://hl7.org/fhirpath/N1/#equals
 */
import { ModelNode } from '../model/model-node.ts';
import { temporalStart } from '../values/datetime/compare.ts';
import { parseDateTime, parseTime } from '../values/datetime/parse.ts';
import { Decimal } from '../values/decimal/decimal.ts';
import { quantityEquals } from '../values/quantity/operations.ts';
import { Quantity } from '../values/quantity/quantity.ts';
import type { UnitSystem } from '../values/quantity/unit-system.ts';
import { type Collection, EMPTY, type Item } from './collection.ts';
import type { ComparisonContext } from './comparison.ts';
import { itemEquals } from './equality.ts';
import { decimalOf, fhirQuantityJson } from './fhir-quantity.ts';
import { navigateChildren } from './navigation.ts';
import { toSystemValue } from './node-value.ts';
import { isNumber, isTemporal, toDecimal } from './operands.ts';

/**
 * Compare with every item while there are at most this many. Computing the keys costs more than a
 * few comparisons, and most collections are this small.
 */
const SCAN_LIMIT = 8;

/** How many levels of complex children below an item its key covers, such as `coding` in a code. */
const MAX_DEPTH = 2;

/**
 * The key covers the contents of complex children only where there are at most this many children,
 * so the work stays bounded for a JavaScript object graph with shared or cyclic objects too.
 */
const MAX_CHILDREN = 32;

/** How many characters of a string inside a complex value its key covers. */
const MAX_TEXT = 128;

/** Items of different families are never equal. An item can be in more than one family. */
type Family = 'text' | 'temporal' | 'quantity' | 'fhir-quantity' | 'complex';

type Key = string | number | boolean;

/** Where an item is filed, by the rule in the module notes. */
interface Slot {
  readonly family: Family;
  /** For a quantity, its unit. */
  readonly group: string;
  readonly key: Key;
  /** The value of a quantity or number that units can convert. */
  readonly amount?: number | Decimal | undefined;
}

interface Group {
  readonly items: Item[];
  readonly byKey: Map<Key, Item[]>;
  /** For a unit, how the other units looked up so far relate to it. */
  readonly relations: Map<string, UnitRelation>;
}

/**
 * How two units relate: not at all, so `=` is always undetermined; `exact` when the unit system
 * compares them without rounding; or `rounded` when `=` converts one value, which can round it.
 */
type UnitRelation = 'none' | 'exact' | 'rounded';

/**
 * A set of items to look up equal items in. Use one per operation: it belongs to the evaluation
 * whose context it was made with.
 */
export class EqualityIndex {
  readonly #ctx: ComparisonContext;
  readonly #equals: typeof itemEquals;
  readonly #items: Item[];
  /** Undefined until the index is worth making ({@link SCAN_LIMIT}). */
  #families: Map<Family, Map<string, Group>> | undefined;
  #isUsed = false;
  /** The last item that slots were computed for: an item is usually looked up, then added. */
  #last: { readonly item: Item; readonly slots: readonly Slot[] } | undefined;

  /**
   * @param items - The items to start with.
   * @param equals - Compares an item of the index, the first argument, with the one looked up. A
   *   unit system that rounds its conversions can make the order of the operands matter.
   */
  constructor(
    ctx: ComparisonContext,
    items: Collection = EMPTY,
    equals: typeof itemEquals = itemEquals,
  ) {
    this.#ctx = ctx;
    this.#equals = equals;
    this.#items = [...items];
  }

  add(item: Item): void {
    if (this.#families === undefined) {
      this.#items.push(item);
    } else {
      this.#file(this.#families, item);
    }
  }

  /**
   * Whether `=` is true for `item` and an item of the index. An undetermined comparison, such as
   * dates of different precision, is not equality
   * ([spec notes](https://github.com/losol/callis/blob/main/docs/spec-notes.md#distinct-and-isdistinct)).
   */
  has(item: Item): boolean {
    if (this.#families === undefined) {
      // The key of a complex value costs about as much as one comparison, so the index pays off from
      // the second lookup. A single one can stop at the first match.
      if (!this.#isUsed || this.#items.length <= SCAN_LIMIT) {
        this.#isUsed = true;
        return this.#includes(this.#items, item);
      }
      this.#families = new Map();
      for (const added of this.#items) {
        this.#file(this.#families, added);
      }
    }
    for (const slot of this.#slotsOf(item)) {
      for (const [name, group] of this.#families.get(slot.family) ?? []) {
        if (this.#includes(this.#candidates(slot, name, group), item)) {
          return true;
        }
      }
    }
    return false;
  }

  /** The items of the group `name` that an item with this slot can be equal to. */
  #candidates(slot: Slot, name: string, group: Group): Collection {
    if (name === slot.group) {
      return group.byKey.get(slot.key) ?? EMPTY;
    }
    if (slot.amount === undefined) {
      return group.items;
    }
    const { units } = this.#ctx;
    const relation = getOrAdd(group.relations, slot.group, () => relate(name, slot.group, units));
    if (relation === 'none') {
      return EMPTY;
    }
    // A value that is equal is the exact result of this conversion. If the result had to be rounded,
    // no Decimal in that unit is equal, and the candidates do not match either.
    const amount =
      relation === 'exact' ? units.convert(toDecimal(slot.amount), slot.group, name) : undefined;
    return amount === undefined ? group.items : (group.byKey.get(numberKey(amount)) ?? EMPTY);
  }

  #includes(candidates: Collection, item: Item): boolean {
    return candidates.some((candidate) => this.#equals(candidate, item, this.#ctx) === true);
  }

  #file(families: Map<Family, Map<string, Group>>, item: Item): void {
    for (const slot of this.#slotsOf(item)) {
      const groups = getOrAdd(families, slot.family, () => new Map<string, Group>());
      const group = getOrAdd(groups, slot.group, () => ({
        items: [],
        byKey: new Map(),
        relations: new Map(),
      }));
      group.items.push(item);
      getOrAdd(group.byKey, slot.key, () => []).push(item);
    }
  }

  #slotsOf(item: Item): readonly Slot[] {
    if (this.#last === undefined || this.#last.item !== item) {
      this.#last = { item, slots: slotsOf(item, this.#ctx) };
    }
    return this.#last.slots;
  }
}

function getOrAdd<K, V>(map: Map<K, V>, key: K, make: () => V): V {
  let value = map.get(key);
  if (value === undefined) {
    value = make();
    map.set(key, value);
  }
  return value;
}

/**
 * How two units relate. The unit system decides it for the units, whatever the values are, so the
 * value 1 stands for all
 * ([quantity equality](https://hl7.org/fhirpath/STU3/en/index.html#quantity-equality)). Asked in
 * both directions, because the index does not know which operand it looks up.
 */
function relate(a: string, b: string, units: UnitSystem): UnitRelation {
  const one = Decimal.ONE;
  const x = new Quantity(one, a);
  const y = new Quantity(one, b);
  if (quantityEquals(x, y, units) === undefined && quantityEquals(y, x, units) === undefined) {
    return 'none';
  }
  return units.compare?.(one, a, one, b) === undefined ||
    units.compare(one, b, one, a) === undefined
    ? 'rounded'
    : 'exact';
}

/**
 * The slots of an item, by the rule in the module notes. None for an input node that holds only
 * extensions: `=` is never true for it, not even for the same node.
 */
function slotsOf(item: Item, ctx: ComparisonContext): readonly Slot[] {
  const slots: Slot[] = [];
  const quantity = fhirQuantityJson(item);
  if (quantity !== undefined) {
    // Two FHIR Quantities of which one has no UCUM code compare by their values, unconverted.
    const key = numberKey(decimalOf(quantity) ?? 0);
    slots.push({ family: 'fhir-quantity', group: '', key });
  }
  const value = toSystemValue(item);
  if (value !== undefined) {
    slots.push(slotOf(value, ctx));
    if (
      typeof value === 'string' &&
      ctx.model === undefined &&
      item instanceof ModelNode &&
      item.type === undefined
    ) {
      // The model-less date convenience (operandValue()): this text also equals a date or a time.
      const temporal = parseDateTime(value) ?? parseTime(value);
      if (temporal !== undefined) {
        slots.push(slotOf(temporal, ctx));
      }
    }
  }
  return slots;
}

/** The slot of a System value. */
function slotOf(value: Item, ctx: ComparisonContext): Slot {
  if (value instanceof Quantity) {
    return quantitySlot(value.value, value.unit);
  }
  if (isTemporal(value)) {
    return { family: 'temporal', group: '', key: temporalStart(value, ctx.timezoneOffset) };
  }
  if (isNumber(value) || typeof value === 'bigint') {
    return quantitySlot(value);
  }
  return typeof value === 'object'
    ? complexSlot(value, ctx)
    : { family: 'text', group: '', key: value };
}

/**
 * A quantity, or a number, which equals the same quantity in the unit `'1'`. In one unit, only
 * equal values are equal: a unit system compares without rounding, and converts a value to its
 * own unit unchanged.
 */
function quantitySlot(value: number | bigint | Decimal, unit = '1'): Slot {
  // TODO(T0028): a Long does not convert to a Quantity yet.
  const amount = typeof value === 'bigint' ? undefined : value;
  return { family: 'quantity', group: unit, key: numberKey(value), amount };
}

/**
 * The same key for the same number: `1`, `1.0` and `1.00` all give 1. Numbers that differ only
 * after some 16 digits share a key.
 */
function numberKey(value: number | bigint | Decimal): number {
  return Number(value);
}

/**
 * The slot of a complex value. Two typed nodes compare by their elements, and any other two
 * complex values by their JSON properties, so the typed nodes are a group of their own.
 */
function complexSlot(value: object, ctx: ComparisonContext): Slot {
  const node = value instanceof ModelNode ? value : new ModelNode({ value, name: '' });
  const group = ctx.model !== undefined && node.type !== undefined ? 'typed' : 'json';
  return { family: 'complex', group, key: hashChildren(node, ctx, MAX_DEPTH) };
}

/**
 * A hash of the children of a complex value that two equal values share. Equal values have the same
 * number of equal children by each name, but not in the same order for JSON properties, so the
 * hashes of the children are added up.
 *
 * @param depth - How many levels of complex children to include the contents of.
 */
function hashChildren(node: ModelNode, ctx: ComparisonContext, depth: number): number {
  let sum = 0;
  // Without the limits of the evaluation: an item that is only looked at must not exceed them.
  const children = navigateChildren([node], { model: ctx.model });
  const isCovered = depth > 0 && children.length <= MAX_CHILDREN;
  for (const child of children) {
    if (!(child instanceof ModelNode)) {
      continue;
    }
    const value = toSystemValue(child);
    let hash = 0;
    if (value instanceof ModelNode) {
      if (isCovered && child.systemType !== 'Quantity') {
        hash = hashChildren(value, ctx, depth - 1);
      }
    } else if (value !== undefined) {
      const { family, key } = slotOf(value, ctx);
      hash = family === 'quantity' && convertsUnits(node, child, ctx) ? 0 : hashText(String(key));
    }
    sum = (sum + mix(hashText(child.name), hash)) | 0;
  }
  return sum;
}

/**
 * Whether a child, a Quantity or a number, can be equal to a Quantity with another number, through
 * unit conversion. A number can where the other value can have a Quantity: `valueInteger` and
 * `valueQuantity` are both the element `value`. Only a child of the type Quantity holds one.
 */
function convertsUnits(parent: ModelNode, child: ModelNode, ctx: ComparisonContext): boolean {
  return (
    child.systemType === 'Quantity' ||
    (parent.type !== undefined && ctx.model?.getElement(parent.type, child.name)?.isChoice === true)
  );
}

function hashText(text: string): number {
  let hash = text.length;
  for (let index = 0; index < text.length && index < MAX_TEXT; index++) {
    hash = mix(hash, text.charCodeAt(index));
  }
  return hash;
}

function mix(hash: number, value: number): number {
  const mixed = Math.imul(hash ^ value, 0x9e3779b1);
  return mixed ^ (mixed >>> 15);
}
