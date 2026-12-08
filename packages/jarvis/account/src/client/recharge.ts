/**
 * Follows the top-up order this window created until it is paid or fails: first check after 5 s, then every 8 s three
 * times, then backing off to 30 s. Querying `/recharge/status` settles an Alipay payment even if a webhook is delayed.
 */
import type { UrjarvisRechargeOrder } from '../types.ts'
import type { AccountOperations, AccountStore } from './store.ts'

/** Timers and clock; tests pass fakes. */
export interface RechargeClock {
  setTimeout(callback: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
  now(): number
}

/** Follow-up of one top-up order. */
export interface RechargeTracker {
  /** Follow `order`: record it, and check a pending one until it settles or {@link RECHARGE_FOLLOW_MS} pass. */
  follow(order: UrjarvisRechargeOrder): void
  /**
   * Check the followed order now, for "I have paid" and Refresh.
   * @returns its status, or undefined when no pending order is followed or the check did not complete.
   */
  checkNow(): Promise<UrjarvisRechargeOrder['status'] | undefined>
  /** Whether a pending order is being followed. */
  following(): boolean
  /** Stop following. */
  stop(): void
}

/** How long a pending order is checked automatically; later, Refresh on the Account page still checks it. */
export const RECHARGE_FOLLOW_MS = 15 * 60_000

/**
 * Pause before the next automatic check of a pending order: short at first, then growing up to 30 seconds.
 * @param attempts - checks already made.
 * @returns wait before the next check, in milliseconds.
 */
export function rechargeDelay(attempts: number): number {
  return attempts < 3 ? 8_000 : Math.min(30_000, 12_000 + attempts * 2_000)
}

/**
 * Check a pending top-up order automatically until it settles or {@link RECHARGE_FOLLOW_MS} passes.
 * @param operations - account operations; `rechargeStatus` checks the order.
 * @param store - receives each order state.
 * @param clock - timers and clock.
 * @returns the tracker.
 */
export function rechargeTracker(
  operations: Pick<AccountOperations, 'rechargeStatus'>,
  store: Pick<AccountStore, 'trackRecharge'>,
  clock: RechargeClock = {
    setTimeout: (callback, ms) => setTimeout(callback, ms),
    clearTimeout: (handle) => { clearTimeout(handle as number) },
    now: () => Date.now(),
  },
): RechargeTracker {
  let orderId: string | undefined
  let startedAt = 0
  let attempts = 0
  let timer: unknown

  const cancelTimer = (): void => {
    if (timer !== undefined) clock.clearTimeout(timer)
    timer = undefined
  }
  const stop = (): void => {
    cancelTimer()
    orderId = undefined
  }
  const check = async (id: string): Promise<UrjarvisRechargeOrder['status'] | undefined> => {
    const outcome = await operations.rechargeStatus(id)
    // A newer order, or a stop, took over while this check ran.
    if (orderId !== id) return undefined
    if (!outcome.ok) {
      if (outcome.code === 'signed-out' || outcome.code === 'invalid-input' || outcome.code === 'rejected') stop()
      return undefined
    }
    store.trackRecharge(outcome.order)
    if (outcome.order.status !== 'pending') stop()
    return outcome.order.status
  }
  const schedule = (id: string): void => {
    cancelTimer()
    if (orderId !== id || clock.now() - startedAt >= RECHARGE_FOLLOW_MS) return
    timer = clock.setTimeout(() => {
      timer = undefined
      void check(id).then((status) => {
        attempts++
        if (status === 'pending' || status === undefined) schedule(id)
      })
    }, attempts === 0 ? 5_000 : rechargeDelay(attempts))
  }

  return {
    follow(order) {
      stop()
      store.trackRecharge(order)
      if (order.status !== 'pending') return
      orderId = order.orderId
      startedAt = clock.now()
      attempts = 0
      schedule(order.orderId)
    },
    async checkNow() {
      const id = orderId
      if (id === undefined) return undefined
      cancelTimer()
      const status = await check(id)
      if (orderId === id) {
        // A manual check resets the wait, so automatic checks keep going after a click.
        startedAt = Math.max(startedAt, clock.now() - RECHARGE_FOLLOW_MS + 60_000)
        schedule(id)
      }
      return status
    },
    following: () => orderId !== undefined,
    stop,
  }
}
