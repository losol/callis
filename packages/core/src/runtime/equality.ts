/**
 * The equality and equivalence kernels behind `=`, `!=`, `~` and `!~`, and behind the collection
 * functions that compare items (`distinct()`, `union()`, `in`, `contains`, …).
 *
 * Complex values are compared by their children without recursion, so data of any depth cannot
 * overflow the call stack: `=` keeps a list of the pairs left to compare, and `~` runs its
 * comparisons ({@link EquivalenceSteps}) on a stack of its own. {@link MAX_COMPARISON_DEPTH} ends
 * a comparison of two object graphs that each contain a cycle, which a host can pass although JSON
 * cannot express one ([#236](https://github.com/losol/callis/issues/236)).
 *
 * @see https://hl7.org/fhirpath/N1/#equality
 * @see https://hl7.org/fhirpath/STU3/en/index.html#equality
 */
import { FhirPathEvaluationError } from '../errors/fhirpath-error.ts';
import { ModelNode } from '../model/model-node.ts';
import { isSameType } from '../types/type-test.ts';
import { temporalEquals, temporalEquivalent } from '../values/datetime/compare.ts';
import { quantityEquals, quantityEquivalent } from '../values/quantity/operations.ts';
import { Quantity } from '../values/quantity/quantity.ts';
import {
  booleanEquals,
  booleanEquivalent,
  integerEquals,
  integerEquivalent,
  stringEquals,
  stringEquivalent,
} from '../values/string.ts';
import type { Collection, Item } from './collection.ts';
import type { ComparisonContext } from './comparison.ts';
import { fhirQuantityEquals, fhirQuantityEquivalent, fhirQuantityPair } from './fhir-quantity.ts';
import { navigateChildren } from './navigation.ts';
import {
  asQuantity,
  isComplex,
  isNumber,
  isTemporal,
  operandValue,
  toDecimal,
} from './operands.ts';

/**
 * The deepest level of nested complex values that one comparison reaches, the compared items being
 * level 1. Deeper values raise `eval/limit-exceeded`. Far above any real document, and low enough
 * that a comparison of two cyclic object graphs ends within milliseconds.
 */
export const MAX_COMPARISON_DEPTH = 10_000;

/**
 * The deepest nesting of arrays directly inside arrays (`[[1]]`) in a property value that is
 * compared. FHIR JSON never nests arrays. The functions that flatten them use one stack frame per
 * level, which this bounds for an array that contains itself.
 */
export const MAX_ARRAY_NESTING = 1_000;

/**
 * An equivalence in progress. It yields each comparison of nested complex values that it needs,
 * and is resumed with its result, so that {@link finishEquivalence} can run any depth of them
 * without recursion. Never run nested steps with `yield*`: that resumes them on the call stack.
 */
export type EquivalenceSteps = Generator<EquivalenceSteps, boolean, boolean>;

/**
 * Model-specific equivalence of two complex values, such as FHIR's rules for `Coding` and
 * `CodeableConcept` ([R5 §2.1.9.1.6](https://hl7.org/fhir/R5/fhirpath.html#changes), T0020).
 *
 * It is called for every pair of input nodes holding complex values of the same model type that
 * `~` compares, including those nested inside other complex values, and also when both hold the
 * same JSON object: a model's rule can make a value not equivalent to itself, as a
 * `CodeableConcept` without codings is. Return `true` or `false` to decide, the steps of a rule
 * that compares nested values, or undefined to fall back to the default: the same JSON object is
 * equivalent, and otherwise all child properties are, recursively. `=` never calls it.
 */
export type ModelEquivalence = (
  left: ModelNode,
  right: ModelNode,
  ctx: EquivalenceContext,
) => boolean | EquivalenceSteps | undefined;

/**
 * What the equivalence kernels read from an evaluation: the {@link ComparisonContext}, plus an
 * optional {@link ModelEquivalence}, which T0020 supplies for FHIR.
 */
export interface EquivalenceContext extends ComparisonContext {
  readonly modelEquivalence?: ModelEquivalence | undefined;
}

