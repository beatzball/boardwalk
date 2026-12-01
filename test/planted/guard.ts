/**
 * Every planted file starts with this. A planted file does on purpose what a
 * test must never do (hangs until it is killed, or writes where the canary
 * looks), so it runs only when test/integration/ started it, never from a
 * stray `vitest run` that happened to match it.
 */
export function plantedOnly(): void {
  if (process.env.BOARDWALK_PLANTED !== '1' || !process.env.BOARDWALK_CANARY) {
    throw new Error('planted file: run only by test/integration/canary.test.ts or teardown.test.ts');
  }
}
