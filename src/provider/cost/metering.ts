/**
 * The cost, bound and usage shapes every spend action shows and returns.
 *
 * Three facts stay separate: a list-price estimate from an unverified bundled table, a provider charge the plugin cannot read
 * (actual billed currency), and an unpriced unit such as a consumer runtime-hour. Consumer compute has no published
 * per-hour rate or balance, so a paid consumer runtime or run has no USD price or enforceable USD ceiling. On stock
 * OpenCode the preview discloses the contract's unknown-price shape in runtime-hours or seconds and the commit asks
 * freshly before dispatch; a hosted or signed-grant path stays strictly USD-bounded and refuses before dispatch. The
 * free tier has no charge and keeps working. Enterprise jobs and schedules use the bundled unverified us-central1
 * table, with exact whole microdollar bounds and a hard ceiling. Their commits carry an estimate, never a settled bill:
 * actual Google Cloud usage remains unknown until reconciled in Google Cloud Billing.
 */
import { ColabError } from "../../domain/errors.js"
import type { RuntimeSpecKey, SubscriptionTier } from "../ports.js"
import { durationMicros, microsToUsd, positiveUsdMicros, usdMicros } from "./micros.js"
import { PRICES_AS_OF, PRICES_PROVENANCE, PRICES_REGION, PRICES_SOURCE } from "../enterprise/prices.js"

export const FREE_TIER: SubscriptionTier = "SUBSCRIPTION_TIER_FREE"

/** Where a cost authority comes from: a hosted or signed-grant path, or stock OpenCode's plugin-local path. */
export type SpendAuthority = "host" | "plugin-local"

/** The contract's unknown-price spend shape, in a vendor unit. Never usd or usd_micros for a charged call. */
export interface UnknownUnitCost {
  readonly kind: "unknown"
  readonly unit: string
  readonly limit?: number
  readonly estimate?: number
  readonly note?: string
}

/** The note every stock-OpenCode paid consumer cost carries when auto-release is active, under the contract's 160 character limit. */
export const CONSUMER_UNKNOWN_NOTE = "Google publishes no consumer compute price; this is the configured bound, not a dollar amount."

/** The note shown whenever automation does not release runtimes automatically. */
export const NO_AUTO_RELEASE_NOTE = "Nothing releases this runtime by itself. It uses compute until you release it."

/** The unknown-price bound of a paid consumer runtime.create, in runtime-hours; omits limit when nothing releases it. */
export function consumerRuntimeUnknownCost(maxHours: number, autoRelease = true): UnknownUnitCost {
  if (!autoRelease) {
    return { kind: "unknown", unit: "runtime-hours", note: NO_AUTO_RELEASE_NOTE }
  }
  return { kind: "unknown", unit: "runtime-hours", limit: maxHours, note: CONSUMER_UNKNOWN_NOTE }
}

/** The unknown-price bound of a paid consumer run, in seconds, capped by maxRunSeconds. */
export function consumerRunUnknownCost(maxRunSeconds: number): UnknownUnitCost {
  return { kind: "unknown", unit: "seconds", limit: maxRunSeconds, note: CONSUMER_UNKNOWN_NOTE }
}

export const CONSUMER_PRICING_GAP =
  "Google publishes no consumer compute-unit rate or balance, so this plugin cannot establish a USD price or an enforceable USD ceiling for paid consumer compute."

export const BILLING_RECONCILIATION =
  "The bundled price table has unverified provenance and gives a list-price estimate, not a bill. Reconcile actual usage in Google Cloud Billing; do not retry automatically from this estimate."

/** A free path: no provider charge, no priced units and nothing to settle. */
export const freeCost = (basis = "free-tier"): Readonly<Record<string, unknown>> => ({
  class: "free",
  basis,
  pricing: { status: "free", ratesKnown: true },
  payable: true,
  measured: false,
  settled: true,
  unknown: [],
})

