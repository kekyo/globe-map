// globe-map - A WebGL 3D globe map rendering library
// Copyright (c) Kouji Matsui (@kekyo@mi.kekyo.net)
// Under MIT
// https://github.com/kekyo/globe-map

/** Complete every release even when a terminal observer or disconnect throws.
 * @param operations Ordered, independent cleanup operations.
 * @returns Nothing; rethrows the first failure after all operations have run.
 * @remarks Use only after committing disposal. A retryable native close must run first. */
export const completeDisposal = (operations: readonly (() => void)[]): void => {
  let failed = false,
    failure: unknown;
  for (const operation of operations) {
    try {
      operation();
    } catch (error) {
      if (!failed) {
        failed = true;
        failure = error;
      }
    }
  }
  if (failed) throw failure;
};

/** Exposes the same finalizer for explicit release and lexical resource management. */
export const releaseMethods = (release: () => void) => ({
  release,
  [Symbol.dispose]: release,
});
