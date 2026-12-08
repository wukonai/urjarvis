/** Serialized changes of one durable record. */

/**
 * Runs asynchronous changes one after another, so each sees the record the previous one wrote. A failed change rejects
 * its own caller and does not stop the next one.
 */
export class Serial {
  private tail: Promise<void> = Promise.resolve()

  /**
   * Run a change after the earlier ones.
   * @param operation - the change.
   * @returns its result.
   */
  run<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.tail.then(operation)
    this.tail = run.then(() => undefined, (error: unknown) => {
      // The caller of `run` receives the failure; the next change still runs.
      void error
    })
    return run
  }
}
