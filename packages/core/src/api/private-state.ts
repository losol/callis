/**
 * A base class whose constructor returns the object it is given, so that a subclass adds its
 * private fields to an object that exists already, such as a plain object the public API returns.
 *
 * Only the class that declares the fields can read them, the object keeps its own prototype, and
 * nothing reachable from it, not even its `constructor`, leads to them: a host can neither forge
 * nor reach the state. It takes the place of a module-level `WeakMap` from the object to its
 * state, which would be mutable module state, which the code style forbids. A subclass adds its
 * fields before the object is frozen.
 */
export class PrivateState {
  constructor(target: object) {
    // biome-ignore lint/correctness/noConstructorReturn: the subclass adds its private fields to target
    return target;
  }
}
