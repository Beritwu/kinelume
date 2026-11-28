// N10-03-e2e-repair-path-test — Node ESM resolver hook for TypeScript sources.
//
// The workspace packages are consumed as TypeScript sources (`exports` map to
// `./src/index.ts`, no compiled `dist/`), and their relative imports use the
// NodeNext `.js` specifier that points at a `.ts` file. Plain Node cannot resolve
// those, so this loader retries a `.js` specifier as `.ts`. It only participates
// in module resolution; every module is still executed by Node's own type
// stripping (no transform, no bundler). Mirrors the N10-02 loader so the e2e
// suites stay independent of one another.
export async function resolve(specifier, context, nextResolve) {
  try {
    return await nextResolve(specifier, context);
  } catch (error) {
    if (specifier.endsWith(".js") && context.parentURL !== undefined) {
      const tsSpecifier = `${specifier.slice(0, -".js".length)}.ts`;
      try {
        return await nextResolve(tsSpecifier, context);
      } catch {
        throw error;
      }
    }
    throw error;
  }
}
