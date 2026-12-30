/**
 * The `colab.specs` snapshot: the runtime specs or Enterprise templates the account may use, as a `table` (at most 100
 * rows). It keeps the accelerator allow-list verdict for a consumer account and the unverified list-price rate for an
 * Enterprise account. Verdicts are plugin words, and the answer is marked `trust: "untrusted"`.
 */
import type { MethodCall } from "@we-the-rebel-alliance/plugin-contract/register"
import { providerContext } from "../handlers/context.js"
import type { ResolvedAccount } from "../options.js"
import { lastSegment } from "../provider/enterprise/ids.js"
import { specLabel } from "../provider/execution/views.js"
import { specs } from "../provider/execution/views.js"
import type { Deps } from "../provider/index.js"

export const SPECS = "specs"
export const MAX_ROWS = 100
const MAX_COLUMNS = 6

export interface SpecsSnapshot {
  readonly data: {
    readonly columns: readonly { readonly key: string; readonly label: string }[]
    readonly rows: readonly Readonly<Record<string, string | number | boolean | null>>[]
  }
  readonly asOf: string
  readonly trust: "untrusted"
}

const COLUMNS = [
  { key: "id", label: "Spec or template" },
  { key: "kind", label: "Kind" },
  { key: "eligible", label: "Eligible" },
  { key: "allowed", label: "Allowed" },
  { key: "usdPerHour", label: "USD per hour" },
  { key: "verdict", label: "Verdict" },
] as const

const cut = (text: string, max: number) => (text.length <= max ? text : `${text.slice(0, max - 1)}…`)

/** The spec and template snapshot for one account. The provider handler owns the allow-list and price logic. */
export async function readSpecs(deps: Pick<Deps, "colab" | "vertex" | "clock" | "options" | "prices">, account: ResolvedAccount, call: MethodCall): Promise<SpecsSnapshot> {
  call.signal.throwIfAborted()
  const ctx = providerContext(deps as Deps, account, call)
  const answer = await specs.run({}, ctx)
  if (answer.state !== "ok") throw new Error(answer.message)
  const rows = answer.specs.slice(0, MAX_ROWS).map((entry) => {
    if (entry.key !== undefined) {
      return {
        id: specLabel(entry.key),
        kind: "spec",
        eligible: entry.eligible ?? null,
        allowed: entry.allowed,
        usdPerHour: entry.usdPerHour ?? null,
        verdict: cut(entry.verdict, 200),
      }
    }
    if (entry.template !== undefined) {
      return {
        id: cut(lastSegment(entry.template), 128),
        kind: "template",
        eligible: null,
        allowed: entry.allowed,
        usdPerHour: entry.usdPerHour ?? null,
        verdict: cut(entry.verdict, 200),
      }
    }
    return {
      id: "default compute",
      kind: "default",
      eligible: null,
      allowed: entry.allowed,
      usdPerHour: entry.usdPerHour ?? null,
      verdict: cut(entry.verdict, 200),
    }
  })
  return {
    data: { columns: COLUMNS.slice(0, MAX_COLUMNS).map((column) => ({ ...column })), rows },
    asOf: deps.clock.now().toISOString(),
    trust: "untrusted",
  }
}
