import type { AccountStatus, AccountTelemetry } from "@we-the-rebel-alliance/plugin-contract/accounts"

/** A recorder for tests that do not read the account log: it writes nothing. */
export const silentAccountEvents: AccountTelemetry = { record: () => undefined }

/** A recorder that keeps each status list, so a test can assert what the status handler gave it. */
export function recordingAccountEvents(): AccountTelemetry & { readonly lists: readonly (readonly AccountStatus[])[] } {
  const lists: (readonly AccountStatus[])[] = []
  return {
    lists,
    record(statuses) {
      lists.push([...statuses])
    },
  }
}