/**
 * Equality (`=`) of two items ([N1 §6.1.1](https://hl7.org/fhirpath/N1/#equals)).
 *
 * | Operands | Equal when |
 * | --- | --- |
 * | String | the same code units, case-sensitive |
 * | Integer, Decimal | the same value, ignoring trailing zeros; an Integer converts to a Decimal |
 * | Boolean | the same value |
 * | Date, DateTime, Time | the same at every precision, respecting offsets; a Date converts to a DateTime |
 * | Quantity | the same in a common unit; an Integer or Decimal converts to a Quantity with unit `'1'` |
 * | complex values | the same JSON object, or all child properties equal, recursively |
 * | other combinations | never: the result is `false` |
 *
 * Input nodes are compared by their System values, including the model-less date convenience
 * ({@link operandValue}). Two FHIR Quantities of which one has no UCUM code compare by their
 * `code` or `unit` and their values ({@link fhirQuantityPair}).
 *
 * @returns `true` or `false`, or undefined (empty) when equality cannot be determined: date/time
 *   values with different precisions, quantities whose units cannot be related, complex values
 *   with such a child, or an input node that has only extensions.
 * @throws {@link FhirPathEvaluationError} `eval/limit-exceeded` for complex values nested deeper
 *   than {@link MAX_COMPARISON_DEPTH}, such as two object graphs with a cycle.
 */
export function itemEquals(left: Item, right: Item, ctx: ComparisonContext): boolean | undefined {
  const quantities = fhirQuantityPair(left, right);
  if (quantities !== undefined) {
    return fhirQuantityEquals(quantities);
  }
  const a = operandValue(left, right, ctx.model);
  const b = operandValue(right, left, ctx.model);
  if (a === undefined || b === undefined) {
    return undefined;
  }
  if (typeof a === 'string') {
    return typeof b === 'string' && stringEquals(a, b);
  }
  if (typeof a === 'boolean') {
    return typeof b === 'boolean' && booleanEquals(a, b);
  }
  if (typeof a === 'number' && typeof b === 'number') {
    return integerEquals(a, b);
  }
  // TODO(T0028): add Integer → Long and Long → Decimal conversions.
  if (typeof a === 'bigint' || typeof b === 'bigint') {
    return a === b;
  }
  if (isNumber(a) && isNumber(b)) {
    return toDecimal(a).equals(toDecimal(b));
  }
  if (a instanceof Quantity || b instanceof Quantity) {
    const quantityA = asQuantity(a);
    const quantityB = asQuantity(b);
    return quantityA !== undefined && quantityB !== undefined
      ? quantityEquals(quantityA, quantityB, ctx.units)
      : false;
  }
  if (isTemporal(a) && isTemporal(b)) {
    return temporalEquals(a, b, ctx.timezoneOffset);
  }
  if (isComplex(a) && isComplex(b)) {
    return complexEquals(a, b, ctx);
  }
  return false;
}

/**
 * Equivalence (`~`) of two items ([N1 §6.1.2](https://hl7.org/fhirpath/N1/#equivalent)). Like
 * {@link itemEquals}, except:
 *
 * - Strings ignore case and treat every kind of whitespace alike
 *   ([string equivalence](https://hl7.org/fhirpath/N1/#string-equivalence)).
 * - Decimals are compared after rounding to the precision of the less precise operand.
 * - Date/time values with different precisions are not equivalent.
 * - Calendar years and months are equivalent to `'a'` and `'mo'`.
 * - Complex values go through `ctx.modelEquivalence` first, then compare their child properties
 *   for equivalence, recursively, regardless of the order of repeating items.
 *
 * Never undetermined: where equality is empty, equivalence is `false`. Two input nodes that both
 * have only extensions are equivalent; one such node and any other item are not.
 *
 * @throws {@link FhirPathEvaluationError} `eval/limit-exceeded`, as {@link itemEquals}.
 */