/** Consumer runtime.create: priced in runtime-hours at best; a paid path has no USD price or enforceable ceiling. */
export function consumerRuntimeCost(input: {
  readonly tier: SubscriptionTier
  readonly spec: RuntimeSpecKey
  readonly maxHours: number
  readonly autoReleaseMinutes: number
  readonly autoRelease?: boolean
  readonly authority?: SpendAuthority
}): Readonly<Record<string, unknown>> {
  const autoRelease = input.autoRelease ?? true
  if (input.tier === FREE_TIER) {
    return {
      ...freeCost(),
      tier: input.tier,
      bound: autoRelease
        ? { unit: "runtime-hours", maxHours: input.maxHours, maxSeconds: input.maxHours * 3600, kind: "lease", enforceable: true }
        : { unit: "runtime-hours", kind: "manual", enforceable: false },
      ...(autoRelease ? {} : { note: NO_AUTO_RELEASE_NOTE }),
    }
  }
  const local = (input.authority ?? "plugin-local") === "plugin-local"
  return {
    class: "metered",
    basis: "unknown",
    tier: input.tier,
    pricing: {
      status: "unknown",
      ratesKnown: false,
      source: null,
      asOf: null,
      reason: CONSUMER_PRICING_GAP,
    },
    bound: autoRelease
      ? {
          unit: "runtime-hours",
          maxHours: input.maxHours,
          maxSeconds: input.maxHours * 3600,
          autoReleaseMinutes: input.autoReleaseMinutes,
          kind: "lease",
          guaranteedUpperBound: false,
          enforceable: false,
        }
      : {
          unit: "runtime-hours",
          kind: "manual",
          guaranteedUpperBound: false,
          enforceable: false,
        },
    ceiling: null,
    measured: false,
    settled: false,
    payable: local,
    unknown: ["consumer compute rate", "actual billed currency", autoRelease ? "runtime lifetime after the lease" : "runtime lifetime until released"],
    ...(local
      ? {
          note: autoRelease ? CONSUMER_UNKNOWN_NOTE : NO_AUTO_RELEASE_NOTE,
          reconciliation: autoRelease
            ? "The lease and cleanup bound runtime lifetime; Google's consumer compute price and the account's balance stay unknown."
            : `${NO_AUTO_RELEASE_NOTE} Google's consumer compute price and the account's balance stay unknown.`,
        }
      : {
          refusal: "paid consumer runtime.create is refused before dispatch without a published rate and an enforceable USD ceiling",
          reconciliation: "Use a Colab Enterprise account with the unverified bundled price table or a free-tier account; do not retry this paid path.",
        }),
  }
}

/** Consumer run: the duration is bounded by timeoutSec, but a paid run still has no published price or USD ceiling. */
export function consumerRunCost(input: {
  readonly tier: SubscriptionTier
  readonly timeoutSec: number
  readonly maxRunSeconds: number
  readonly runtimeSpec?: string
  readonly authority?: SpendAuthority
}): Readonly<Record<string, unknown>> {
  if (input.tier === FREE_TIER) {
    return {
      ...freeCost(),
      tier: input.tier,
      bound: { unit: "runtime-hours", seconds: input.timeoutSec, maxRuntimeHours: input.timeoutSec / 3600, maxRunSeconds: input.maxRunSeconds, kind: "kernel-watchdog", enforceable: true },
    }
  }
  const local = (input.authority ?? "plugin-local") === "plugin-local"
  return {
    class: "metered",
    basis: "unknown",
    tier: input.tier,
    pricing: {
      status: "unknown",
      ratesKnown: false,
      source: null,
      asOf: null,
      reason: CONSUMER_PRICING_GAP,
    },
    bound: {
      unit: "runtime-hours",
      seconds: input.timeoutSec,
      maxRuntimeHours: input.timeoutSec / 3600,
      maxRunSeconds: input.maxRunSeconds,
      kind: "kernel-watchdog",
      guaranteedUpperBound: true,
      enforceable: true,
    },
    ceiling: null,
    measured: false,
    settled: false,
    payable: local,
    unknown: ["consumer compute rate", "actual billed currency", ...(input.runtimeSpec !== undefined ? [`price of ${input.runtimeSpec}`] : [])],
    ...(local
      ? {
          note: CONSUMER_UNKNOWN_NOTE,
          reconciliation: "The kernel watchdog bounds the run duration; Google's consumer compute price and the account's balance stay unknown.",
        }
      : {
          refusal: "paid consumer run is refused before dispatch without a published rate and an enforceable USD ceiling",
          reconciliation: "Use a Colab Enterprise account with a bounded job or a free-tier account; do not retry this paid path.",
        }),
  }
}

/** Refuse a paid consumer path on a hosted or signed-grant authority before any provider call, naming the missing requirement. */
export function refusePaidConsumerPath(what: "runtime.create" | "run"): never {
  throw new ColabError(
    "ESTIMATE_UNKNOWN",
    `Paid consumer ${what} has no published compute rate and no enforceable USD ceiling, so a hosted or signed-grant path refused it before dispatch.`,
    {
      next: "Use a Colab Enterprise account, whose bundled unverified price table gives a bounded estimate and ceiling, or a free-tier account; on stock OpenCode the commit carries an unknown-price bound and asks freshly under ask-changes or a user ask rule. Do not retry this hosted or signed-grant paid path.",
    },
  )
}

