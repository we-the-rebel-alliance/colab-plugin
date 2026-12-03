// The repository reads to the repository style: the README's sections, an MkDocs site, and the org's reusable
// workflows behind the required `ci` check. The rules live in principles/how-we-work/repository-style.md.
import { describe, expect, test } from "vitest"
import { spawnSync } from "node:child_process"
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import { join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { parse } from "yaml"

const ROOT = fileURLToPath(new URL("../..", import.meta.url))
const read = (file: string) => readFileSync(join(ROOT, file), "utf8")

const SECTIONS = ["What it does", "Contract", "Highlights", "30-second start", "Documentation", "Development", "Release", "Licence"]
const CONTRACT = ["For", "Not for", "Publishes", "Consumes", "Run by"]

/** The commit of we-the-rebel-alliance/.github that the org standard reviewed; every `uses:` pins it. */
const PIN = "494b0603415be54b4028b4c33e4f64b1a3d98266"
const reusable = (workflow: string) => `we-the-rebel-alliance/.github/.github/workflows/${workflow}@${PIN}`

type Step = { readonly if?: string; readonly run?: string; readonly uses?: string; readonly env?: Record<string, string> }
type Job = {
  readonly "runs-on"?: string
  readonly needs?: readonly string[]
  readonly if?: string
  readonly steps?: readonly Step[]
  readonly uses?: string
  readonly with?: Record<string, unknown>
  readonly permissions?: Record<string, string>
}
type Workflow = {
  readonly on?: Record<string, unknown>
  readonly concurrency?: Record<string, unknown>
  readonly jobs: Record<string, Job>
}

/** Run a workflow step's script with the gate's result envelope, and return its exit status. */
function gateStatus(script: string, results: string): number | null {
  return spawnSync("bash", ["-c", script], { env: { ...process.env, RESULTS: results }, encoding: "utf8" }).status
}

function prose(text: string): string {
  return text
    .replace(/(```|~~~).*?\1/gs, "")
    .replace(/<!--.*?-->/gs, "")
    .replace(/`[^`\n]*`/g, "")
}

function withoutFences(text: string): string {
  return text.replace(/<!--.*?-->/gs, "").replace(/(```|~~~).*?\1/gs, "")
}

function headings(text: string): string[] {
  return [...prose(text).matchAll(/^##\s+(.+)$/gm)].map((match) => match[1]!.trim().toLowerCase())
}

function pages(dir: string): string[] {
  return readdirSync(join(ROOT, dir)).flatMap((entry) => {
    const path = join(dir, entry)
    return statSync(join(ROOT, path)).isDirectory() ? pages(path) : path.endsWith(".md") ? [path] : []
  })
}

describe("the repository style", () => {
  test("the README carries the standard's sections, in order", () => {
    const found = headings(read("README.md"))
    let at = -1
    for (const section of SECTIONS) {
      const index = found.indexOf(section.toLowerCase())
      expect({ section, found: index > at }).toEqual({ section, found: true })
      at = index
    }
  })

  test("the README states the contract, its five lines each saying something", () => {
    const text = withoutFences(read("README.md"))
    const section = /^##\s+Contract\s*$([\s\S]*?)(?=\n##\s|(?![\s\S]))/m.exec(text)
    expect(section).not.toBeNull()
    for (const label of CONTRACT) {
      const line = new RegExp(`^\\s*[-*]\\s+\\*\\*${label}:\\*\\*(.*)$`, "m").exec(section?.[1] ?? "")
      expect({ label, line: line !== null, text: line?.[1].trim() !== "" }).toEqual({ label, line: true, text: true })
    }
  })

  test("the docs site carries the contract page, in full, under Reference", () => {
    const page = "docs/reference/contract.md"
    expect({ page, present: existsSync(join(ROOT, page)) }).toEqual({ page, present: true })
    const found = headings(read(page))
    for (const label of CONTRACT) {
      expect({ label, heading: found.includes(label.toLowerCase()) }).toEqual({ label, heading: true })
    }
    expect(read("mkdocs.yml")).toContain("  - Reference:\n      - Contract: reference/contract.md\n")
  })

  test("the docs site is present, on Material, and pinned", () => {
    for (const file of ["mkdocs.yml", "docs/index.md", "docs/requirements.txt"]) {
      expect({ file, present: existsSync(join(ROOT, file)) }).toEqual({ file, present: true })
    }
    expect(read("mkdocs.yml")).toContain("name: material")
    for (const line of read("docs/requirements.txt").split("\n").filter((item) => item.trim() !== "" && !item.startsWith("#"))) {
      expect({ line, pinned: line.includes("==") }).toEqual({ line, pinned: true })
    }
  })

  test("every page the site lists exists, and every relative link resolves", () => {
    const nav = read("mkdocs.yml").split("\n").flatMap((line) => {
      const match = /^\s+-\s+[^:]+:\s+(\S+\.md)$/.exec(line)
      return match === null ? [] : [match[1]!]
    })
    expect(nav.length).toBeGreaterThan(0)
    for (const page of nav) expect({ page, present: existsSync(join(ROOT, "docs", page)) }).toEqual({ page, present: true })
    for (const page of pages("docs")) {
      const body = prose(read(page))
      for (const match of body.matchAll(/\]\(([^)\s]+)\)/g)) {
        const target = match[1]!
        if (/^[a-z][a-z0-9+.-]*:/.test(target) || target.startsWith("#")) continue
        const path = target.split("#")[0]!
        if (path === "") continue
        const resolved = join(ROOT, page, "..", path)
        expect({ page: relative(ROOT, join(ROOT, page)), target, present: existsSync(resolved) }).toEqual({
          page: relative(ROOT, join(ROOT, page)),
          target,
          present: true,
        })
      }
    }
  })

  test("the plugin CI is the org's reusable one, and the required ci job needs every job", () => {
    const workflow = parse(read(".github/workflows/ci.yml")) as Workflow
    // A pull request, a push to master and the merge queue; a superseded pull request run is cancelled, master never.
    expect(Object.keys(workflow.on ?? {}).sort()).toEqual(["merge_group", "pull_request", "push"])
    expect(workflow.on?.push).toEqual({ branches: ["master"] })
    expect(workflow.concurrency).toEqual({
      group: "ci-${{ github.workflow }}-${{ github.ref }}",
      "cancel-in-progress": "${{ github.ref != 'refs/heads/master' }}",
    })
    const plugin = workflow.jobs.plugin
    expect({ uses: plugin?.uses }).toEqual({ uses: reusable("reusable-plugin-ci.yml") })
    expect(plugin?.with).toEqual({ runner: "boxd-public", install: true })
    // A called workflow's checks report as `plugin / check`, never as `ci`, so `ci` is a top-level job here.
    const ci = workflow.jobs.ci
    expect({ uses: ci?.uses, runsOn: ci?.["runs-on"] }).toEqual({ uses: undefined, runsOn: "boxd-public" })
    expect(ci?.needs).toEqual(expect.arrayContaining(["plugin", "pack"]))
    // GitHub counts a skipped required check as passed, so the gate runs even when a job fails and fails itself: run
    // its own script, and any result that is not a success must exit non-zero.
    expect(ci?.if).toBe("always()")
    const gate = ci?.steps?.find((step) => step.env?.RESULTS?.includes("needs.*.result"))
    expect({ gate: gate !== undefined }).toEqual({ gate: true })
    for (const results of ["success failure", "success skipped", "cancelled success"]) {
      expect({ results, status: gateStatus(gate?.run ?? "", results) }).toEqual({ results, status: 1 })
    }
    expect({ status: gateStatus(gate?.run ?? "", "success success") }).toEqual({ status: 0 })
    // The one step of the old `check` script the reusable does not run keeps its own job.
    expect(workflow.jobs.pack?.steps?.some((step) => step.run === "npm run test:pack")).toBe(true)
  })

  test("the Pages site is built and deployed by the org's reusable docs-publish workflow", () => {
    const workflow = parse(read(".github/workflows/docs.yml")) as { jobs: Record<string, Job> }
    const pages = workflow.jobs.pages
    expect({ uses: pages?.uses }).toEqual({ uses: reusable("reusable-docs-publish.yml") })
    expect(pages?.with).toEqual({ runner: "boxd-public" })
    // The called workflow checks the repository out, so the token carries `contents: read` beside the Pages scopes.
    expect(pages?.permissions).toEqual({ contents: "read", pages: "write", "id-token": "write" })
    // The deploy condition lives in the called workflow, so this repository runs no deploy of its own.
    const deploys = Object.values(workflow.jobs).filter((job) =>
      job.steps?.some((step) => step.uses?.startsWith("actions/deploy-pages@")),
    )
    expect(deploys).toEqual([])
  })

  test("the Release is made by the org's reusable plugin release workflow, whose sums are bare", () => {
    const workflow = parse(read(".github/workflows/release.yml")) as { jobs: Record<string, Job> }
    const release = workflow.jobs.release
    expect({ uses: release?.uses }).toEqual({ uses: reusable("reusable-plugin-release.yml") })
    expect(release?.with).toEqual({ runner: "boxd-public" })
    // The called publish job holds the write token, and its SHA256SUMS names each file by bare name.
    expect(release?.permissions).toEqual({ contents: "write" })
  })

  test("the org's baseline holds: no copied defaults, a private package, the description, strict docs and https", () => {
    // The org defaults live once, in we-the-rebel-alliance/.github.
    for (const file of [".github/ISSUE_TEMPLATE", ".github/PULL_REQUEST_TEMPLATE.md", "SECURITY.md"]) {
      expect({ file, present: existsSync(join(ROOT, file)) }).toEqual({ file, present: false })
    }
    const manifest = JSON.parse(read("package.json")) as { description: string; private?: boolean }
    expect(manifest.private).toBe(true)
    expect(manifest.description.length).toBeLessThanOrEqual(120)
    expect(manifest.description.endsWith(".")).toBe(false)
    // The contract resolves over https, so no ssh rewrite is needed to install it.
    expect(read("package-lock.json")).not.toContain("git+ssh://")
    for (const file of [".github/workflows/ci.yml", ".github/workflows/docs.yml", ".github/workflows/release.yml"]) {
      expect({ file, rewrite: read(file).includes("insteadOf") }).toEqual({ file, rewrite: false })
    }
    const mkdocs = read("mkdocs.yml")
    expect(mkdocs).toContain("repo_name: colab-plugin\n")
    expect(mkdocs).toContain("strict: true\n")
    // The pages the standard lives on are docs/reference/.
    for (const file of ["AGENTS.md", "CONTRIBUTING.md"]) {
      expect({ file, dead: read(file).includes("plugin-contract/blob/master/docs/plugin-standard.md") }).toEqual({
        file,
        dead: false,
      })
    }
  })
})