export function itemEquivalent(left: Item, right: Item, ctx: EquivalenceContext): boolean {
  const quantities = fhirQuantityPair(left, right);
  if (quantities !== undefined) {
    return fhirQuantityEquivalent(quantities);
  }
  const a = operandValue(left, right, ctx.model);
  const b = operandValue(right, left, ctx.model);
  if (a === undefined || b === undefined) {
    return a === b;
  }
  if (typeof a === 'string') {
    return typeof b === 'string' && stringEquivalent(a, b);
  }
  if (typeof a === 'boolean') {
    return typeof b === 'boolean' && booleanEquivalent(a, b);
  }
  if (typeof a === 'number' && typeof b === 'number') {
    return integerEquivalent(a, b);
  }
  // TODO(T0028): add Integer → Long and Long → Decimal conversions.
  if (typeof a === 'bigint' || typeof b === 'bigint') {
    return a === b;
  }
  if (isNumber(a) && isNumber(b)) {
    return toDecimal(a).equivalent(toDecimal(b));
  }
  if (a instanceof Quantity || b instanceof Quantity) {
    const quantityA = asQuantity(a);
    const quantityB = asQuantity(b);
    return (
      quantityA !== undefined &&
      quantityB !== undefined &&
      quantityEquivalent(quantityA, quantityB, ctx.units)
    );
  }
  if (isTemporal(a) && isTemporal(b)) {
    return temporalEquivalent(a, b, ctx.timezoneOffset);
  }
  if (isComplex(a) && isComplex(b)) {
    const equal = complexEquivalence(a, b, ctx);
    return typeof equal === 'boolean' ? equal : finishEquivalence(equal, 1);
  }
  return false;
}

/**
 * Equality (`=`) of two collections ([N1 §6.1.1](https://hl7.org/fhirpath/N1/#equals), as
 * clarified in [3.0.0](https://hl7.org/fhirpath/STU3/en/index.html#-equals)): the items are
 * compared pairwise, in order.
 *
 * @returns undefined (empty) if either collection is empty; `false` if the lengths differ or any
 *   pair is not equal; `true` if every pair is equal; otherwise undefined.
 */
export function equals(
  left: Collection,
  right: Collection,
  ctx: ComparisonContext,
): boolean | undefined {
  const count = left.length;
  if (count === 0 || right.length === 0) {
    return undefined;
  }
  if (count !== right.length) {
    return false;
  }
  let result: boolean | undefined = true;
  for (let index = 0; index < count; index++) {
    const a = left[index];
    const b = right[index];
    // Always defined: collections never hold undefined. The check satisfies noUncheckedIndexedAccess.
    if (a === undefined || b === undefined) {
      continue;
    }
    const equal = itemEquals(a, b, ctx);
    if (equal === false) {
      return false;
    }
    if (equal === undefined) {
      result = undefined;
    }
  }
  return result;
}

/**
 * Equivalence (`~`) of two collections ([N1 §6.1.2](https://hl7.org/fhirpath/N1/#equivalent)):
 * the same number of items, and each item of one paired with a different, equivalent item of the
 * other, in any order. `{} ~ {}` is `true`; an empty collection is not equivalent to a non-empty
 * one.
 */
export function equivalent(left: Collection, right: Collection, ctx: EquivalenceContext): boolean {
  const count = left.length;
  if (count !== right.length) {
    return false;
  }
  if (count === 0) {
    return true;
  }
  if (count === 1) {
    const a = left[0];
    const b = right[0];
    return a !== undefined && b !== undefined && itemEquivalent(a, b, ctx);
  }
  return (
    alignedEquivalent(left, right, ctx) || finishEquivalence(pairingSteps(left, right, ctx), 0)
  );
}

/**
 * {@link itemEquivalent} as a step of a larger comparison: the result, or for nested complex values
 * the steps that find it, for the caller to yield.
 */
export function itemEquivalence(
  left: Item,
  right: Item,
  ctx: EquivalenceContext,
): boolean | EquivalenceSteps {
  return isNested(left) && isNested(right)
    ? complexEquivalence(left, right, ctx)
    : itemEquivalent(left, right, ctx);
}

/**
 * Whether an item is a complex value whose children are compared, so that comparing it has to be
 * left to the list or the stack of the comparison it is part of. Not a FHIR Quantity: two of those
 * compare by their units and values ({@link fhirQuantityPair}), and one of them and another
 * complex value by JSON properties at most, below which every node is untyped.
 */
function isNested(item: Item): boolean {
  return item instanceof ModelNode && item.systemType !== 'Quantity' && item.systemValue() === item;
}

/**
 * Whether the items are primitives that are equivalent in the order they have, which needs no
 * search for a pairing. `false` says nothing: the items may still pair up in another order.
 */
function alignedEquivalent(left: Collection, right: Collection, ctx: EquivalenceContext): boolean {
  let index = 0;
  for (const a of left) {
    const b = right[index++];
    if (b === undefined || isNested(a) || !itemEquivalent(a, b, ctx)) {
      return false;
    }
  }
  return true;
}

