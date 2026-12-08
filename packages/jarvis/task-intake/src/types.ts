/** Wire and configuration types of the task intake. */

/** Deployment choices of the task intake, validated when it loads. */
export interface Config {
  /** Executable name or absolute Host path of the GitHub CLI. */
  ghCommand?: string
  /** Executable name or absolute Host path of Git. */
  gitCommand?: string
  /** Deadline in milliseconds for one `gh` or `git` run. */
  commandTimeoutMs?: number
  /** Largest output in bytes one `gh` or `git` run may print. */
  maxOutputBytes?: number
  /** Issues one list shows at most, newest first; at most 100. */
  maxIssues?: number
  /** First message the Start action drafts; `{{artifact_url}}` is the issue URL and `{{issue}}` its number. */
  promptTemplate?: string
  /** Text put before each generated branch name, such as `me/`; empty for none. */
  branchPrefix?: string
  /** Linear GraphQL endpoint. */
  linearApiUrl?: string
  /** Credential reference that holds the Linear personal API key, such as `LINEAR_API_KEY`. */
  linearApiKeyEnv?: string
  /** Deadline in milliseconds for one Linear request. */
  linearTimeoutMs?: number
  /** Largest Linear reply in bytes. */
  linearMaxReplyBytes?: number
  /** First message the Start action drafts for a Linear issue; `{{identifier}}` is its key and `{{artifact_url}}` its URL. */
  linearPromptTemplate?: string
}

/** Which issues of a repository a list shows. */
export type IssueFilter = 'open' | 'assigned'

/** The GitHub repository of a checkout, as its remote names it. */
export interface TaskRepository {
  /** Lowercase host name, such as `github.com`. */
  readonly host: string
  /** Owner as the host spells it. */
  readonly owner: string
  /** Repository name as the host spells it. */
  readonly name: string
  /** Web URL of the repository. */
  readonly url: string
}

/** One open issue of a repository. */
export interface TaskIssue {
  /** Issue number. */
  readonly number: number
  /** Issue title. */
  readonly title: string
  /** Web URL of the issue. */
  readonly url: string
  /** Login of the author, or null when the account is gone. */
  readonly author: string | null
  /** Label names in the host's order. */
  readonly labels: readonly string[]
  /** Logins of the assignees. */
  readonly assignees: readonly string[]
  /** ISO 8601 time of the last update. */
  readonly updatedAt: string
}

/** The issues of a Workspace's repository. */
export interface IssueList {
  /** Repository the issues belong to. */
  readonly repository: TaskRepository
  /** Issues, newest first, at most `maxIssues`. */
  readonly issues: readonly TaskIssue[]
  /** Whether the host holds more matching issues than the list shows. */
  readonly more: boolean
}

/** A Session prepared to start work on an issue. */
export interface StartedIssue {
  /** The issue as the host reports it now. */
  readonly issue: Pick<TaskIssue, 'number' | 'title' | 'url'>
  /** Branch the Session's worktree will be created on. */
  readonly branch: string
  /** Full name of the base branch, or null for the checkout's HEAD. */
  readonly base: string | null
  /** First message for the user to send, from `promptTemplate`. */
  readonly prompt: string
}

/** The Linear organization the API key belongs to. */
export interface LinearOrganization {
  /** Display name. */
  readonly name: string
  /** URL key, as in `https://linear.app/<urlKey>`. */
  readonly urlKey: string
  /** Web URL of the organization. */
  readonly url: string
}

/** One Linear issue that is not completed or canceled. */
export interface LinearIssue {
  /** Linear's issue ID. */
  readonly id: string
  /** Team key and number, such as `ENG-123`. */
  readonly identifier: string
  /** Issue title. */
  readonly title: string
  /** Web URL of the issue. */
  readonly url: string
  /** Name of its workflow state, such as `In Progress`. */
  readonly state: string
  /** Display name of the assignee, or null when unassigned. */
  readonly assignee: string | null
  /** Label names. */
  readonly labels: readonly string[]
  /** ISO 8601 time of the last update. */
  readonly updatedAt: string
}

/** The Linear issues the API key can see. */
export interface LinearIssueList {
  /** Organization of the API key. */
  readonly organization: LinearOrganization
  /** Issues, most recently updated first, at most `maxIssues`. */
  readonly issues: readonly LinearIssue[]
  /** Whether Linear holds more matching issues than the list shows. */
  readonly more: boolean
}

/** A Session prepared to start work on a Linear issue. */
export interface StartedLinearIssue {
  /** The issue as Linear reports it now. */
  readonly issue: Pick<LinearIssue, 'identifier' | 'title' | 'url'>
  /** Branch the Session's worktree will be created on. */
  readonly branch: string
  /** Full name of the base branch, or null for the checkout's HEAD. */
  readonly base: string | null
  /** First message for the user to send, from `linearPromptTemplate`. */
  readonly prompt: string
}

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** The Workspace is not registered, or its Session has no working directory. */
    'urjarvisTaskIntake/no-checkout': Record<string, never>
    /** The checkout has no remote that names a GitHub repository; the message says what was found. */
    'urjarvisTaskIntake/no-repository': Record<string, never>
    /** The GitHub CLI could not run; the message gives the reason. */
    'urjarvisTaskIntake/gh-unavailable': Record<string, never>
    /** The code host did not return the issues; the message gives the host's reason. */
    'urjarvisTaskIntake/read-failed': Record<string, never>
    /** The number names a pull request, not an issue. */
    'urjarvisTaskIntake/not-an-issue': Record<string, never>
    /** Every branch name tried for the issue exists already. */
    'urjarvisTaskIntake/branch-taken': Record<string, never>
    /** No Linear API key is stored or set in the environment. */
    'urjarvisTaskIntake/linear-not-connected': Record<string, never>
    /** Linear refused the API key. */
    'urjarvisTaskIntake/linear-unauthorized': Record<string, never>
    /** The text is not an API key: it is empty or holds characters a key cannot. */
    'urjarvisTaskIntake/linear-invalid-key': Record<string, never>
    /** No credential store can keep the API key. */
    'urjarvisTaskIntake/linear-store-unavailable': Record<string, never>
    /** Linear did not answer as expected; the message gives the reason. */
    'urjarvisTaskIntake/linear-failed': Record<string, never>
    /** No Linear issue has that ID. */
    'urjarvisTaskIntake/linear-missing': Record<string, never>
  }
}
