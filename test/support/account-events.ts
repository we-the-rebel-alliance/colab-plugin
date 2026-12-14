import type { AccountStatus, AccountTelemetry, AccountTelemetryTrace } from "@we-the-rebel-alliance/plugin-contract/accounts"

/** A recorder for tests that do not read the account log: it writes nothing. */
export const silentAccountEvents: AccountTelemetry = { record: () => undefined }

/** A recorder that keeps each status list and its trace, so a test can assert what the status handler gave it. */
export function recordingAccountEvents(): AccountTelemetry & {
  readonly lists: readonly (readonly AccountStatus[])[]
  readonly traces: readonly (AccountTelemetryTrace | undefined)[]
} {
  const lists: (readonly AccountStatus[])[] = []
  const traces: (AccountTelemetryTrace | undefined)[] = []
  return {
    lists,
    traces,
    record(statuses, trace) {
      lists.push([...statuses])
      traces.push(trace)
    },
  }
}
