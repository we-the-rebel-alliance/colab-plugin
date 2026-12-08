import { describe, expect, test } from "vitest"
import * as z from "zod"
import { checkManifest, type JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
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
  test("validates and names one package and 39 methods, 8 of them pass-through", () => {
    const checked = checkManifest(manifest)
    expect(checked.ok, checked.ok ? "" : checked.problems.join("; ")).toBe(true)
    expect(pkg.name).toBe("@we-the-rebel-alliance/colab-plugin")
    expect(version).toBe("0.0.4")
    expect(manifest.plugin.name).toBe("colab")
    expect(manifest.plugin.summary.length).toBeLessThanOrEqual(400)
    expect(Object.keys(manifest.methods)).toHaveLength(39)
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
    expect(manifest.sources.map((source) => source.id)).toEqual(["colab.runs", "colab.runtimes"])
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
      expect({ category, irreversible: action?.effect === "irreversible" }).toEqual({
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
    // Every non-read method either commits a plan or is `mcp:`; none is a direct write with no preview.
    for (const [name, method] of Object.entries(manifest.methods)) {
      if (method.class === "read" || name.startsWith("mcp:")) continue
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
    const handlers = createHandlers({ deps, manifest, version, hostVersion: "2.4.5", profiles, problems: [], accountEvents: silentAccountEvents })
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
    const handlers = createHandlers({ deps, manifest, version, hostVersion: "2.4.5", profiles, problems: [], accountEvents: silentAccountEvents })
    const declared = Object.keys(manifest.methods).filter((name) => !name.startsWith("mcp:")).sort()
    expect(Object.keys(handlers).sort()).toEqual(declared)
  })

  test("declares the contract options: access, accounts and allowUntestedHost", () => {
    const properties = manifest.options.properties as Record<string, unknown>
    expect(properties.access).toBeTruthy()
    expect(properties.accounts).toBeTruthy()
    expect(properties.allowUntestedHost).toBeTruthy()
    expect(manifest.accounts?.via).toBe("mcp")
  })
})