export interface EnterpriseCostInput {
  readonly usdPerHourMicros: number
  readonly timeoutMinutes: number
  readonly estimateMicros: number
  readonly capMicros: number
  readonly ceilingMicros: number
  readonly pricing: {
    readonly source?: string
    readonly asOf?: string
    readonly region?: string
    readonly overridden?: boolean
  }
  readonly kind: "job.create" | "schedule.create" | "schedule.update" | "schedule.resume"
  readonly totals?: {
    readonly perRunMicros: number
    readonly perMonthMicros?: number
    readonly totalMicros?: number
    readonly runsPerMonth?: number
    readonly totalRuns?: number
  }
}

/**
 * An Enterprise spend action's cost block: exact whole microdollars, an unverified list price, a finite compute estimate
 * bound, the cap and the hard ceiling. It never claims a measured charge or a settled bill.
 */
export function enterpriseCost(input: EnterpriseCostInput): Readonly<Record<string, unknown>> {
  const rateMicros = positiveUsdMicros(microsToUsd(input.usdPerHourMicros))
  if (rateMicros === undefined || rateMicros !== input.usdPerHourMicros) {
    throw new ColabError("ESTIMATE_UNKNOWN", "The hourly USD rate does not convert exactly to whole microdollars.", {
      next: "Use a rate with at most six decimal places, or a machine in the unverified bundled price table.",
    })
  }
  const capMicros = usdMicros(microsToUsd(input.capMicros))
  const ceilingMicros = usdMicros(microsToUsd(input.ceilingMicros))
  const estimateMicros = usdMicros(microsToUsd(input.estimateMicros))
  if (
    capMicros === undefined ||
    ceilingMicros === undefined ||
    estimateMicros === undefined ||
    capMicros <= 0 ||
    ceilingMicros <= 0 ||
    capMicros > ceilingMicros ||
    estimateMicros > capMicros
  ) {
    throw new ColabError("COST_CAP", "The estimate, cap and ceiling are not finite whole-microdollar USD amounts within the ceiling.", {
      next: "Lower the timeout or machine, or raise maxUsd up to maxJobUsdCeiling.",
    })
  }
  const timeoutSeconds = input.timeoutMinutes * 60
  const recomputed = durationMicros(rateMicros, timeoutSeconds)
  if (recomputed === undefined || recomputed > estimateMicros) {
    throw new ColabError("ESTIMATE_UNKNOWN", "The compute estimate cannot be bounded in whole microdollars.", {
      next: "Shorten the timeout or use a priced machine with a rate at most six decimal places.",
    })
  }
  const unknown = ["verified pricing source and retrieval date", "provisioning time", "a template's own disk", "Google's actual billed amount"]
  return {
    class: "metered",
    basis: "list-price-estimate",
    estimateKind: "list-price-estimate",
    kind: input.kind,
    currency: "USD",
    pricing: {
      status: PRICES_PROVENANCE.status,
      verified: PRICES_PROVENANCE.verified,
      evidence: PRICES_PROVENANCE.evidence,
      ratesKnown: true,
      source: input.pricing.source ?? PRICES_SOURCE,
      asOf: input.pricing.asOf ?? PRICES_AS_OF,
      region: input.pricing.region ?? PRICES_REGION,
      ...(input.pricing.overridden !== undefined ? { overridden: input.pricing.overridden } : {}),
    },
    estimate: {
      usd: microsToUsd(estimateMicros),
      usdMicros: estimateMicros,
      usdPerHour: microsToUsd(rateMicros),
      usdPerHourMicros: rateMicros,
      timeoutMinutes: input.timeoutMinutes,
    },
    bound: {
      usd: microsToUsd(estimateMicros),
      usdMicros: estimateMicros,
      timeoutMinutes: input.timeoutMinutes,
      timeoutSeconds,
      kind: "execution-timeout-compute-bound",
      guaranteedUpperBound: false,
      excludes: unknown,
    },
    cap: { usd: microsToUsd(capMicros), usdMicros: capMicros },
    ceiling: { usd: microsToUsd(ceilingMicros), usdMicros: ceilingMicros },
    ...(input.totals !== undefined
      ? {
          totals: {
            perRunUsd: microsToUsd(input.totals.perRunMicros),
            perRunUsdMicros: input.totals.perRunMicros,
            ...(input.totals.perMonthMicros !== undefined
              ? { perMonthUsd: microsToUsd(input.totals.perMonthMicros), perMonthUsdMicros: input.totals.perMonthMicros }
              : {}),
            ...(input.totals.totalMicros !== undefined ? { totalUsd: microsToUsd(input.totals.totalMicros), totalUsdMicros: input.totals.totalMicros } : {}),
            ...(input.totals.runsPerMonth !== undefined ? { runsPerMonth: input.totals.runsPerMonth } : {}),
            ...(input.totals.totalRuns !== undefined ? { totalRuns: input.totals.totalRuns } : {}),
          },
        }
      : {}),
    measured: false,
    measuredBillingAvailable: false,
    settled: false,
    chargeStatus: "unsettled",
    payable: true,
    unknown,
    reconciliation: BILLING_RECONCILIATION,
  }
}

