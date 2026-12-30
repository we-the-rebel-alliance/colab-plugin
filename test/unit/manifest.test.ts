import { describe, expect, test } from "vitest"
import * as z from "zod"
import { checkManifest, consentHash, consentProjection, manifestHash, type JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { assertHost } from "@we-the-rebel-alliance/plugin-contract/register"
import { PLAN_ACTIONS, PLAN_ACTION_NAMES } from "../../src/domain/actions.js"
import { PLAN_PARAMS } from "../../src/domain/contract.js"
import { manifest, pkg, version } from "../../src/manifest.js"
import { createHandlers } from "../../src/handlers/index.js"
import { accountsFor } from "../../src/accounts.js"
import { fakeDeps } from "../fakes/index.js"
import { silentAccountEvents } from "../support/account-events.js"

/** Every object property in a JSON Schema, at any depth, and whether it is titled. */
function properties(schema: JsonSchema, at = "input"): { path: string; title?: string }[] {
  const found: { path: string; title?: string }[] = []
  const record = schema as Record<string, unknown>
  const declared = record["properties"]
  if (typeof declared === "object" && declared !== null && !Array.isArray(declared)) {
    for (const [name, value] of Object.entries(declared as Record<string, unknown>)) {
      const path = `${at}.${name}`
      found.push({ path, title: typeof value === "object" && value !== null ? (value as Record<string, unknown>)["title"] as string | undefined : undefined })
      found.push(...properties(value as JsonSchema, path))
    }
  }
  for (const key of ["oneOf", "anyOf", "allOf"]) {
    const branches = record[key]
    if (Array.isArray(branches)) {
      for (const [index, branch] of branches.entries()) found.push(...properties(branch as JsonSchema, `${at}.${key}[${index}]`))
    }
  }
  if (typeof record["items"] === "object" && record["items"] !== null) found.push(...properties(record["items"] as JsonSchema, `${at}.items`))
  return found
}

/** The branches of a generic action's discriminated input. */
function branches(schema: JsonSchema): Record<string, unknown>[] {
  return ((schema as Record<string, unknown>)["oneOf"] as Record<string, unknown>[]) ?? []
}

/** A schema without the annotations that only a form reads, with the union keyword and keys in one order. */
function comparable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => comparable(item))
  if (typeof value !== "object" || value === null) return value
  const result: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value)) {
    if (key === "title" || key === "description" || key === "$schema") continue
    result[key === "oneOf" ? "anyOf" : key] = comparable(item)
  }
  return Object.fromEntries(Object.entries(result).sort(([left], [right]) => left.localeCompare(right)))
}

