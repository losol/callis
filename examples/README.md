# Examples

Small scripts that use the public API of [`@callis/core`](../packages/core/README.md) and its companion packages. The data is invented. The [guide](../docs/guide.md) explains what they show.

| Example | Shows |
| --- | --- |
| [plain-json.ts](plain-json.ts) | FHIRPath on plain JSON, without a model: paths, functions, a compiled expression with a variable, exact decimals, errors |
| [fhir-r4.ts](fhir-r4.ts) | FHIR R4: choice elements, the extensions of primitives, inheritance, UCUM units, static analysis |
| [fhir-r5.ts](fhir-r5.ts) | FHIR R5: an element that R4 does not have, and the same expression checked against both |
| [fhir-r6.ts](fhir-r6.ts) | The draft of FHIR R6, best effort: a resource that only the draft has |
| [async-hooks.ts](async-hooks.ts) | `evaluateAsync()` with hooks for references, terminology and `trace()`, a timeout and a compile cache |
| [typed-output.ts](typed-output.ts) | `output: 'typed'`: exact values with their types, and how to pass one back in |

## Run one

**In a project of your own.** Make a project, install the packages the example imports, copy the file into it and run it. Node.js 22.18 or later runs TypeScript files directly:

```sh
npm init -y
npm pkg set type=module
npm install @callis/core @callis/fhir-r4 @callis/ucum
node fhir-r4.ts
```

The scripts are ES modules, so `package.json` needs `"type": "module"`; `npm init` in npm 11 writes `"commonjs"`, and then Node.js stops at the first `import`. In an existing CommonJS project, leave `type` as it is and save the copy with the extension `.mts` instead, for example `fhir-r4.mts`.

The examples follow the main branch, which can be ahead of the latest release.

**From a clone of this repository.** After `pnpm install`, run them against the source, without a build. [local-packages.ts](local-packages.ts) points the package names at `packages/*/src`:

```sh
node --import ./examples/local-packages.ts examples/fhir-r4.ts
```

## Checked in CI

[`packages/core/test/examples.test.ts`](../packages/core/test/examples.test.ts) runs every script against the source and compares what it prints, and `pnpm check:release` runs them against the packed packages, in a project made with the commands above. When you add an example, add its expected output to the test and a row to the table above.

Two other files here are not scripts to run. [public-api.ts](public-api.ts) holds every TypeScript snippet of the guide and the READMEs, which a test keeps identical and executes. [playground/](playground/README.md) is the case library of the [browser playground](https://callis.losol.no/playground/).
