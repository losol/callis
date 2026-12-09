/**
 * The syntax trees of the public API
 * ([T0038c](https://github.com/losol/callis/blob/main/docs/tasks/T0038c-public-parser-cache.md#decisions)):
 * a tree that `parse()` returns, or that a compiled expression keeps as `ast`, is sealed. It is
 * frozen, and its root remembers the text its spans refer to, so `compile(parse(text))` has the
 * `expression` and the error locations of `compile(text)`. A tree from anywhere else, built or
 * changed by hand, is checked and copied before it is used, and its text is unknown.
 */
import type { ExpressionNode } from '../parser/ast.ts';
import { copyTree, freezeTree } from '../parser/syntax-tree.ts';
import { PrivateState } from './private-state.ts';

/** A sealed tree and the text its spans refer to. */
export interface SealedTree {
  readonly root: ExpressionNode;
  /** The text the tree was parsed from; empty for a tree built by hand. */
  readonly text: string;
}

/**
 * Seals a tree that has just been parsed from `text`, or copied from a hand-made one with an empty
 * text: it records the text on the root and freezes the tree. The tree must not be shared yet.
 */
export function sealTree(root: ExpressionNode, text: string): ExpressionNode {
  TreeText.attach(root, text);
  freezeTree(root);
  return root;
}

/**
 * The sealed tree that `value` is, for `compile()` and `analyze()`: a sealed tree as it is, with
 * its text, and any other value checked and copied by `copyTree()` into a sealed tree whose text
 * is empty.
 *
 * @throws {@link FhirPathSyntaxError} `syntax/nesting-limit` for a tree deeper than 1,000 levels.
 * @throws {@link FhirPathEvaluationError} `eval/invalid-argument` for anything else that is not a
 *   syntax tree.
 */
export function openTree(value: object): SealedTree {
  return TreeText.of(value) ?? { root: sealTree(copyTree(value), ''), text: '' };
}

/**
 * The text of a sealed tree, as private fields of its root that only this class can add or read.
 * A tree built or changed by hand, or a copy of a sealed one, never claims a text.
 */
class TreeText extends PrivateState {
  readonly #root: ExpressionNode;
  readonly #text: string;

  private constructor(root: ExpressionNode, text: string) {
    super(root);
    this.#root = root;
    this.#text = text;
  }

  /** Records the text of a tree on its root, before the root is frozen. */
  static attach(root: ExpressionNode, text: string): void {
    new TreeText(root, text);
  }

  /** The tree and its text, when `value` is the root of a sealed tree. */
  static of(value: object): SealedTree | undefined {
    return #text in value ? { root: value.#root, text: value.#text } : undefined;
  }
}
