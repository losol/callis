/**
 * The compile cache of `evaluate()` and `evaluateAsync()`
 * ([T0038c](https://github.com/losol/callis/blob/main/docs/tasks/T0038c-public-parser-cache.md#decisions)):
 * a bounded map, least recently used first, from an expression and its compile options to the
 * compiled expression. The host makes a cache and passes it with the `cache` option. There is no
 * default cache that every call shares: that would be mutable module state, which the code style
 * forbids, and would keep compiled expressions, with the models they refer to, for good.
 */
import type { CompiledExpression } from './compile.ts';
import { PrivateState } from './private-state.ts';

/**
 * Compiled expressions that `evaluate()` and `evaluateAsync()` reuse, when it is their `cache`
 * option, instead of compiling the same expression with the same compile options again.
 * {@link createCompileCache} makes one; it is not for hosts to implement.
 *
 * A cached expression is used only for the same text and compile options: the same `model`,
 * `units` and other objects, by identity, and the same values of `strict`, `inputType`, `lenient`
 * and `knownVariables`. Evaluation options play no part. An expression that fails to compile is
 * not kept, so its error is raised again each time.
 */
export interface CompileCache {
  /** The most compiled expressions it keeps. */
  readonly maxSize: number;
  /** How many it keeps now, at most {@link CompileCache.maxSize}. */
  readonly size: number;
  /** Forgets every compiled expression, for example to release a model that is no longer used. */
  clear(): void;
}

/** What a compiled expression depends on, besides the engine itself. */
export interface CompileKey {
  /** The expression text. */
  readonly expression: string;
  /** The objects among the compile options, by identity, such as the model; undefined if absent. */
  readonly objects: readonly (object | undefined)[];
  /** The other compile options, by value, as they were checked. */
  readonly values: readonly (string | boolean | readonly string[] | undefined)[];
}

/** A new, empty cache that keeps at most `maxSize` compiled expressions. */
export function makeCompileCache(maxSize: number): CompileCache {
  const entries = new Map<string, CompiledExpression>();
  const cache: CompileCache = {
    maxSize,
    get size(): number {
      return entries.size;
    },
    clear(): void {
      entries.clear();
    },
  };
  CacheState.attach(cache, entries, maxSize);
  return Object.freeze(cache);
}

/** Whether `value` is a cache that {@link makeCompileCache} made. */
export function isCompileCache(value: unknown): value is CompileCache {
  return typeof value === 'object' && value !== null && CacheState.has(value);
}

/**
 * The compiled expression for `key` from the cache, which it then keeps as the most recently used
 * one. Otherwise the one that `compile()` makes, which the cache keeps if it can, forgetting the
 * least recently used ones beyond its size. An error of `compile()` is not kept.
 */
export function compileCached(
  cache: CompileCache,
  key: CompileKey,
  compile: () => CompiledExpression,
): CompiledExpression {
  return CacheState.lookup(cache, key, compile);
}

/** The entries of a cache, as private fields that only this class can add or read. */
class CacheState extends PrivateState {
  readonly #entries: Map<string, CompiledExpression>;
  readonly #maxSize: number;
  /** A number for each object in a key, since a key is a string. */
  readonly #ids: WeakMap<object, number> = new WeakMap();
  #lastId = 0;

  private constructor(cache: object, entries: Map<string, CompiledExpression>, maxSize: number) {
    super(cache);
    this.#entries = entries;
    this.#maxSize = maxSize;
  }

  static attach(cache: object, entries: Map<string, CompiledExpression>, maxSize: number): void {
    new CacheState(cache, entries, maxSize);
  }

  static has(value: object): boolean {
    return #entries in value;
  }

  static lookup(
    cache: object,
    key: CompileKey,
    compile: () => CompiledExpression,
  ): CompiledExpression {
    if (!(#entries in cache)) {
      return compile();
    }
    const ids = key.objects.map((object) => {
      if (object === undefined) return 0;
      let id = cache.#ids.get(object);
      if (id === undefined) {
        id = ++cache.#lastId;
        cache.#ids.set(object, id);
      }
      return id;
    });
    // JSON keeps strings, arrays and the absence of a value apart, so different options never
    // share a key.
    const text = JSON.stringify([key.expression, ids, key.values]);
    const entries = cache.#entries;
    const cached = entries.get(text);
    if (cached !== undefined) {
      entries.delete(text);
      entries.set(text, cached);
      return cached;
    }
    const compiled = compile();
    if (cache.#maxSize > 0) {
      // A model method that compiling called may have used the cache too.
      entries.delete(text);
      for (const oldest of entries.keys()) {
        if (entries.size < cache.#maxSize) break;
        entries.delete(oldest);
      }
      entries.set(text, compiled);
    }
    return compiled;
  }
}
