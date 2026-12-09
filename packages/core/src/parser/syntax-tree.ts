/**
 * Syntax trees as values
 * ([T0038c](https://github.com/losol/callis/blob/main/docs/tasks/T0038c-public-parser-cache.md#decisions)):
 * walking a tree, freezing the trees the public API returns, and checking and copying the trees a
 * host builds by hand, which `compile()` and `analyze()` take too.
 *
 * A hand-made tree is untrusted input. {@link copyTree} checks it with an explicit stack, so a tree
 * of any depth raises `syntax/nesting-limit` rather than a `RangeError`, and copies it, so the
 * engine reads each field once and the host cannot change what it compiled.
 */
import { assertNever } from '../errors/assert-never.ts';
import { describeValue } from '../errors/describe-value.ts';
import { FhirPathEvaluationError, FhirPathSyntaxError } from '../errors/fhirpath-error.ts';
import { LineTable } from '../lexer/line-table.ts';
import type { BinaryOperator, ExpressionNode, NodeSpan, TypeSpecifierNode } from './ast.ts';
import { MAX_NESTING_DEPTH, parse } from './parser.ts';

/** The direct sub-expressions of a node, in source order. */
export function childNodes(node: ExpressionNode): readonly ExpressionNode[] {
  switch (node.kind) {
    case 'Literal':
    case 'Identifier':
    case 'Variable':
      return [];
    case 'Member':
      return [node.target];
    case 'FunctionCall':
      return node.target === null ? node.args : [node.target, ...node.args];
    case 'Indexer':
      return [node.target, node.index];
    case 'Unary':
      return [node.operand];
    case 'Binary':
      return [node.left, node.right];
    case 'TypeOperation':
      return [node.operand];
    case 'This':
    case 'Index':
    case 'Total':
      return node.target === null ? [] : [node.target];
    default:
      return assertNever(node, 'expression node');
  }
}

/**
 * Freezes a tree that has just been made, with every node, span and array in it, so that the
 * public API can return it. The tree must not be shared yet.
 */
export function freezeTree(root: ExpressionNode): void {
  const pending: ExpressionNode[] = [root];
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    Object.freeze(node.span);
    if (node.kind === 'FunctionCall') {
      Object.freeze(node.args);
    } else if (node.kind === 'TypeOperation') {
      Object.freeze(node.type.identifiers);
      Object.freeze(node.type.span);
      Object.freeze(node.type);
    }
    Object.freeze(node);
    // A loop rather than push(...): a call can have more arguments than a function call takes.
    for (const child of childNodes(node)) {
      pending.push(child);
    }
  }
}

/**
 * A copy of a tree built by hand, after checking that it is one: a tree of nodes as the parser
 * makes them, with own properties only and no other property, each node an object of its own, no
 * deeper than 1,000 levels. A literal's `raw` text must be that literal, as the parser writes it,
 * with its decoded `value`, `unit` and `number`. The copy keeps the spans, and is not frozen.
 *
 * @throws {@link FhirPathSyntaxError} `syntax/nesting-limit` for a tree deeper than 1,000 levels,
 *   before anything walks it recursively.
 * @throws {@link FhirPathEvaluationError} `eval/invalid-argument` for anything else that is not a
 *   syntax tree, also a node that appears twice in it, which would make it a graph.
 */
export function copyTree(value: unknown): ExpressionNode {
  const seen = new Set<object>();
  const frames: Frame[] = [openNode(value, 'the syntax tree', 1, seen)];
  for (let frame = frames.at(-1); frame !== undefined; frame = frames.at(-1)) {
    const child = frame.children[frame.copies.length];
    if (child !== undefined) {
      frames.push(openNode(child.value, child.what, frames.length + 1, seen));
      continue;
    }
    frames.pop();
    let next = 0;
    const copy = frame.make(() => {
      const made = frame.copies[next++];
      // Unreachable: a node is made once all its children are.
      if (made === undefined) throw invalid('Expected a copy of every sub-expression');
      return made;
    });
    const parent = frames.at(-1);
    if (parent === undefined) {
      return copy;
    }
    parent.copies.push(copy);
  }
  // Unreachable: the loop returns when it makes the root.
  throw invalid('Expected a syntax tree');
}

/** A node being copied: its sub-expressions, the copies made of them so far, and its own maker. */
interface Frame {
  readonly children: readonly Child[];
  readonly copies: ExpressionNode[];
  /** Makes the copy of the node; `next()` gives the copies of its children in order. */
  readonly make: (next: () => ExpressionNode) => ExpressionNode;
}

/** A sub-expression as the host gave it, and how to name it in an error. */
interface Child {
  readonly value: unknown;
  readonly what: string;
}

/** The properties of each kind of node. */
const NODE_KEYS: ReadonlyMap<string, readonly string[]> = new Map([
  ['Literal', ['type', 'raw', 'value', 'unit', 'number']],
  ['Identifier', ['name', 'delimited']],
  ['Member', ['target', 'name', 'delimited']],
  ['FunctionCall', ['target', 'name', 'delimited', 'args']],
  ['Indexer', ['target', 'index']],
  ['Unary', ['op', 'operand']],
  ['Binary', ['op', 'left', 'right']],
  ['TypeOperation', ['op', 'operand', 'type']],
  ['Variable', ['name']],
  ['This', ['target']],
  ['Index', ['target']],
  ['Total', ['target']],
]);

