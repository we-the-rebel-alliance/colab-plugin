/**
 * Disposable copies of the pinned plugin-contract conformance distribution for factory-observation tests.
 *
 * A clean copy proves a separately loaded public factory and verifier share trust with its own module. An
 * instrumented copy adds one test-only export of that copy's own `serializeSyntheticFixture`, exposing the callbacks
 * and MCP tools the factory retained behind its private WeakMap without changing dependencies or production exports.
 */
import { appendFileSync, cpSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import type * as Conformance from "@we-the-rebel-alliance/plugin-contract/conformance"

type ConformanceModule = typeof import("@we-the-rebel-alliance/plugin-contract/conformance")

export interface ObservedFixture {
  readonly serialized: {
    readonly plugin: string
    readonly accounts: readonly unknown[]
    readonly state: Readonly<Record<string, unknown>>
    readonly inputs: Readonly<Record<string, unknown>>
    readonly expectedEffects: Readonly<Record<string, unknown>>
    readonly uncertain?: { readonly method: string }
    readonly mcpTools: readonly unknown[]
    readonly hasFetch: boolean
    readonly hasAnswerAsk: boolean
    readonly hasMcp: boolean
    readonly hasMcpCall: boolean
  }
  readonly adapters: Readonly<Record<string, unknown>>
}

export interface KitGraph {
  readonly mod: ConformanceModule
  readonly observe: ((fixture: Conformance.SyntheticProviderFixture) => ObservedFixture) | undefined
}

export interface KitFactoryGraphs {
  readonly clean: KitGraph
  readonly probe: KitGraph
  readonly dispose: () => void
}

export async function loadKitFactoryGraphs(): Promise<KitFactoryGraphs> {
  const distribution = dirname(fileURLToPath(import.meta.resolve("@we-the-rebel-alliance/plugin-contract/conformance")))
  const temporary = mkdtempSync(join(tmpdir(), "colab-kit-graphs-"))
  const load = async (name: string, instrument: boolean): Promise<KitGraph> => {
    const copy = join(temporary, name)
    cpSync(distribution, copy, { recursive: true })
    const chunks = join(copy, "chunks")
    const files = readdirSync(chunks)
      .filter((file) => file.endsWith(".js"))
      .map((file) => join(chunks, file))
    const entries = files.filter((file) => readFileSync(file, "utf8").includes("function serializeSyntheticFixture("))
    if (entries.length !== 1) throw new Error(`expected one serialization chunk, found ${entries.length}`)
    if (instrument) appendFileSync(entries[0]!, "\nexport { serializeSyntheticFixture as observeRealFixture }\n")
    const mod = (await import(pathToFileURL(join(copy, "conformance.js")).href)) as ConformanceModule
    const observe = instrument
      ? ((await import(pathToFileURL(entries[0]!).href)) as {
          readonly observeRealFixture: (fixture: Conformance.SyntheticProviderFixture) => ObservedFixture
        }).observeRealFixture
      : undefined
    return { mod, observe }
  }
  try {
    const clean = await load("clean", false)
    const probe = await load("probe", true)
    return { clean, probe, dispose: () => rmSync(temporary, { recursive: true, force: true }) }
  } catch (error) {
    rmSync(temporary, { recursive: true, force: true })
    throw error
  }
}
