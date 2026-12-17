/** Configuration, identities, and Remote values of the remote workers plugin. Types only. */

import type { Branded } from '@deepseek-ai/dsh-brand'

/** Deployment choices of the plugin. */
export interface Config {
  /** TCP port of the worker's listener while it accepts tasks; 0 picks a free port each time it starts. */
  port?: number
  /** Local address the listener binds; the default `0.0.0.0` reaches every IPv4 network the computer is on. */
  host?: string
  /** Name this computer shows to the computers it pairs with; empty uses the host name. */
  machineName?: string
  /** How long a pairing code stays usable, in milliseconds. */
  pairingTtlMs?: number
  /** Limit of one request between the two computers, in milliseconds. */
  requestTimeoutMs?: number
  /** Largest request or reply body between the two computers, in bytes. */
  maxBodyBytes?: number
  /** Model-facing name of the tool that sends a task to a paired computer. */
  toolName?: string
  /** Subagent backend name of tasks on paired computers. */
  provider?: string
  /** Prefix of a generated task branch. */
  branchPrefix?: string
  /** Longest a request for a task's state waits for the task to end, in milliseconds. */
  pollWaitMs?: number
  /** How long a task's computer may stay unreachable before the task is reported lost, in milliseconds. */
  unreachableLimitMs?: number
  /** First pause before asking an unreachable computer again, in milliseconds; each later pause doubles, up to 30 times it. */
  retryDelayMs?: number
  /** Largest model request or output batch of a borrowed model between the two computers, in bytes. */
  maxModelBytes?: number
  /** Base directory for auto-created peer workspaces when no matching workspace or absolute path is provided. */
  remoteWorkspaceRoot?: string
}

/** Remote task default permission preset configured on the worker computer. */
export type RemotePermissionMode = 'workspace-write' | 'full-access'

/** Decision sent by the coordinator for a worker's pending approval request. */
export type RemoteApprovalDecision = 'allow' | 'reject'

/** One pending approval request forwarded from a paired worker computer. */
export interface RemoteApprovalView {
  readonly id: string
  readonly machineId: MachineId
  readonly machineName: string
  readonly taskId: string
  readonly taskTitle: string
  readonly toolName: string
  readonly reason?: string
  readonly createdAt: number
}

/** Identity of a computer that accepts tasks, minted when it first accepts them. */
export type MachineId = Branded<'RemoteWorkerMachineId'>

/** Identity of a computer that sends tasks, minted when it first pairs. */
export type CoordinatorId = Branded<'RemoteWorkerCoordinatorId'>

/** A computer allowed to send this computer tasks. */
export interface CoordinatorView {
  readonly id: CoordinatorId
  readonly name: string
  /** When it paired, in milliseconds since the epoch. */
  readonly pairedAt: number
}

/** The listener of a computer that accepts tasks. */
export interface ListeningView {
  readonly port: number
  /** `host:port` of each network address of this computer, IPv4 first. */
  readonly addresses: readonly string[]
}

/** The worker side of this computer, as its settings show it. */
export interface WorkerView {
  /** Whether the user turned accepting tasks on; it is off until the user turns it on. */
  readonly accepting: boolean
  /** The listener, or null while accepting is off or the listener could not start. */
  readonly listening: ListeningView | null
  /** Why the listener could not start, while accepting is on and it is not listening. */
  readonly failure: string | null
  /** The name the computers it pairs with see. */
  readonly name: string
  /** Default permission preset applied to remote tasks running on this computer. */
  readonly permissionMode: RemotePermissionMode
  readonly coordinators: readonly CoordinatorView[]
}

/** Both sides of this computer, as its settings show them. */
export interface RemoteWorkersView {
  readonly worker: WorkerView
  /** The computers this one can send tasks to, or null while their stored list cannot be read. */
  readonly machines: readonly MachineView[] | null
  /** Pending approval prompts relayed from running tasks on paired computers. */
  readonly pendingApprovals: readonly RemoteApprovalView[]
}

/** A pairing code for another computer to paste, and when it stops working. */
export interface PairingCode {
  readonly code: string
  /** In milliseconds since the epoch. */
  readonly expiresAt: number
}

/** A computer this computer can send tasks to. */
export interface MachineView {
  readonly id: MachineId
  readonly name: string
  /** `host:port` this computer reaches it at. */
  readonly address: string
  /** When it paired, in milliseconds since the epoch. */
  readonly pairedAt: number
}

/** Outcome of reaching a paired computer. */
export type MachineCheck =
  | { readonly kind: 'reachable'; readonly name: string }
  | { readonly kind: 'unreachable'; readonly reason: string }
  | { readonly kind: 'refused'; readonly reason: string }

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    /** A caller other than the owner of this computer tried to change pairing. */
    'urjarvisRemoteWorkers/owner-only': Record<string, never>
    /** The listener could not start, so accepting tasks stayed off; the message gives the reason. */
    'urjarvisRemoteWorkers/listen-failed': Record<string, never>
    /** Accepting tasks is off, so no pairing code can be made. */
    'urjarvisRemoteWorkers/not-accepting': Record<string, never>
    /** The named computer is not paired with this one. */
    'urjarvisRemoteWorkers/unknown-computer': Record<string, never>
    /** The pasted text is not a pairing code. */
    'urjarvisRemoteWorkers/invalid-code': Record<string, never>
    /** The typed address is not `host:port`. */
    'urjarvisRemoteWorkers/invalid-address': Record<string, never>
    /** A computer answered at an address of the code with another certificate than the code names. */
    'urjarvisRemoteWorkers/certificate-mismatch': Record<string, never>
    /** No address of the code answered; the message gives each address's reason. */
    'urjarvisRemoteWorkers/unreachable': Record<string, never>
    /** The pairing code was used already or has expired. */
    'urjarvisRemoteWorkers/code-used': Record<string, never>
    /** The computer refused or garbled the pairing; the message gives the reason. */
    'urjarvisRemoteWorkers/pair-failed': Record<string, never>
    /** The stored list of paired computers cannot be read. */
    'urjarvisRemoteWorkers/store-unreadable': Record<string, never>
    /** The requested remote permission mode is not supported. */
    'urjarvisRemoteWorkers/invalid-permission-mode': Record<string, never>
    /** The named remote approval prompt is unknown or already resolved. */
    'urjarvisRemoteWorkers/unknown-approval': Record<string, never>
  }
}
