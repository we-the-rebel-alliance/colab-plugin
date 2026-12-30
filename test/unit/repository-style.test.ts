// The repository reads to the repository style: the README's sections, an MkDocs site, and the org's reusable
// workflows behind the required `ci` check. The rules live in principles/how-we-work/repository-style.md.
import { describe, expect, test } from "vitest"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import { extname, join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { parse } from "yaml"

const ROOT = fileURLToPath(new URL("../..", import.meta.url))
const read = (file: string) => readFileSync(join(ROOT, file), "utf8")

const SECTIONS = ["What it does", "Contract", "Highlights", "30-second start", "Documentation", "Capabilities", "Errors", "Development", "Release", "Licence"]
const CONTRACT = ["For", "Not for", "Publishes", "Consumes", "Run by"]
const CONTRACT_PACKAGE = "@we-the-rebel-alliance/plugin-contract"
const CONTRACT_REPOSITORY = "https://github.com/we-the-rebel-alliance/plugin-contract.git"

interface ContractPin {
  readonly spec: string
  readonly tag: string
  readonly commit: string
}

/** The tag `package.json` names and the commit the lockfile resolved it at. */
function contractPin(): ContractPin {
  const manifest = JSON.parse(read("package.json")) as { devDependencies?: Record<string, string> }
  const spec = manifest.devDependencies?.[CONTRACT_PACKAGE] ?? ""
  expect(spec).toMatch(/^git\+https:\/\/github\.com\/we-the-rebel-alliance\/plugin-contract\.git#v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/)
  const lock = JSON.parse(read("package-lock.json")) as { packages?: Record<string, { resolved?: string } | undefined> }
  const resolved = lock.packages?.[`node_modules/${CONTRACT_PACKAGE}`]?.resolved ?? ""
  expect(resolved).toMatch(/^git\+https:\/\/github\.com\/we-the-rebel-alliance\/plugin-contract\.git#[0-9a-f]{40}$/)
  return { spec, tag: spec.split("#")[1]!, commit: resolved.split("#")[1]! }
}

/** The organisation's reusable workflows, each at the ref this repository runs it from. */
const reusable = (workflow: string) => `we-the-rebel-alliance/.github/.github/workflows/${workflow}@master`
/** The commit of we-the-rebel-alliance/.github that this repository pins the plugin CI to. */
const PLUGIN_CI_PIN = "b05dc2ef3d171ecce412b4bae157f82f879744ac"
/** The commit of we-the-rebel-alliance/.github that the org standard reviewed for the release workflow. */
const RELEASE_PIN = "676c58ee37ae4d3661ffca68150f37bfe84adabc"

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

/** Every TypeScript source under a directory, so a stale doc pointer in a comment is caught too. */
function sources(dir: string): string[] {
  return readdirSync(join(ROOT, dir)).flatMap((entry) => {
    const path = join(dir, entry)
    return statSync(join(ROOT, path)).isDirectory() ? sources(path) : path.endsWith(".ts") || path.endsWith(".mjs") ? [path] : []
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

  test("the README and the contract page name the tag and commit the pin records", () => {
    const { tag, commit } = contractPin()
    for (const page of ["README.md", "docs/reference/contract.md"]) {
      expect(read(page), page).toContain(`\`${tag}\``)
      expect(read(page), page).toContain(commit)
    }
  })

  test("the lockfile resolves the contract over git+https at the pinned tag", () => {
    const { spec, tag, commit } = contractPin()
    const lock = JSON.parse(read("package-lock.json")) as {
      packages?: Record<string, { version?: string; resolved?: string; devDependencies?: Record<string, string> } | undefined>
    }
    expect(lock.packages?.[""]?.devDependencies?.[CONTRACT_PACKAGE]).toBe(spec)
    expect(lock.packages?.[`node_modules/${CONTRACT_PACKAGE}`]?.version).toBe(tag.slice(1))
    expect(lock.packages?.[`node_modules/${CONTRACT_PACKAGE}`]?.resolved).toBe(`git+${CONTRACT_REPOSITORY}#${commit}`)
    expect(read("package-lock.json")).not.toContain("git+ssh://")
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

  test("no page or source file names a doc path that does not exist", () => {
    // A comment like this one names a doc path, and a reader may follow it; one deleted in an earlier rebuild is dead docs.
    const tracked = readdirSync(join(ROOT, "docs"), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
    const known = new Set(tracked.map((entry) => relative(join(ROOT, "docs"), join(entry.parentPath, entry.name))))
    const files = ["README.md", "AGENTS.md", "CONTRIBUTING.md", ...pages("docs"), ...sources("src"), ...sources("test")]
    const dangling: string[] = []
    for (const file of files) {
      const text = read(file)
      // A path inside a URL (`blob/master/docs/...`) is not a local doc, so it needs a word boundary before `docs`.
      for (const match of text.matchAll(/(?<![A-Za-z0-9._/-])docs\/([A-Za-z0-9._/-]+\.md)/g)) {
        if (!known.has(match[1]!)) dangling.push(`${file}: docs/${match[1]}`)
      }
    }
    expect(dangling).toEqual([])
  })

  test("the docs and README name the exact OpenCode release and advertise no reserved tag", () => {
    const manifest = JSON.parse(read("package.json")) as {
      version: string
      devDependencies: Record<string, string>
      capabilities: { version: number; plugin: { host: { opencode: string; tested: string[] } } }
    }
    expect(manifest.version).toBe("0.0.10")
    expect(manifest.capabilities.version).toBe(2)
    expect(manifest.capabilities.plugin.host).toEqual({ opencode: "2.6.7", tested: [] })
    for (const name of ["@opencode/client", "@opencode/plugin", "@opencode/sdk"]) expect(manifest.devDependencies[name], name).toBe("2.6.7")
    const host = manifest.capabilities.plugin.host.opencode
    // Every prose mention of an OpenCode release must name the one exact host the manifest supports.
    const releaseOf = (text: string): string[] => [...text.matchAll(/OpenCode[^\n]{0,60}?\b(\d+\.\d+\.\d+)\b/g)].map((match) => match[1]!)
    expect(releaseOf("OpenCode `2.6.7`, tested on `2.4.1`.")).toEqual(["2.6.7"])
    expect(/tested on `2\.\d+\.\d+`/.test("OpenCode `2.6.7`, tested on `2.4.1`.")).toBe(true)
    const files = ["README.md", "AGENTS.md", "CONTRIBUTING.md", ...pages("docs")]
    for (const file of files) {
      for (const release of releaseOf(read(file))) expect({ file, release, host }).toEqual({ file, release, host })
      expect({ file, staleTested: /tested on `2\.\d+\.\d+`/.test(read(file)) }).toEqual({ file, staleTested: false })
      expect({ file, reserved: /colab-plugin#beta-v/.test(read(file)) }).toEqual({ file, reserved: false })
      expect({ file, stale: [...read(file).matchAll(/colab-plugin#(v[0-9A-Za-z.-]+)/g)].map((m) => m[1]).filter((tag) => tag !== `v${manifest.version}`) }).toEqual({ file, stale: [] })
    }
  })

  test("every mcp: tool the docs name is a declared pass-through method", () => {
    const manifest = JSON.parse(read("package.json")) as { capabilities: { methods: Record<string, { class?: string }> } }
    const declared = new Set(Object.keys(manifest.capabilities.methods).filter((method) => method.startsWith("mcp:")))
    expect(declared.size).toBe(8)
    const named: string[] = []
    for (const file of ["README.md", "docs/accounts.md", "docs/guides/enterprise.md", "docs/capabilities.md"]) {
      for (const match of read(file).matchAll(/mcp:[a-z_]+/g)) named.push(`${file}: ${match[0]}`)
    }
    expect(named.length).toBeGreaterThan(0)
    for (const entry of named) expect({ entry, declared: declared.has(entry.split(": ")[1]!) }).toEqual({ entry, declared: true })
    // The two prose pages that list the tools must name each with its `mcp:` prefix: a bare name reads as a local tool.
    const bare: string[] = []
    for (const file of ["docs/accounts.md", "docs/guides/enterprise.md"]) {
      for (const match of read(file).matchAll(/`([a-z][a-z0-9_]+)`/g)) {
        const name = match[1]!
        if (declared.has(`mcp:${name}`)) bare.push(`${file}: ${name}`)
      }
    }
    expect(bare).toEqual([])
  })

  test("no comment names a src/ or scripts/ path that does not exist", () => {
    // A comment like `(src/provider/ports.ts)` is a pointer a reader follows; a module that moved is a dead pointer, so
    // the path must resolve from the repository root. A directory reference or glob (`src/provider/notebooks/*`) counts
    // too, so a moved folder cannot pass as a stale file path would, and a `scripts/` entry names a real script.
    const dangling: string[] = []
    for (const file of [...sources("src"), ...sources("test"), ...sources("scripts")]) {
      for (const match of read(file).matchAll(/(?<![A-Za-z0-9_/.-])((?:src|scripts)\/[A-Za-z0-9_/.*-]+)/g)) {
        // A trailing glob names the directory it belongs to; a bare `src/<segment>/` names that segment.
        const named = match[1]!.replace(/\/?\*+$/, "").replace(/\/$/, "")
        if (!existsSync(join(ROOT, named))) dangling.push(`${file}: ${match[1]}`)
      }
    }
    expect(dangling).toEqual([])
  })

  test("every plugin code in docs/reference/errors.md is a defined code", () => {
    // The page lists the plugin's own codes by hand; a code the table no longer defines is a dead row a reader chases.
    const defined = new Set<string>()
    for (const match of read("src/domain/errors.ts").matchAll(/^\s{2}([A-Z][A-Z0-9_]+):/gm)) defined.add(match[1]!)
    const rows = [...read("docs/reference/errors.md").matchAll(/^\| `([A-Z][A-Z0-9_]+)` \|/gm)].map((match) => match[1]!)
    expect(rows.length).toBeGreaterThan(0)
    // The contract's codes appear beside the plugin's, so only a code the table also defines has to be checked here.
    const contract = new Set(["NEEDS_SIGN_IN", "SCOPE_MISSING", "ACCOUNT_MISMATCH", "CURSOR_INVALID", "CURSOR_EXPIRED", "BUDGET_EXCEEDED", "SOURCE_DISABLED", "TOO_LARGE", "SOURCE_UNKNOWN", "SCHEMA_VIOLATION", "PLAN_INVALID", "PLAN_USED", "GRANT_INVALID"])
    expect(rows.filter((code) => defined.has(code)).length).toBeGreaterThan(50)
    expect(rows.filter((code) => !defined.has(code) && !contract.has(code))).toEqual([])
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
    expect({ uses: plugin?.uses }).toEqual({
      uses: `we-the-rebel-alliance/.github/.github/workflows/reusable-plugin-ci.yml@${PLUGIN_CI_PIN}`,
    })
    expect(plugin?.with).toEqual({ runner: "boxd-public", install: true, "opencode-version": "2.6.7" })
    // A called workflow's checks report as `plugin / check`, never as `ci`, so `ci` is a top-level job here.
    const repoCheck = workflow.jobs["repo-check"]
    expect({ uses: repoCheck?.uses }).toEqual({ uses: reusable("reusable-repository-check.yml") })
    expect(repoCheck?.with).toEqual({ kind: "plugin", runner: "boxd-public" })
    const ci = workflow.jobs.ci
    expect({ uses: ci?.uses, runsOn: ci?.["runs-on"] }).toEqual({ uses: undefined, runsOn: "boxd-public" })
    expect(ci?.needs).toEqual(expect.arrayContaining(["plugin", "pack", "brand", "docs", "repo-check"]))
    const brand = workflow.jobs.brand
    expect(brand?.["runs-on"]).toBe("boxd-public")
    expect(brand?.steps?.some((step) => step.run === "node scripts/check-brand.mjs --self-test")).toBe(true)
    expect(brand?.steps?.some((step) => step.run === "node scripts/check-brand.mjs")).toBe(true)
    // The docs job builds the site here, because the reusable's own job does not prove the built site's faces.
    const docs = workflow.jobs.docs
    expect(docs?.["runs-on"]).toBe("boxd-public")
    expect(docs?.steps?.some((step) => step.run === "mkdocs build --strict")).toBe(true)
    expect(docs?.steps?.some((step) => step.run?.includes("site/fonts/openmono/"))).toBe(true)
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

  test("the Pages site builds here, proves its faces, and deploys only from master", () => {
    const workflow = parse(read(".github/workflows/docs.yml")) as { jobs: Record<string, Job> }
    const build = workflow.jobs.build
    expect(build?.["runs-on"]).toBe("boxd-public")
    expect(build?.steps?.some((step) => step.run === "mkdocs build --strict")).toBe(true)
    expect(build?.steps?.some((step) => step.run?.includes("site/fonts/openmono/"))).toBe(true)
    // Every action is pinned to a full commit, and the Pages steps are the build's own.
    for (const step of build?.steps ?? []) {
      if (step.uses !== undefined) expect({ uses: step.uses, pinned: /@[0-9a-f]{40}(?: #|$)/.test(step.uses) }).toEqual({ uses: step.uses, pinned: true })
    }
    expect(build?.steps?.some((step) => step.uses?.startsWith("actions/configure-pages@"))).toBe(true)
    expect(build?.steps?.some((step) => step.uses?.startsWith("actions/upload-pages-artifact@"))).toBe(true)
    // The deploy job needs the build, carries the guard, and runs on the org's runner.
    const deploy = workflow.jobs.deploy
    expect(deploy?.needs).toBe("build")
    expect(deploy?.if).toBe("github.event_name == 'push' && github.ref == 'refs/heads/master'")
    expect(deploy?.["runs-on"]).toBe("boxd-public")
    expect(deploy?.permissions).toEqual({ pages: "write", "id-token": "write" })
    const deployStep = deploy?.steps?.find((step) => step.uses?.startsWith("actions/deploy-pages@"))
    expect({ pinned: /@[0-9a-f]{40}(?: #|$)/.test(deployStep?.uses ?? "") }).toEqual({ pinned: true })
  })

  test("the Release is made by the org's reusable plugin release workflow, whose sums are bare", () => {
    const workflow = parse(read(".github/workflows/release.yml")) as { jobs: Record<string, Job> }
    const release = workflow.jobs.release
    expect({ uses: release?.uses }).toEqual({ uses: `we-the-rebel-alliance/.github/.github/workflows/reusable-plugin-release.yml@${RELEASE_PIN}` })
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

  test("the package is private, on version 0.0.10, and publishes nothing to npm", () => {
    const manifest = JSON.parse(read("package.json")) as {
      version: string
      private?: boolean
      publishConfig?: unknown
      scripts?: Record<string, string>
    }
    expect(manifest.version).toBe("0.0.10")
    expect(manifest.private).toBe(true)
    expect(manifest.publishConfig).toBeUndefined()
    expect(Object.values(manifest.scripts ?? {}).some((script) => script.includes("npm publish"))).toBe(false)
    expect(read("package-lock.json")).not.toContain("NPM_TOKEN")
    expect(read(".github/workflows/release.yml")).not.toContain("npm publish")
  })

  test("the site carries OpenMono and Inter from docs/fonts, pinned by SHA-256, and asks no font host", () => {
    const faces: Record<string, readonly string[]> = {
      openmono: ["OpenMono-Regular.woff2", "OpenMono-Italic.woff2", "OpenMono-SemiBold.woff2", "OpenMono-Bold.woff2"],
      inter: ["InterVariable.woff2", "InterVariable-Italic.woff2"],
    }
    for (const [directory, expected] of Object.entries(faces)) {
      const attribution = read(`docs/fonts/${directory}/ATTRIBUTION.md`)
      const pins = new Map(
        [...attribution.matchAll(/^\|\s*`([^`]+\.woff2)`\s*\|\s*([^|]+?)\s*\|\s*([^|]+?)\s*\|\s*`([0-9a-f]{64})`\s*\|/gm)].map(
          (match) => [match[1]!, match[4]!],
        ),
      )
      for (const face of expected) {
        const file = `docs/fonts/${directory}/${face}`
        expect({ file, pinned: pins.has(face) }).toEqual({ file, pinned: true })
        const digest = createHash("sha256").update(readFileSync(join(ROOT, file))).digest("hex")
        expect({ file, digest }).toEqual({ file, digest: pins.get(face) })
      }
      expect({ directory, licence: existsSync(join(ROOT, "docs/fonts", directory, "OFL.txt")) }).toEqual({
        directory,
        licence: true,
      })
    }
    expect(read("mkdocs.yml")).toContain("  font: false\n")
    const stylesheet = read("docs/stylesheets/extra.css")
    for (const face of faces.openmono ?? []) expect(stylesheet).toContain(`url("../fonts/openmono/${face}")`)
    expect(stylesheet).toContain('--md-code-font: "OpenMono"')
    expect(stylesheet).toContain('--md-text-font: "Inter"')
    for (const file of ["mkdocs.yml", "docs/stylesheets/extra.css", "README.md", "docs/index.md"]) {
      expect({ file, host: /fonts\.googleapis\.com|fonts\.gstatic\.com|use\.typekit\.net/.test(read(file)) }).toEqual({
        file,
        host: false,
      })
    }
  })

  test("the tree names no product of ours, and the forbidden allowlist holds no exception", () => {
    expect(existsSync(join(ROOT, ".plugin-kit/forbidden-allow"))).toBe(false)
    const names = [["jel", "ly"].join(""), ["to", "qan"].join("")]
    const compact = ["ru", "ne"].join("")
    // The product names, in any case and at any position; only the compact name keeps a word edge before it.
    const patterns = [
      new RegExp(`(?:${names.join("|")})[-_A-Za-z0-9.+]*`, "gi"),
      new RegExp(`(?<![A-Za-z0-9])${compact}[-_a-z0-9.+]*`, "g"),
    ]
    const listed = spawnSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8" })
    expect(listed.status).toBe(0)
    const findings: string[] = []
    for (const path of listed.stdout.split("\0").filter((item) => item !== "")) {
      if (!existsSync(join(ROOT, path))) continue
      if (path.startsWith("dist/") || path === "package-lock.json") continue
      if ([".woff2", ".png", ".jpg", ".gif", ".ico"].includes(extname(path).toLowerCase())) continue
      for (const pattern of patterns) {
        for (const match of path.matchAll(pattern)) findings.push(`${path}: path: ${match[0]}`)
      }
      const text = read(path)
      for (const [index, line] of text.split(/\r?\n/).entries()) {
        for (const pattern of patterns) {
          for (const match of line.matchAll(pattern)) findings.push(`${path}:${index + 1}: ${match[0]}`)
        }
      }
    }
    expect(findings).toEqual([])
  })
})