const BINARY_OPERATORS: ReadonlySet<unknown> = new Set([
  '*',
  '/',
  'div',
  'mod',
  '+',
  '-',
  '&',
  '|',
  '<',
  '>',
  '<=',
  '>=',
  '=',
  '~',
  '!=',
  '!~',
  'in',
  'contains',
  'and',
  'or',
  'xor',
  'implies',
]);

/**
 * Checks one node of a hand-made tree, without its sub-expressions, and returns how to copy it.
 * `depth` is its level, the root being 1.
 */
function openNode(value: unknown, what: string, depth: number, seen: Set<object>): Frame {
  if (typeof value === 'object' && value !== null && seen.has(value)) {
    throw invalid(`Expected each node to appear once in the tree, but ${what} appears again`);
  }
  const fields = ownFields(value, what);
  if (typeof value === 'object' && value !== null) seen.add(value);
  const kind = fields.kind;
  const keys = typeof kind === 'string' ? NODE_KEYS.get(kind) : undefined;
  if (typeof kind !== 'string' || keys === undefined) {
    throw invalid(`Expected ${what} to be a node, not of kind ${describeValue(kind)}`);
  }
  for (const key of Object.keys(fields)) {
    if (key !== 'kind' && key !== 'span' && !keys.includes(key)) {
      throw invalid(`Unexpected property ${key} of a ${kind} node`);
    }
  }
  const span = checkSpan(fields.span, `a ${kind} node`);
  if (depth > MAX_NESTING_DEPTH) {
    throw new FhirPathSyntaxError(
      'syntax/nesting-limit',
      `Expected nesting depth at most ${MAX_NESTING_DEPTH}`,
      { expression: '', span: new LineTable('').span(span.start, span.end) },
    );
  }
  const of = (field: string): string => `the ${field} of a ${kind} node`;
  const leaf = (node: ExpressionNode): Frame => ({ children: [], copies: [], make: () => node });
  switch (kind) {
    case 'Literal':
      return leaf(checkLiteral(fields, span));
    case 'Identifier':
      return leaf({
        kind,
        name: checkString(fields.name, of('name')),
        delimited: checkBoolean(fields.delimited, of('delimited flag')),
        span,
      });
    case 'Variable':
      return leaf({ kind, name: checkString(fields.name, of('name')), span });
    case 'Member': {
      const name = checkString(fields.name, of('name'));
      const delimited = checkBoolean(fields.delimited, of('delimited flag'));
      return {
        children: [{ value: fields.target, what: of('target') }],
        copies: [],
        make: (next) => ({ kind, target: next(), name, delimited, span }),
      };
    }
    case 'FunctionCall': {
      const name = checkString(fields.name, of('name'));
      const delimited = checkBoolean(fields.delimited, of('delimited flag'));
      const target = fields.target;
      const args = fields.args;
      if (!Array.isArray(args)) {
        throw invalid(`Expected ${of('args')} to be an array of nodes`);
      }
      const children: Child[] = target === null ? [] : [{ value: target, what: of('target') }];
      // Read once, so a getter elsewhere in the tree cannot change the count after the check.
      const count = args.length;
      for (let index = 0; index < count; index++) {
        if (!Object.hasOwn(args, index)) {
          throw invalid(`Expected ${of('args')} to be an array of nodes, without holes`);
        }
        children.push({ value: args[index], what: `argument ${index + 1} of a ${kind} node` });
      }
      return {
        children,
        copies: [],
        make: (next) => ({
          kind,
          target: target === null ? null : next(),
          name,
          delimited,
          args: Array.from({ length: count }, next),
          span,
        }),
      };
    }
    case 'Indexer':
      return {
        children: [
          { value: fields.target, what: of('target') },
          { value: fields.index, what: of('index') },
        ],
        copies: [],
        make: (next) => ({ kind, target: next(), index: next(), span }),
      };
    case 'Unary': {
      const op = fields.op;
      if (op !== '+' && op !== '-') {
        throw invalid(`Expected ${of('operator')} to be + or -, not ${describeValue(op)}`);
      }
      return {
        children: [{ value: fields.operand, what: of('operand') }],
        copies: [],
        make: (next) => ({ kind, op, operand: next(), span }),
      };
    }
    case 'Binary': {
      const op = fields.op;
      if (!isBinaryOperator(op)) {
        throw invalid(
          `Expected ${of('operator')} to be a binary operator, not ${describeValue(op)}`,
        );
      }
      return {
        children: [
          { value: fields.left, what: of('left operand') },
          { value: fields.right, what: of('right operand') },
        ],
        copies: [],
        make: (next) => ({ kind, op, left: next(), right: next(), span }),
      };
    }
    case 'TypeOperation': {
      const op = fields.op;
      if (op !== 'is' && op !== 'as') {
        throw invalid(`Expected ${of('operator')} to be is or as, not ${describeValue(op)}`);
      }
      const type = checkTypeSpecifier(fields.type, of('type'));
      return {
        children: [{ value: fields.operand, what: of('operand') }],
        copies: [],
        make: (next) => ({ kind, op, operand: next(), type, span }),
      };
    }
    case 'This':
    case 'Index':
    case 'Total': {
      const target = fields.target;
      return {
        children: target === null ? [] : [{ value: target, what: of('target') }],
        copies: [],
        make: (next) => ({ kind, target: target === null ? null : next(), span }),
      };
    }
    default:
      // Unreachable: NODE_KEYS has a key for each case above.
      throw invalid(`Expected ${what} to be a node, not of kind ${kind}`);
  }
}

