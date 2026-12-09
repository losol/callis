/** Where a node is in its expression: UTF-16 offsets, with an exclusive end. */
export interface NodeSpan {
  readonly start: number;
  readonly end: number;
}

/** Source location shared by every AST node. */
export interface AstNode {
  readonly span: NodeSpan;
}

/**
 * A literal as written: `true`, `'text'`, `1`, `1.5`, `@2020-01`, `@2020-01-01T10:00Z`, `@T10:00`,
 * `5 'mg'`, `2 days` or `{}`. Its value is built, and checked, when it is compiled, so a literal
 * such as `@2015-02-30` parses and raises `eval/invalid-literal` when it is evaluated.
 */
export interface LiteralNode extends AstNode {
  readonly kind: 'Literal';
  readonly type:
    | 'Boolean'
    | 'String'
    | 'Integer'
    | 'Decimal'
    | 'Date'
    | 'DateTime'
    | 'Time'
    | 'Quantity'
    | 'Empty';
  /** The source text of the literal itself, also when parentheses widen its span. */
  readonly raw: string;
  /** Decoded String text; absent for other literal types. */
  readonly value?: string;
  /** Decoded unit or calendar keyword for a Quantity. */
  readonly unit?: string;
  /** Raw numeric text of a Quantity, without its unit. */
  readonly number?: string;
}

/**
 * A name at the start of a path, such as `name` in `name.given` or `Patient` in `Patient.name`:
 * an element of the input or, with a model, a type name. `delimited` tells whether it was written
 * in backticks; `name` is decoded.
 */
export interface IdentifierNode extends AstNode {
  readonly kind: 'Identifier';
  readonly name: string;
  readonly delimited: boolean;
}

/** Navigation from an expression to a named member. */
export interface MemberNode extends AstNode {
  readonly kind: 'Member';
  readonly target: ExpressionNode;
  readonly name: string;
  readonly delimited: boolean;
}

/**
 * A function call, `target.name(args)`, or `name(args)` with a null target on the focus. The
 * arguments are expressions, also a type name such as the one of `ofType(Quantity)`.
 */
export interface FunctionCallNode extends AstNode {
  readonly kind: 'FunctionCall';
  readonly target: ExpressionNode | null;
  readonly name: string;
  readonly delimited: boolean;
  readonly args: readonly ExpressionNode[];
}

/** Indexing an expression by another expression. */
export interface IndexerNode extends AstNode {
  readonly kind: 'Indexer';
  readonly target: ExpressionNode;
  readonly index: ExpressionNode;
}

/** Prefix polarity; negative numeric folding belongs to the compiler. */
export interface UnaryNode extends AstNode {
  readonly kind: 'Unary';
  readonly op: '+' | '-';
  readonly operand: ExpressionNode;
}

/** The binary operators in phase 1, excluding type operations. */
export type BinaryOperator =
  | '*'
  | '/'
  | 'div'
  | 'mod'
  | '+'
  | '-'
  | '&'
  | '|'
  | '<'
  | '>'
  | '<='
  | '>='
  | '='
  | '~'
  | '!='
  | '!~'
  | 'in'
  | 'contains'
  | 'and'
  | 'or'
  | 'xor'
  | 'implies';

/** A left-associative binary operation. */
export interface BinaryNode extends AstNode {
  readonly kind: 'Binary';
  readonly op: BinaryOperator;
  readonly left: ExpressionNode;
  readonly right: ExpressionNode;
}

/** A syntactic type name, kept separate from the resolved types/TypeSpecifier. */
export interface TypeSpecifierNode extends AstNode {
  readonly kind: 'TypeSpecifier';
  /** Decoded identifiers in source order, preserving spelling and case. */
  readonly identifiers: readonly string[];
}

/** The infix is/as forms greedily consume a qualified type name. */
export interface TypeOperationNode extends AstNode {
  readonly kind: 'TypeOperation';
  readonly op: 'is' | 'as';
  readonly operand: ExpressionNode;
  readonly type: TypeSpecifierNode;
}

/** An environment variable, with its decoded name. */
export interface VariableNode extends AstNode {
  readonly kind: 'Variable';
  readonly name: string;
}

/** The current iteration item; a null target is the bare `$this` form. */
export interface ThisNode extends AstNode {
  readonly kind: 'This';
  readonly target: ExpressionNode | null;
}
/** The current iteration index; a null target is the bare `$index` form. */
export interface IndexNode extends AstNode {
  readonly kind: 'Index';
  readonly target: ExpressionNode | null;
}
/** The aggregate accumulator; a null target is the bare `$total` form. Its valid context is checked later. */
export interface TotalNode extends AstNode {
  readonly kind: 'Total';
  readonly target: ExpressionNode | null;
}

/**
 * A node of the syntax tree of a FHIRPath expression, told apart by its `kind`: the tree that
 * `parse()` returns and `compile()` and `analyze()` take
 * ([T0002](https://github.com/losol/callis/blob/main/docs/tasks/T0002-parser.md#ast),
 * [N1 grammar](https://hl7.org/fhirpath/N1/grammar.html)). It describes syntax only: names are not
 * resolved and literal values not built. Parentheses have no node; they widen the span of the
 * node they enclose. Every node is read-only data, and the trees the API returns are frozen.
 *
 * The shape is not frozen before 1.0. Later versions may add node kinds and literal types, such
 * as the Long literals of FHIRPath 3.0.0, so code that walks a tree keeps a branch for a kind it
 * does not know.
 */
export type ExpressionNode =
  | LiteralNode
  | IdentifierNode
  | MemberNode
  | FunctionCallNode
  | IndexerNode
  | UnaryNode
  | BinaryNode
  | TypeOperationNode
  | VariableNode
  | ThisNode
  | IndexNode
  | TotalNode;
