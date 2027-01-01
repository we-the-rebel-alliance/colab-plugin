/**
 * The public programmatic Colab synthetic provider fixture builder for plugin-contract conformance.
 *
 * `createFixture(factory = syntheticProviderFixture)` builds the complete fixture from the independent frozen public
 * reference module, passes the matching callbacks to the caller's factory and returns that factory's trusted value, so
 * `runConformance` and this repository's programs use the same fixture identity. The pinned contract v0.8.3 worker is
 * not run here; the direct handler and packed-host proofs live beside this module.
 */
import {
  type SyntheticProviderFixture,
  type SyntheticProviderFixtureSpec,
  syntheticProviderFixture,
} from "@we-the-rebel-alliance/plugin-contract/conformance"
import { isDeepStrictEqual } from "node:util"
import { colabFixtureReference, deepFreeze } from "./colab-fixture-reference.js"

export * from "./colab-fixture-reference.js"

const exactFrozenGraph = (value: unknown, active = new Set<object>()): boolean => {
  if (value === null) return true
  if (typeof value === "string" || typeof value === "boolean") return true
  if (typeof value === "number") return Number.isFinite(value)
  if (typeof value !== "object" || !Object.isFrozen(value) || active.has(value)) return false
  const array = Array.isArray(value)
  const prototype = Object.getPrototypeOf(value)
  if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) return false
  const keys = Reflect.ownKeys(value)
  if (array && keys.length !== (value as readonly unknown[]).length + 1) return false
  active.add(value)
  const valid = keys.every((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (descriptor === undefined || descriptor.configurable || !("value" in descriptor) || descriptor.writable) return false
    if (array && key === "length") return descriptor.enumerable === false
    if (array && (typeof key !== "string" || !/^(0|[1-9]\d*)$/.test(key) || Number(key) >= (value as readonly unknown[]).length)) return false
    if (typeof key !== "string" || !descriptor.enumerable) return false
    return exactFrozenGraph(descriptor.value, active)
  })
  active.delete(value)
  return valid
}

/**
 * Refuse a factory result whose public own data descriptors, values, prototypes or frozen graph do not exactly match
 * the complete frozen reference captured before the factory ran. Optional newer-kit `options` and `mcpStatus` are
 * allowed only with their default empty values. Hidden adapter callbacks are deliberately not compared here because
 * the owning kit keeps them in its private store; the caller checks those with that module's own verifier/observer.
 */
function assertPublicFixture(value: unknown, reference: SyntheticProviderFixtureSpec): SyntheticProviderFixture {
  if (typeof value !== "object" || value === null || !exactFrozenGraph(value)) {
    throw new Error("the synthetic provider factory returned a fixture without exact frozen descriptors")
  }
  const expected = new Map<string, unknown>([
    ["kind", "synthetic-provider-fixture"],
    ["plugin", reference.plugin],
    ["accounts", reference.accounts ?? []],
    ["state", reference.state ?? {}],
    ["inputs", reference.inputs ?? {}],
    ["expectedEffects", reference.expectedEffects ?? {}],
    ...(reference.uncertain === undefined ? [] : [["uncertain", reference.uncertain] as const]),
  ])
  const optional = new Set(["options", "mcpStatus"])
  const keys = Reflect.ownKeys(value)
  if (!keys.every((key) => typeof key === "string" && (expected.has(key) || optional.has(key)))) {
    throw new Error("the synthetic provider factory returned extra or unexpected public fixture fields")
  }
  for (const [key, wanted] of expected) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (descriptor === undefined || !("value" in descriptor) || !isDeepStrictEqual(descriptor.value, wanted)) {
      throw new Error(`the synthetic provider factory returned a different public field ${key}`)
    }
  }
  for (const key of optional) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (descriptor !== undefined && (!("value" in descriptor) || !isDeepStrictEqual(descriptor.value, {}))) {
      throw new Error(`the synthetic provider factory returned unsupported values for ${key}`)
    }
  }
  return value as SyntheticProviderFixture
}

/**
 * Build the exact fixture with any public syntheticProviderFixture factory. Passing a newer contract's factory lets a
 * separate runConformance exercise this same fixture without changing the repository's pinned dependency. The
 * complete reference is assembled and deeply frozen before the factory is invoked, and the factory receives frozen
 * copies of every identity field with the exact same callbacks. The returned public fixture is then checked against
 * that reference for exact own data descriptors, recursively frozen contents and the allowed newer-kit defaults.
 */
export function createFixture(factory: (spec: SyntheticProviderFixtureSpec) => SyntheticProviderFixture = syntheticProviderFixture): SyntheticProviderFixture {
  const reference = colabFixtureReference()
  if (reference.mcp === undefined) throw new Error("the Colab fixture reference has no MCP backend")
  const spec = deepFreeze<SyntheticProviderFixtureSpec>({
    plugin: reference.plugin,
    accounts: structuredClone(reference.accounts),
    state: structuredClone(reference.state),
    inputs: structuredClone(reference.inputs),
    expectedEffects: structuredClone(reference.expectedEffects),
    fetch: reference.fetch,
    answerAsk: reference.answerAsk,
    mcp: {
      tools: structuredClone(reference.mcp.tools),
      call: reference.mcp.call,
    },
  })
  return assertPublicFixture(factory(spec), reference)
}

/** The trusted programmatic fixture, consumable by the public conformance surface. */
export const colabSyntheticFixture: SyntheticProviderFixture = createFixture()