/**
 * Runs a comparison and the nested comparisons it yields, each on top of the ones waiting for it
 * on an explicit stack. `depth` is the level of the two values whose children `steps` compares, 0
 * when it compares the items themselves.
 *
 * @throws {@link FhirPathEvaluationError} `eval/limit-exceeded` beyond {@link MAX_COMPARISON_DEPTH}.
 */
function finishEquivalence(steps: EquivalenceSteps, depth: number): boolean {
  const waiting: EquivalenceSteps[] = [];
  let current = steps;
  // What the current comparison is resumed with; ignored when it starts.
  let result = false;
  for (;;) {
    const step = current.next(result);
    if (step.done !== true) {
      waiting.push(current);
      // The steps now started compare the children of values at `depth + waiting.length`.
      checkDepth(depth + waiting.length + 1);
      current = step.value;
      continue;
    }
    result = step.value;
    const next = waiting.pop();
    if (next === undefined) {
      return result;
    }
    current = next;
  }
}

function checkDepth(depth: number): void {
  if (depth > MAX_COMPARISON_DEPTH) {
    throw new FhirPathEvaluationError(
      'eval/limit-exceeded',
      `Expected to compare values of at most ${MAX_COMPARISON_DEPTH} levels`,
    );
  }
}

/**
 * The JSON object behind a complex value: the value of an input node, or the item itself for
 * other objects. Undefined for anything that is not a JSON object.
 */
function jsonObjectOf(item: Item): Readonly<Record<string, unknown>> | undefined {
  const value: unknown = item instanceof ModelNode ? item.value : item;
  return isJsonObject(value) ? value : undefined;
}

function isJsonObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Whether a JSON property value gives navigation at least one item. */
function hasItems(value: unknown, nesting = 0): boolean {
  if (Array.isArray(value)) {
    checkArrayNesting(nesting);
    // Own indices only: `some()` would also visit indices a sparse array inherits.
    for (let position = 0; position < value.length; position++) {
      if (Object.hasOwn(value, position) && hasItems(value[position], nesting + 1)) {
        return true;
      }
    }
    return false;
  }
  return value !== null && value !== undefined;
}

function checkArrayNesting(nesting: number): void {
  if (nesting > MAX_ARRAY_NESTING) {
    throw new FhirPathEvaluationError(
      'eval/limit-exceeded',
      `Expected to compare arrays nested at most ${MAX_ARRAY_NESTING} levels`,
    );
  }
}

/**
 * The names of the properties both objects have values for, or undefined if they differ in which
 * properties have values. As in navigation, `null`, a missing property and an empty array all mean
 * "no value", and the order of the properties does not matter.
 */
function sharedPropertyNames(
  left: Readonly<Record<string, unknown>>,
  right: Readonly<Record<string, unknown>>,
): string[] | undefined {
  const names: string[] = [];
  // Own keys, not Object.entries(), which allocates a pair per property: this is the hot spot of
  // comparing large objects.
  for (const name of Object.keys(left)) {
    if (hasItems(left[name])) {
      names.push(name);
    }
  }
  let rightCount = 0;
  for (const name of Object.keys(right)) {
    if (hasItems(right[name])) {
      if (!(Object.hasOwn(left, name) && hasItems(left[name]))) {
        return undefined;
      }
      rightCount++;
    }
  }
  return rightCount === names.length ? names : undefined;
}

/**
 * The children of a typed node by element name, from model navigation
 * ([T0018: navigation rules](https://github.com/losol/callis/blob/main/docs/tasks/T0018-model-aware-evaluation.md#navigation-rules)),
 * so a FHIR `date` child compares as a Date and a choice element by its one value. Undefined
 * without a model or for an untyped node, which compare by their JSON properties instead.
 */
function typedChildren(
  item: Item,
  ctx: ComparisonContext,
): ReadonlyMap<string, Collection> | undefined {
  if (ctx.model === undefined || !(item instanceof ModelNode) || item.type === undefined) {
    return undefined;
  }
  const groups = new Map<string, Item[]>();
  for (const child of navigateChildren([item], ctx)) {
    const name = child instanceof ModelNode ? child.name : '';
    const group = groups.get(name);
    if (group === undefined) {
      groups.set(name, [child]);
    } else {
      group.push(child);
    }
  }
  return groups;
}