/** Whether a value is one of the binary operators of the AST. */
function isBinaryOperator(value: unknown): value is BinaryOperator {
  return BINARY_OPERATORS.has(value);
}

/**
 * A literal node: its raw text must parse as exactly that literal, so the compiler, which builds
 * the value from `raw` (Integer, Decimal, Boolean, dates and times) or from the decoded fields
 * (String, Quantity), sees what the parser would have given it. The copy keeps the given span.
 */
function checkLiteral(fields: Readonly<Record<string, unknown>>, span: NodeSpan): ExpressionNode {
  const { type, raw, value, unit, number } = fields;
  const parsed = typeof raw === 'string' ? parseLiteral(raw) : undefined;
  if (
    parsed?.kind !== 'Literal' ||
    parsed.type !== type ||
    parsed.value !== value ||
    parsed.unit !== unit ||
    parsed.number !== number
  ) {
    throw invalid(
      `Expected a Literal node whose raw text is a literal of its type ${describeValue(type)}, with its decoded fields`,
    );
  }
  return { ...parsed, span };
}

/** The node that `raw` parses to on its own, or undefined when it does not parse. */
function parseLiteral(raw: string): ExpressionNode | undefined {
  try {
    const node = parse(raw, { maxDepth: 1 });
    // The parser's raw text leaves out what surrounds the literal, such as whitespace.
    return node.kind === 'Literal' && node.raw === raw ? node : undefined;
  } catch (error) {
    if (error instanceof FhirPathSyntaxError) return undefined;
    throw error;
  }
}

/** A type name of `is` or `as`: one or more identifiers. */
function checkTypeSpecifier(value: unknown, what: string): TypeSpecifierNode {
  const fields = ownFields(value, what);
  for (const key of Object.keys(fields)) {
    if (key !== 'kind' && key !== 'span' && key !== 'identifiers') {
      throw invalid(`Unexpected property ${key} of a TypeSpecifier node`);
    }
  }
  if (fields.kind !== 'TypeSpecifier') {
    throw invalid(`Expected ${what} to be a TypeSpecifier node`);
  }
  const span = checkSpan(fields.span, 'a TypeSpecifier node');
  const identifiers = fields.identifiers;
  const expected = `Expected the identifiers of ${what} to be a non-empty array of strings`;
  if (!Array.isArray(identifiers)) {
    throw invalid(expected);
  }
  // Own elements by index, the length read once, as for `args`: never the array's iterator,
  // which a caller can replace, or an inherited element behind a hole.
  const count = identifiers.length;
  const names: string[] = [];
  for (let index = 0; index < count; index++) {
    const name: unknown = Object.hasOwn(identifiers, index) ? identifiers[index] : undefined;
    if (typeof name !== 'string') {
      throw invalid(expected);
    }
    names.push(name);
  }
  if (names.length === 0) {
    throw invalid(expected);
  }
  return { kind: 'TypeSpecifier', identifiers: names, span };
}

/** A node's span: UTF-16 offsets, `start` at most `end`. */
function checkSpan(value: unknown, what: string): NodeSpan {
  const fields = ownFields(value, `the span of ${what}`);
  const { start, end } = fields;
  if (Object.keys(fields).length !== 2 || !isOffset(start) || !isOffset(end) || end < start) {
    throw invalid(`Expected the span of ${what} to be { start, end }, offsets with start <= end`);
  }
  return { start, end };
}

function isOffset(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function checkString(value: unknown, what: string): string {
  if (typeof value !== 'string') throw invalid(`Expected ${what} to be a string`);
  return value;
}

function checkBoolean(value: unknown, what: string): boolean {
  if (typeof value !== 'boolean') throw invalid(`Expected ${what} to be a boolean`);
  return value;
}

/**
 * The own properties of an object of a hand-made tree, each read once, so a getter cannot give
 * the check one value and the compiler another. A symbol key is rejected like any unknown key.
 */
function ownFields(value: unknown, what: string): Readonly<Record<string, unknown>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw invalid(`Expected ${what} to be an object, not ${describeValue(value)}`);
  }
  const fields: Record<string, unknown> = Object.create(null);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string') {
      throw invalid(`Unexpected symbol property of ${what}`);
    }
    fields[key] = Reflect.get(value, key);
  }
  return fields;
}

function invalid(message: string): FhirPathEvaluationError {
  return new FhirPathEvaluationError('eval/invalid-argument', message);
}