describe("the manifest", () => {
  test("validates as v2 and names one package and 46 methods, 8 of them pass-through", () => {
    const checked = checkManifest(manifest)
    expect(checked.ok, checked.ok ? "" : checked.problems.join("; ")).toBe(true)
    expect(pkg.name).toBe("@we-the-rebel-alliance/colab-plugin")
    expect(version).toBe("0.0.10")
    expect(manifest.version).toBe(2)
    expect(manifest.plugin.name).toBe("colab")
    expect(manifest.plugin.host).toEqual({ opencode: "2.6.7", tested: [] })
    expect(manifest.plugin.summary.length).toBeLessThanOrEqual(300)
    expect(Object.keys(manifest.methods)).toHaveLength(46)
    // Every change is previewed and then committed: the two plan/commit pairs and the seven direct tools' own.
    expect(Object.keys(manifest.methods).filter((name) => name.startsWith("plan_")).sort()).toEqual([
      "plan_cancel",
      "plan_cleanup",
      "plan_delete",
      "plan_download",
      "plan_edit",
      "plan_pause",
      "plan_run",
      "plan_upload",
      "plan_write",
    ])
    const passthrough = Object.entries(manifest.methods).filter(([name]) => name.startsWith("mcp:"))
    expect(passthrough).toHaveLength(8)
    expect(passthrough.every(([, method]) => method.class === "read")).toBe(true)
    expect(passthrough.map(([name]) => name)).toEqual([
      "mcp:colab_enterprise_get_notebook_runtime",
      "mcp:colab_enterprise_list_notebook_runtime_templates",
      "mcp:colab_enterprise_list_notebook_runtimes",
      "mcp:get_notebook_execution_schedule",
      "mcp:get_operation",
      "mcp:list_notebook_execution_schedules",
      "mcp:notebook_execution_get_job",
      "mcp:notebook_execution_list_jobs",
    ])
    expect(manifest.sources.map((source) => source.id)).toEqual(["colab.runs", "colab.runtimes", "colab.jobs", "colab.schedules", "colab.specs", "colab.usage"])
    expect(manifest.actions.map((action) => action.id)).toEqual([
      "colab.write",
      "colab.delete",
      "colab.edit",
      "colab.run",
      "colab.cancel",
      "colab.upload",
      "colab.download",
      "colab.pause",
      "colab.cleanup",
    ])
    expect(manifest.events).toEqual({ changed: {} })
    expect(manifest.plugin.summary).not.toMatch(/colab_[a-z]/)
  })

  test("starts on any host and reports untested, refusing only a missing required API", () => {
    const exact = assertHost({ app: { version: "2.6.7" } } as never, manifest)
    expect(exact).toMatchObject({ version: "2.6.7", range: "2.6.7", tested: false })
    const untested = assertHost({ app: { version: "2.7.0" } } as never, manifest)
    expect(untested.tested).toBe(false)
    expect(untested.note).toContain("OpenCode 2.7.0 is untested with colab")
    const partial = { app: { version: "2.6.7" }, tool: { transform() {} } }
    expect(() => assertHost(partial as never, manifest)).toThrow(/UNAVAILABLE: colab needs .*ctx\.agent\.list/)
  })

  test("every account-taking method declares explicit operations; probe and pass-through tools are never wildcards", () => {
    expect(manifest.methods.probe?.operations).toEqual(["colab.probe"])
    const expected: Record<string, readonly string[]> = {
      "mcp:colab_enterprise_get_notebook_runtime": ["aiplatform.projects.locations.notebookRuntimes.get"],
      "mcp:colab_enterprise_list_notebook_runtime_templates": ["aiplatform.projects.locations.notebookRuntimeTemplates.list"],
      "mcp:colab_enterprise_list_notebook_runtimes": ["aiplatform.projects.locations.notebookRuntimes.list"],
      "mcp:get_notebook_execution_schedule": ["aiplatform.projects.locations.schedules.get"],
      "mcp:get_operation": ["aiplatform.projects.locations.operations.get"],
      "mcp:list_notebook_execution_schedules": ["aiplatform.projects.locations.schedules.list"],
      "mcp:notebook_execution_get_job": ["aiplatform.projects.locations.notebookExecutionJobs.get"],
      "mcp:notebook_execution_list_jobs": ["aiplatform.projects.locations.notebookExecutionJobs.list"],
    }
    for (const [method, operations] of Object.entries(expected)) expect(manifest.methods[method]?.operations, method).toEqual(operations)
    for (const [name, item] of Object.entries(manifest.methods)) {
      if (item.accounts === "optional") expect(item.operations?.length, name).toBeGreaterThan(0)
    }
  })

  test("write and delete carry their own operations, and plan_write names drive.files.generateIds", () => {
    const write = manifest.methods.write!.operations ?? []
    const commitDelete = manifest.methods.delete!.operations ?? []
    expect(write).toContain("drive.files.generateIds")
    expect(manifest.methods.plan_write!.operations).toContain("drive.files.generateIds")
    expect(write).toContain("colaboratory.runtimes.create")
    expect(write).not.toContain("colaboratory.runtimes.delete")
    expect(write).not.toContain("aiplatform.projects.locations.notebookExecutionJobs.delete")
    expect(commitDelete).toContain("colaboratory.runtimes.delete")
    expect(commitDelete).not.toContain("colaboratory.runtimes.create")
    expect(commitDelete).not.toContain("drive.files.create")
    expect(commitDelete).not.toContain("drive.files.generateIds")
    expect(commitDelete).not.toContain("aiplatform.projects.locations.schedules.patch")
    expect(commitDelete).not.toContain("aiplatform.projects.locations.schedules.resume")
  })

  test("the two actions bind one-to-one with the commit methods and cover every plan action", () => {
    const byId = new Map(manifest.actions.map((action) => [action.id, action]))
    for (const category of ["write", "delete"] as const) {
      const action = byId.get(`colab.${category}`)
      expect(action, category).toBeDefined()
      expect({ category, preview: action?.preview, commit: action?.commit }).toEqual({
        category,
        preview: `plan_${category}`,
        commit: category,
      })
      expect({ category, irreversible: action?.effects.includes("irreversible") }).toEqual({
        category,
        irreversible: category === "delete",
      })
      const covered = branches(action!.input).map((branch) => (branch["properties"] as Record<string, Record<string, unknown>>)["action"]!["const"])
      expect({ category, covered }).toEqual({
        category,
        covered: PLAN_ACTION_NAMES.filter((name) => PLAN_ACTIONS[name].category === category),
      })
    }
  })

  test("every declared action previews and commits through its own pair, one-to-one", () => {
    const commits = new Map<string, number>()
    for (const action of manifest.actions) {
      expect({ action: action.id, preview: manifest.methods[action.preview]?.plans === true }).toEqual({ action: action.id, preview: true })
      expect({ action: action.id, commit: action.commit === action.preview }).toEqual({ action: action.id, commit: false })
      expect({ action: action.id, committing: manifest.methods[action.commit]?.commits }).toEqual({ action: action.id, committing: action.preview })
      commits.set(action.commit, (commits.get(action.commit) ?? 0) + 1)
    }
    // A commit method names at most one action, so `register` maps each commit to the grant's action without guessing.
    for (const [method, count] of commits) expect({ method, count }).toEqual({ method, count: 1 })
    // Every non-read method either commits a plan, manages dynamic accounts, or is `mcp:`; none is a direct write with no preview.
    for (const [name, method] of Object.entries(manifest.methods)) {
      if (method.class === "read" || name.startsWith("mcp:") || name === "accounts_add" || name === "accounts_remove") continue
      expect({ name, commits: method.commits !== undefined }).toEqual({ name, commits: true })
    }
  })

  test("every action input property has a title, at every depth", () => {
    for (const action of manifest.actions) {
      for (const property of properties(action.input)) {
        expect(property.title?.trim(), `${action.id} ${property.path}`).toMatch(/^\S/)
      }
    }
  })

  test("every action carries truthful copy, effects, reversibility and declared source prefixes", () => {
    const expected: Record<string, readonly string[]> = {
      "colab.write": ["spend"],
      "colab.delete": ["irreversible"],
      "colab.edit": ["local"],
      "colab.run": ["spend"],
      "colab.cancel": ["local"],
      "colab.upload": ["local"],
      "colab.download": ["local"],
      "colab.pause": ["local"],
      "colab.cleanup": ["irreversible"],
    }
    const sourceIds = manifest.sources.map((source) => source.id)
    for (const action of manifest.actions) {
      expect(action.title.trim(), action.id).not.toBe("")
      expect(action.title.length, action.id).toBeLessThanOrEqual(80)
      expect(action.description.trim(), action.id).not.toBe("")
      expect(action.description.length, action.id).toBeLessThanOrEqual(500)
      expect({ action: action.id, reversible: action.reversible }).toEqual({ action: action.id, reversible: false })
      expect(action.undo, action.id).toBeUndefined()
      expect(action.effects, action.id).toEqual(expected[action.id])
      if (action.effects.includes("local")) expect(action.effects, action.id).toHaveLength(1)
      if (action.appliesTo !== undefined) {
        for (const prefix of action.appliesTo.sources) {
          expect(sourceIds.some((source) => source === prefix || source.startsWith(`${prefix}.`)), `${action.id} ${prefix}`).toBe(true)
        }
      }
    }
  })

  test("every source is personal and classified work, with declared read methods and bounded bytes", () => {
    for (const source of manifest.sources) {
      expect({ source: source.id, private: source.private, category: source.category }).toEqual({ source: source.id, private: true, category: "work" })
      expect(source.signals, source.id).toEqual(["bus"])
      expect(manifest.events.changed, source.id).toEqual({})
      expect(source.operations.length, source.id).toBeGreaterThan(0)
      expect(manifest.methods[source.method]?.class, source.id).toBe("read")
      expect(source.maxBytes ?? 65_536, source.id).toBeLessThanOrEqual(1_048_576)
    }
  })

  test("every action's parameters keep the plan's own schema", () => {
    const all = manifest.actions.flatMap((action) => branches(action.input))
    const paramsOf = (id: string) => {
      const branch = all.find((entry) => ((entry["properties"] as Record<string, Record<string, unknown>>)["action"]!["const"]) === id)
      return (branch!["properties"] as Record<string, Record<string, unknown>>)["params"] as JsonSchema
    }
    for (const name of PLAN_ACTION_NAMES) {
      const expected = z.toJSONSchema(PLAN_PARAMS[name], { io: "input", unrepresentable: "any" })
      expect(comparable(paramsOf(name)), name).toEqual(comparable(expected))
    }
  })

  test("every direct action's input keeps the plan handler's schema, and no property loses its title", () => {
    const { deps } = fakeDeps({ options: { access: "all", accounts: { work: { access: "write" } } } })
    const profiles = accountsFor(manifest, { accounts: { work: { access: "write" } } })
    const handlers = createHandlers({ deps, manifest, version, hostVersion: "2.6.7", profiles, problems: [], accountEvents: silentAccountEvents })
    const direct = manifest.actions.filter((action) => ["edit", "run", "cancel", "upload", "download", "pause", "cleanup"].includes(action.commit))
    expect(direct.map((action) => action.id)).toEqual(["colab.edit", "colab.run", "colab.cancel", "colab.upload", "colab.download", "colab.pause", "colab.cleanup"])
    for (const action of direct) {
      const preview = handlers[`plan_${action.commit}`]
      expect({ action: action.id, preview: preview !== undefined }).toEqual({ action: action.id, preview: true })
      // The declared action and the plan handler answer the same input, so package.json cannot drift from the tool.
      expect(comparable(action.input), action.id).toEqual(comparable(preview!.input))
      for (const property of properties(action.input)) expect(property.title?.trim(), `${action.id} ${property.path}`).toMatch(/^\S/)
    }
  })

  test("registers exactly the declared register methods; a pass-through tool has no handler", () => {
    const { deps } = fakeDeps({ options: { access: "all", accounts: { work: {}, personal: {} } } })
    const profiles = accountsFor(manifest, { accounts: { work: {}, personal: {} } })
    const handlers = createHandlers({ deps, manifest, version, hostVersion: "2.6.7", profiles, problems: [], accountEvents: silentAccountEvents })
    const declared = Object.keys(manifest.methods).filter((name) => !name.startsWith("mcp:")).sort()
    expect(Object.keys(handlers).sort()).toEqual(declared)
  })

  test("v2 consent excludes only display labels and keeps the action and source declarations", () => {
    const full = manifestHash(manifest)
    const consent = consentHash(manifest)
    const projected = consentProjection(manifest) as unknown as Record<string, unknown>
    expect(full).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(consent).toMatch(/^sha256:[0-9a-f]{64}$/)
    expect(full).not.toBe(consent)
    expect(manifestHash(projected)).toBe(consent)
    const plugin = projected["plugin"] as Record<string, unknown>
    expect(plugin).not.toHaveProperty("title")
    expect(plugin).not.toHaveProperty("summary")
    expect(plugin).not.toHaveProperty("icons")
    expect(plugin).toMatchObject({ name: "colab", vendor: { id: "google" }, host: { opencode: "2.6.7", tested: [] } })
    const sources = projected["sources"] as Record<string, unknown>[]
    expect(sources.map((source) => source["service"])).toEqual([{ id: "colab.runs" }, { id: "colab.runtimes" }, { id: "colab.jobs" }, { id: "colab.schedules" }, { id: "colab.specs" }, { id: "colab.usage" }])
    expect((sources[1] as Record<string, unknown>)["private"]).toBe(true)
    expect((projected["actions"] as Record<string, unknown>[]).map((action) => action["effects"])).toContainEqual(["spend"])
    const renamed = structuredClone(manifest)
    ;(renamed.plugin as unknown as { title: string }).title = "Alternate display title"
    expect(consentHash(renamed)).toBe(consent)
    expect(manifestHash(renamed)).not.toBe(full)
    const changed = structuredClone(manifest)
    ;(changed.actions[0] as unknown as { effects: string[] }).effects = ["irreversible"]
    expect(consentHash(changed)).not.toBe(consent)
  })

  test("declares the contract options: access, accounts and allowUntestedHost", () => {
    const properties = manifest.options.properties as Record<string, unknown>
    expect(properties.access).toBeTruthy()
    expect(properties.accounts).toBeTruthy()
    expect(properties.allowUntestedHost).toBeTruthy()
    expect(manifest.accounts?.via).toBe("mcp")
  })

  test("every registered handler description is short single-line text and the namespace fits its limit", () => {
    const options = { access: "all", accounts: { work: { access: "write" } } }
    const { deps } = fakeDeps({ options })
    const profiles = accountsFor(manifest, options)
    const handlers = createHandlers({ deps, manifest, version, hostVersion: "2.6.7", profiles, problems: [], accountEvents: silentAccountEvents })
    for (const [name, handler] of Object.entries(handlers)) {
      expect(handler.description.trim(), name).not.toBe("")
      expect(handler.description, name).not.toMatch(/[\r\n]/)
      expect(handler.description.length, name).toBeLessThanOrEqual(300)
    }
    expect(manifest.plugin.summary.trim()).not.toBe("")
    expect(manifest.plugin.summary).not.toMatch(/[\r\n]/)
    expect(manifest.plugin.summary.length).toBeLessThanOrEqual(400)
  })
})
