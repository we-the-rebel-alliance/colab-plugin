import { hasConnectedAccount } from "@we-the-rebel-alliance/plugin-contract/accounts"

type AccountStatusState = { readonly state: "ready" | "needs_sign_in" | "error" }

export interface SkillsSync {
  /** Trigger an asynchronous status refresh to keep quiet skills aligned with connected accounts. */
  sync(): void
  /** Apply already-fetched account statuses directly without re-probing. */
  applyStatuses(statuses: readonly AccountStatusState[]): Promise<void>
  /** Ignore any in-flight refreshes after plugin teardown. */
  dispose(): void
}

/** Coordinates quiet-surface skill registration with live account connection changes. */
export function createSkillsSync(input: {
  readonly initialConnected: boolean
  readonly fetchStatuses: () => Promise<readonly AccountStatusState[] | undefined>
  readonly setConnected: (connected: boolean) => void | Promise<void>
}): SkillsSync {
  let generation = 0
  let disposed = false
  let lastConnected = input.initialConnected
  let targetConnected = input.initialConnected
  let pendingRetry = false

  const apply = async (statuses: readonly AccountStatusState[], seq: number): Promise<void> => {
    if (disposed || seq !== generation) return
    if (statuses.some((entry) => entry.state === "error") && !hasConnectedAccount(statuses)) {
      targetConnected = lastConnected
      pendingRetry = true
      return
    }
    const nextConnected = hasConnectedAccount(statuses)
    if (nextConnected === lastConnected && nextConnected === targetConnected && !pendingRetry) return
    targetConnected = nextConnected
    try {
      await Promise.resolve(input.setConnected(nextConnected))
      if (disposed || seq !== generation) return
      lastConnected = nextConnected
      pendingRetry = false
    } catch {
      if (!disposed && seq === generation) pendingRetry = true
    }
  }

  const sync = (): void => {
    if (disposed) return
    const seq = ++generation
    void input
      .fetchStatuses()
      .then(async (statuses) => {
        if (disposed || seq !== generation) return
        if (statuses === undefined) {
          pendingRetry = true
          return
        }
        await apply(statuses, seq)
      })
      .catch(() => {
        if (!disposed && seq === generation) pendingRetry = true
      })
  }

  return {
    sync,
    async applyStatuses(statuses) {
      if (disposed) return
      if (statuses.some((entry) => entry.state === "error") && !hasConnectedAccount(statuses)) {
        generation += 1
        targetConnected = lastConnected
        pendingRetry = true
        return
      }
      const seq = ++generation
      await apply(statuses, seq)
    },
    dispose() {
      disposed = true
      generation += 1
    },
  }
}