/**
 * Whether both items are typed nodes of different model types. Complex values of different types
 * are never equal, as [N1 §6.1.1](https://hl7.org/fhirpath/N1/#equals) requires operands of the
 * same type (no model type converts to another): a `Patient` and a `Practitioner` with the same
 * `id` differ, even though their populated elements coincide, and so do a `HumanName` and an
 * `Address` that happen to share one JSON object. Checked before anything else, so that the
 * object-identity shortcut never applies across types.
 */
function differentModelTypes(a: Item, b: Item): boolean {
  return (
    a instanceof ModelNode &&
    b instanceof ModelNode &&
    a.type !== undefined &&
    b.type !== undefined &&
    !isSameType(a.type, b.type)
  );
}

/** The names of the elements two typed nodes have values for, or undefined if they differ. */
function sharedElements(
  left: ReadonlyMap<string, Collection>,
  right: ReadonlyMap<string, Collection>,
): string[] | undefined {
  const names = [...left.keys()];
  return left.size === right.size && names.every((name) => right.has(name)) ? names : undefined;
}

/**
 * The items a child property gives in model-less navigation: arrays are flattened and `null` is
 * skipped, and every value is an untyped input node.
 */
function childItems(owner: Item, json: Readonly<Record<string, unknown>>, name: string): Item[] {
  const parent = owner instanceof ModelNode ? owner : undefined;
  const items: Item[] = [];
  appendChildItems(items, json[name], name, parent, undefined, 0);
  return items;
}

function appendChildItems(
  items: Item[],
  value: unknown,
  name: string,
  parent: ModelNode | undefined,
  index: number | undefined,
  nesting: number,
): void {
  if (value === null || value === undefined) {
    return;
  }
  if (Array.isArray(value)) {
    checkArrayNesting(nesting);
    for (let position = 0; position < value.length; position++) {
      // Skip holes, so a sparse array never reads an index it inherits.
      if (Object.hasOwn(value, position)) {
        appendChildItems(items, value[position], name, parent, position, nesting + 1);
      }
    }
    return;
  }
  items.push(new ModelNode({ value, name, parent, index }));
}

/** Two complex values left to compare, and their level below the compared items. */
interface ComplexPair {
  readonly left: Item;
  readonly right: Item;
  readonly depth: number;
}

/**
 * Equality of complex values: all child properties equal, recursively
 * ([N1 §6.1.1](https://hl7.org/fhirpath/N1/#equals)), so equality of every pair of nested values
 * that correspond. One unequal pair decides the result, and otherwise one undetermined pair does,
 * whatever the order, so the pairs wait in a list: the primitive children of a value are compared
 * before its complex ones, which are then taken depth first, in order.
 */
function complexEquals(left: Item, right: Item, ctx: ComparisonContext): boolean | undefined {
  let result: boolean | undefined = true;
  const pending: ComplexPair[] = [{ left, right, depth: 1 }];
  for (let pair = pending.pop(); pair !== undefined; pair = pending.pop()) {
    checkDepth(pair.depth);
    const nested: ComplexPair[] = [];
    const equal = childrenEqual(pair, nested, ctx);
    if (equal === false) {
      return false;
    }
    if (equal === undefined) {
      result = undefined;
    }
    for (let next = nested.pop(); next !== undefined; next = nested.pop()) {
      pending.push(next);
    }
  }
  return result;
}

/**
 * Equality of two complex values as far as their primitive children decide it; the pairs of their
 * complex children are added to `nested`. Repeating children compare in order. With a model, two
 * typed nodes of the same model type compare by their elements, and nodes of different types are
 * not equal, whatever JSON they hold; otherwise the JSON properties are compared.
 */
