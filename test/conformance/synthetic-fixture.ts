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
import { colabFixtureReference, deepFreeze } from "./colab-fixture-reference.js"

export * from "./colab-fixture-reference.js"

/**
 * Build the exact fixture with any public syntheticProviderFixture factory. Passing a newer contract's factory lets a
 * separate runConformance exercise this same fixture without changing the repository's pinned dependency. The
 * complete reference is assembled and deeply frozen before the factory is invoked, and the factory receives frozen
 * copies of every identity field with the exact same callbacks.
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
  return factory(spec)
}

/** The trusted programmatic fixture, consumable by the public conformance surface. */
export const colabSyntheticFixture: SyntheticProviderFixture = createFixture()
