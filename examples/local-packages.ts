/**
 * Resolves the `@callis/*` packages to their source in this repository, so the examples run from a
 * clone without a build: `node --import ./examples/local-packages.ts examples/plain-json.ts`. In
 * your own project, install the packages instead.
 */
import { registerHooks } from 'node:module';

const PACKAGE = /^@callis\/(core|ucum|fhir-r4|fhir-r5|fhir-r6)$/;

registerHooks({
  resolve(specifier, context, nextResolve) {
    const name = PACKAGE.exec(specifier)?.[1];
    if (name === undefined) return nextResolve(specifier, context);
    return {
      url: new URL(`../packages/${name}/src/index.ts`, import.meta.url).href,
      shortCircuit: true,
    };
  },
});