/** Exact cost block for an Enterprise commit after dispatch: the same estimate, explicitly unsettled. */
export function unsettledCommitCost(previewCost: Readonly<Record<string, unknown>>, extra: Readonly<Record<string, unknown>> = {}): Readonly<Record<string, unknown>> {
  return {
    ...previewCost,
    measured: false,
    measuredBillingAvailable: false,
    settled: false,
    chargeStatus: "unsettled",
    ...extra,
  }
}


/**
 * The spend bound a plan or commit answer states for the register: an exact finite USD upper bound in whole USD
 * micros, a zero bound for a free path, or the contract's unknown-price shape on stock OpenCode. A charged call never
 * gets a zero-dollar placeholder, and a hosted or signed-grant path refuses an unpriced cost rather than emitting one.
 */
export function previewCostBound(
  cost: Readonly<Record<string, unknown>> | undefined,
  authority: SpendAuthority = "plugin-local",
): Readonly<Record<string, unknown>> {
  const microsOf = (value: unknown): number | undefined => {
    if (typeof value === "number" && Number.isFinite(value) && Number.isSafeInteger(value) && value >= 0) return value
    return undefined
  }
  if (cost === undefined || cost["class"] === "free") return { usd_micros: 0, kind: "bound" }
  if (cost["kind"] === "unknown") {
    if (authority !== "plugin-local") {
      throw new ColabError("ESTIMATE_UNKNOWN", "An unknown-price cost is not accepted on a hosted or signed-grant path.", {
        next: "Use a path with an exact USD bound, or run on stock OpenCode where the unknown-price bound is disclosed.",
      })
    }
    return { ...cost }
  }
  const nested = (key: string): Record<string, unknown> | undefined => {
    const value = cost[key]
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
  }
  const totals = nested("totals")
  const cap = nested("cap")
  const bound = nested("bound")
  const estimate = nested("estimate")
  const crate = nested("ceiling")
  const kind = cost["kind"]
  const isSchedule = kind === "schedule.create" || kind === "schedule.update" || kind === "schedule.resume"
  const micros =
    microsOf(totals?.["totalUsdMicros"]) ??
    microsOf(totals?.["totalMicros"]) ??
    (kind === "schedule.update" || kind === "schedule.resume" ? microsOf(totals?.["perMonthUsdMicros"]) : undefined) ??
    (isSchedule ? undefined : microsOf(cap?.["usdMicros"]) ?? microsOf(bound?.["usdMicros"]) ?? microsOf(estimate?.["usdMicros"]) ?? microsOf(crate?.["usdMicros"]))
  if (micros !== undefined) return { usd_micros: micros, kind: "bound" }
  if (isSchedule) {
    if (authority !== "plugin-local") {
      throw new ColabError("ESTIMATE_UNKNOWN", "The schedule's total cost is unknown and cannot be bounded on a hosted or signed-grant path.", {
        next: "Use maxRunCount or a shorter endTime so the schedule's total runs can be counted.",
      })
    }
    return { kind: "unknown", unit: "runs", note: "Total schedule cost is unknown (too many runs or uncountable end date)." }
  }
  if (cost["basis"] === "unknown") {
    if (authority !== "plugin-local") {
      throw new ColabError("ESTIMATE_UNKNOWN", "A paid consumer cost has no exact USD bound on a hosted or signed-grant path.", {
        next: "Use a Colab Enterprise account with a bounded estimate or a free-tier account; do not retry this hosted paid path.",
      })
    }
    if (bound?.["kind"] === "kernel-watchdog" && typeof bound["maxRunSeconds"] === "number") return { ...consumerRunUnknownCost(bound["maxRunSeconds"]) }
    if (bound?.["kind"] === "manual") return { ...consumerRuntimeUnknownCost(0, false) }
    if (typeof bound?.["maxHours"] === "number") return { ...consumerRuntimeUnknownCost(bound["maxHours"]) }
  }
  throw new ColabError("ESTIMATE_UNKNOWN", "The cost has no exact whole-microdollar USD bound.", {
    next: "Pick a priced machine, add exact rates, or use an unknown-price path on stock OpenCode where it is disclosed.",
  })
}
