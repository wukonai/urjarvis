/** Shared provider display order for the composer and command model pickers. */

/**
 * Put the account and official providers first, preserving every other relative order.
 * @param groups - Provider groups in catalog order.
 * @returns a sorted copy; model order within each group is unchanged.
 */
export function orderModelProviders<T extends { readonly id: string }>(groups: readonly T[]): T[] {
  const rank = (id: string): number => (id === 'urjarvis' || id === 'deepseek-account' ? 0 : id === 'deepseek-official' ? 1 : 2)
  return groups.toSorted((left, right) => rank(left.id) - rank(right.id))
}
