/** Structured Markdown prompt quote inserted into the Session composer for a chosen target computer. */

import type { MachineView } from '../types.ts'

/**
 * Format the Markdown quote inserted into the Session composer when a user picks a target computer.
 * @param machine - the paired target computer selected from the menu.
 * @returns the structured Markdown instruction for `dispatch_to_computer`.
 */
export function formatDispatchQuote(machine: MachineView): string {
  return `**Target computer:** ${machine.name} (${machine.address})\nUse \`dispatch_to_computer\` with \`computer: ${JSON.stringify(machine.name)}\` to run this task on ${machine.name}.`
}
