/** Makes a plain stand-in for a rune-based controller reactive, so a component re-renders. */
export function reactiveFake<T extends object>(values: T): T {
  const state = $state(values);
  return state;
}
