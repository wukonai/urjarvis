/** GitHub Actions jobs named by the details URLs of a change request's checks. */

import type { ForgeRepository } from '@deepseek-ai/dsh-experimental-forge'

/** A path of a GitHub Actions job page: `/<owner>/<repository>/actions/runs/<run>/job/<job>`. */
const ACTIONS_JOB_PATH = /^\/([^/]+)\/([^/]+)\/actions\/runs\/\d+\/job\/(\d+)\/?$/u

/**
 * The job id of a GitHub Actions check of `repository`.
 * @param url - the check's details URL.
 * @param repository - repository of the change request.
 * @returns the job id, or undefined when the URL is not a job page of that repository.
 */
export function actionsJob(url: string | null, repository: ForgeRepository): string | undefined {
  if (url === null || !URL.canParse(url)) return undefined
  const parsed = new URL(url)
  const match = ACTIONS_JOB_PATH.exec(parsed.pathname)
  const same = (left: string, right: string): boolean => left.toLowerCase() === right.toLowerCase()
  if (parsed.protocol !== 'https:' || match === null || !same(parsed.hostname, repository.host)) return undefined
  const [, owner = '', name = '', job] = match
  return same(owner, repository.owner) && same(name, repository.name) ? job : undefined
}