function childrenEqual(
  pair: ComplexPair,
  nested: ComplexPair[],
  ctx: ComparisonContext,
): boolean | undefined {
  const { left: a, right: b, depth } = pair;
  if (differentModelTypes(a, b)) {
    return false;
  }
  const left = jsonObjectOf(a);
  const right = jsonObjectOf(b);
  if (left === undefined || right === undefined) {
    return a === b;
  }
  if (left === right) {
    return true;
  }
  const typedLeft = typedChildren(a, ctx);
  const typedRight = typedChildren(b, ctx);
  const typed = typedLeft !== undefined && typedRight !== undefined;
  const names = typed ? sharedElements(typedLeft, typedRight) : sharedPropertyNames(left, right);
  if (names === undefined) {
    return false;
  }
  let result: boolean | undefined = true;
  for (const name of names) {
    const leftItems = typed ? (typedLeft.get(name) ?? []) : childItems(a, left, name);
    const rightItems = typed ? (typedRight.get(name) ?? []) : childItems(b, right, name);
    if (leftItems.length !== rightItems.length) {
      return false;
    }
    let index = 0;
    for (const leftItem of leftItems) {
      const rightItem = rightItems[index++];
      // Always defined: the lengths are the same. The check satisfies noUncheckedIndexedAccess.
      if (rightItem === undefined) {
        continue;
      }
      if (isNested(leftItem) && isNested(rightItem)) {
        nested.push({ left: leftItem, right: rightItem, depth: depth + 1 });
        continue;
      }
      const equal = itemEquals(leftItem, rightItem, ctx);
      if (equal === false) {
        return false;
      }
      if (equal === undefined) {
        result = undefined;
      }
    }
  }
  return result;
}

/**
 * Equivalence of complex values: the model's rule if it decides, otherwise all child properties
 * equivalent, recursively ([N1 §6.1.2](https://hl7.org/fhirpath/N1/#equivalent)). Repeating
 * children compare regardless of order. Typed nodes compare by their elements, as for `=`
 * ({@link childrenEqual}).
 */
function complexEquivalence(a: Item, b: Item, ctx: EquivalenceContext): boolean | EquivalenceSteps {
  if (differentModelTypes(a, b)) {
    return false;
  }
  const left = jsonObjectOf(a);
  const right = jsonObjectOf(b);
  if (left === undefined || right === undefined) {
    return a === b;
  }
  // Before the identity shortcut: the model's rule decides even for one shared JSON object.
  if (ctx.modelEquivalence !== undefined && a instanceof ModelNode && b instanceof ModelNode) {
    const decided = ctx.modelEquivalence(a, b, ctx);
    if (decided !== undefined) {
      return decided;
    }
  }
  if (left === right) {
    return true;
  }
  const typedLeft = typedChildren(a, ctx);
  const typedRight = typedChildren(b, ctx);
  const typed = typedLeft !== undefined && typedRight !== undefined;
  const names = typed ? sharedElements(typedLeft, typedRight) : sharedPropertyNames(left, right);
  if (names === undefined) {
    return false;
  }
  const nested: CollectionPair[] = [];
  for (const name of names) {
    const leftItems = typed ? (typedLeft.get(name) ?? []) : childItems(a, left, name);
    const rightItems = typed ? (typedRight.get(name) ?? []) : childItems(b, right, name);
    if (!childrenEquivalent(leftItems, rightItems, nested, ctx)) {
      return false;
    }
  }
  return nestedEquivalence(nested, ctx);
}

/** The items of two children of the same name, left to compare. */
export type CollectionPair = readonly [left: Collection, right: Collection];

/**
 * Compares the items of two children of the same name, as far as that needs no steps: `false` when
 * they are not equivalent, and otherwise `true`, with the pair added to `nested` when
 * {@link nestedEquivalence} has to decide. So, as for `=`, a primitive child that differs ends the
 * comparison before anything nested is compared, and a value without nested ones needs no steps.
 */
export function childrenEquivalent(
  left: Collection,
  right: Collection,
  nested: CollectionPair[],
  ctx: EquivalenceContext,
): boolean {
  if (left.length !== right.length) {
    return false;
  }
  const a = left[0];
  const b = right[0];
  if (a === undefined || b === undefined) {
    return true;
  }
  if (left.length === 1 && !(isNested(a) && isNested(b))) {
    return itemEquivalent(a, b, ctx);
  }
  if (left.length === 1 || !alignedEquivalent(left, right, ctx)) {
    nested.push([left, right]);
  }
  return true;
}

/** Whether every pair that {@link childrenEquivalent} left to compare is equivalent. */
export function nestedEquivalence(
  nested: readonly CollectionPair[],
  ctx: EquivalenceContext,
): boolean | EquivalenceSteps {
  return nested.length === 0 || nestedSteps(nested, ctx);
}

