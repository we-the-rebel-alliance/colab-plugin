import { describe, expect, test } from "vitest"
import { checkManifest, type JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { PLAN_ACTIONS, PLAN_ACTION_NAMES } from "../../src/domain/actions.js"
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

describe("the manifest", () => {
  test("validates and names one package and 32 methods, 8 of them pass-through", () => {
    const checked = checkManifest(manifest)
    expect(checked.ok, checked.ok ? "" : checked.problems.join("; ")).toBe(true)
    expect(pkg.name).toBe("@we-the-rebel-alliance/colab-plugin")
    expect(version).toBe("0.0.0")
    expect(manifest.plugin.name).toBe("colab")
    expect(manifest.plugin.summary.length).toBeLessThanOrEqual(400)
    expect(Object.keys(manifest.methods)).toHaveLength(32)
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
    expect(manifest.actions.map((action) => action.id)).toEqual(PLAN_ACTION_NAMES.map((action) => `colab.${action}`))
    expect(manifest.events).toEqual({ changed: {} })
    expect(manifest.plugin.summary).not.toMatch(/colab_[a-z]/)
  })

  test("every write plan is one declared action, previewed and committed by the plan's own pair", () => {
    const byAction = new Map(manifest.actions.map((action) => [action.id, action]))
    for (const name of PLAN_ACTION_NAMES) {
      const action = byAction.get(`colab.${name}`)
      expect(action, name).toBeDefined()
      const category = PLAN_ACTIONS[name].category
      expect({ name, preview: action?.preview, commit: action?.commit }).toEqual({
        name,
        preview: `plan_${category}`,
        commit: category,
      })
      expect({ name, irreversible: action?.effect === "irreversible" }).toEqual({
        name,
        irreversible: category === "delete",
      })
    }
  })

  test("every action input property has a title, at every depth", () => {
    for (const action of manifest.actions) {
      for (const property of properties(action.input)) {
        expect(property.title?.trim(), `${action.id} ${property.path}`).toMatch(/^\S/)
      }
    }
  })

  test("registers exactly the declared register methods; a pass-through tool has no handler", () => {
    const { deps } = fakeDeps({ options: { access: "all", accounts: { work: {}, personal: {} } } })
    const profiles = accountsFor(manifest, { accounts: { work: {}, personal: {} } })
    const handlers = createHandlers({ deps, manifest, version, hostVersion: "2.4.1", profiles, problems: [], accountEvents: silentAccountEvents })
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