function* nestedSteps(
  nested: readonly CollectionPair[],
  ctx: EquivalenceContext,
): EquivalenceSteps {
  for (const [left, right] of nested) {
    // A pairing belongs to the level of these children, so it runs here, with yield*; each
    // comparison of items, its own or the pairing's, is one level deeper and is yielded.
    if (left.length === 1) {
      const step = pairEquivalence(left[0], right[0], ctx);
      if (!(typeof step === 'boolean' ? step : yield step)) {
        return false;
      }
    } else if (!(yield* pairingSteps(left, right, ctx))) {
      return false;
    }
  }
  return true;
}

/** {@link itemEquivalence} of two items read by index, which are always defined. */
function pairEquivalence(
  a: Item | undefined,
  b: Item | undefined,
  ctx: EquivalenceContext,
): boolean | EquivalenceSteps {
  return a !== undefined && b !== undefined && itemEquivalence(a, b, ctx);
}

/**
 * Whether every item of `left` can be paired with a different, equivalent item of `right`, both of
 * the same length: a perfect matching between the two collections.
 *
 * Equivalence is not transitive: decimals round to the less precise operand, so `1 ~ 1.2` and
 * `1 ~ 1.4` are true but `1.2 ~ 1.4` is false. Pairing each item with the first free equivalent
 * item can therefore fail where another pairing succeeds: `(1 | 1.2) ~ (1.2 | 1.4)` is true. The
 * greedy pass handles the usual case, and augmenting paths place the items it could not.
 */
function* pairingSteps(
  left: Collection,
  right: Collection,
  ctx: EquivalenceContext,
): EquivalenceSteps {
  const count = left.length;
  // Not memoized: the kernels are pure, and a table of pair results would need memory quadratic
  // in the collection size.
  const pairs = (leftIndex: number, rightIndex: number): boolean | EquivalenceSteps =>
    pairEquivalence(left[leftIndex], right[rightIndex], ctx);
  const leftMatch = new Int32Array(count).fill(-1);
  const rightMatch = new Int32Array(count).fill(-1);
  const unmatched: number[] = [];
  for (let leftIndex = 0; leftIndex < count; leftIndex++) {
    let rightIndex = 0;
    for (; rightIndex < count; rightIndex++) {
      if (rightMatch[rightIndex] !== -1) {
        continue;
      }
      const step = pairs(leftIndex, rightIndex);
      if (typeof step === 'boolean' ? step : yield step) {
        break;
      }
    }
    if (rightIndex < count) {
      leftMatch[leftIndex] = rightIndex;
      rightMatch[rightIndex] = leftIndex;
    } else {
      unmatched.push(leftIndex);
    }
  }
  for (const leftIndex of unmatched) {
    if (!(yield* augment(leftIndex, count, pairs, leftMatch, rightMatch))) {
      return false;
    }
  }
  return true;
}

/**
 * Pairs the unmatched left item `start` by finding an augmenting path breadth-first: a chain of
 * equivalent pairs that ends at a free right item, along which every pairing shifts by one.
 */
function* augment(
  start: number,
  count: number,
  pairs: (leftIndex: number, rightIndex: number) => boolean | EquivalenceSteps,
  leftMatch: Int32Array,
  rightMatch: Int32Array,
): EquivalenceSteps {
  // For each right item reached, the left item it was reached from.
  const reachedFrom = new Int32Array(count).fill(-1);
  const queue = [start];
  for (let head = 0; head < queue.length; head++) {
    const leftIndex = queue[head] ?? start;
    for (let rightIndex = 0; rightIndex < count; rightIndex++) {
      if (reachedFrom[rightIndex] !== -1) {
        continue;
      }
      const step = pairs(leftIndex, rightIndex);
      if (!(typeof step === 'boolean' ? step : yield step)) {
        continue;
      }
      reachedFrom[rightIndex] = leftIndex;
      const owner = rightMatch[rightIndex] ?? -1;
      if (owner !== -1) {
        queue.push(owner);
        continue;
      }
      // A free right item: shift every pairing along the path back to `start`.
      let free = rightIndex;
      while (free !== -1) {
        const from = reachedFrom[free] ?? start;
        const next = from === start ? -1 : (leftMatch[from] ?? -1);
        rightMatch[free] = from;
        leftMatch[from] = free;
        free = next;
      }
      return true;
    }
  }
  return false;
}
