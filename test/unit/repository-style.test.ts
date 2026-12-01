// The repository reads to the repository style: the README's sections, an MkDocs site and the docs job the required
// `ci` check needs. The rules live in principles/how-we-work/repository-style.md.
import { describe, expect, test } from "vitest"
import { execFileSync } from "node:child_process"
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { parse } from "yaml"

const ROOT = fileURLToPath(new URL("../..", import.meta.url))
const read = (file: string) => readFileSync(join(ROOT, file), "utf8")

const SECTIONS = ["What it does", "Contract", "Highlights", "30-second start", "Documentation", "Development", "Release", "Licence"]
const CONTRACT = ["For", "Not for", "Publishes", "Consumes", "Run by"]

type Step = { readonly if?: string; readonly run?: string; readonly uses?: string }
type Job = { readonly "runs-on"?: string; readonly needs?: readonly string[]; readonly if?: string; readonly steps?: readonly Step[] }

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

/** The `run` scripts of a workflow's steps, in order across its jobs. */
function stepScripts(file: string): string[] {
  const workflow = parse(read(file)) as { jobs?: Record<string, Job> }
  return Object.values(workflow.jobs ?? {}).flatMap((job) => (job.steps ?? []).map((step) => step.run ?? ""))
}

/** The first step script and trimmed line that match the pattern, with the script's place in the workflow. */
function findLine(file: string, pattern: RegExp): { readonly at: number; readonly line: string } | undefined {
  const scripts = stepScripts(file)
  for (const [at, script] of scripts.entries()) {
    for (const line of script.split("\n")) {
      if (pattern.test(line.trim())) return { at, line: line.trim() }
    }
  }
  return undefined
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

  test("the ci job needs a docs job that builds the site, and fails closed when it does not", () => {
    const workflow = parse(read(".github/workflows/ci.yml")) as { jobs: Record<string, Job> }
    const docs = workflow.jobs.docs
    const ci = workflow.jobs.ci
    expect(docs?.["runs-on"]).toBe("boxd-public")
    expect(docs?.steps?.some((step) => step.run === ".venv/bin/mkdocs build --strict")).toBe(true)
    expect(ci?.needs).toContain("docs")
    // GitHub counts a skipped required check as passed, so the gate runs even when docs fails and fails itself.
    expect(ci?.if).toBe("always()")
    const guard = ci?.steps?.find((step) => step.if?.includes("needs.docs.result"))
    expect({ guard: guard !== undefined, fails: guard?.run?.includes("exit 1") }).toEqual({ guard: true, fails: true })
  })

  test("the Pages deploy runs only on a push to master, and the build runs on every trigger", () => {
    const workflow = parse(read(".github/workflows/docs.yml")) as { jobs: Record<string, Job> }
    const deploying = Object.entries(workflow.jobs).filter(([, job]) =>
      job.steps?.some((step) => step.uses?.startsWith("actions/deploy-pages@")),
    )
    expect(deploying.map(([name]) => name)).toEqual(["deploy"])
    // The guard is the deploying job's own `if:`: a condition on another job or on a step does not count.
    expect(deploying[0]?.[1].if).toBe("github.event_name == 'push' && github.ref == 'refs/heads/master'")
    expect(deploying[0]?.[1]["runs-on"]).toBe("boxd-public")
    // The build still runs on every trigger, so a manual run from another branch builds and stops.
    expect(workflow.jobs.build?.if).toBeUndefined()
  })

  test("the Release's SHA256SUMS names bare files, so sha256sum -c passes on a download", () => {
    const write = findLine(".github/workflows/release.yml", /sha256sum\b.*> .*SHA256SUMS\)?$/)
    expect({ write: write !== undefined }).toEqual({ write: true })
    expect({ line: write?.line }).toEqual({
      line: "(cd release && sha256sum ./*.tgz ./conformance.json > SHA256SUMS)",
    })
    const check = findLine(".github/workflows/release.yml", /sha256sum -c SHA256SUMS\)?$/)
    expect({ check: check !== undefined }).toEqual({ check: true })
    expect({ line: check?.line }).toEqual({ line: "(cd release && sha256sum -c SHA256SUMS)" })
    expect({ after: check !== undefined && write !== undefined && check.at > write.at }).toEqual({ after: true })

    const directory = mkdtempSync(join(tmpdir(), "release-sums-"))
    const download = mkdtempSync(join(tmpdir(), "release-download-"))
    try {
      mkdirSync(join(directory, "release"))
      writeFileSync(join(directory, "release", "we-the-rebel-alliance-colab-plugin-0.0.1.tgz"), "the tarball")
      writeFileSync(join(directory, "release", "conformance.json"), "{}\n")
      execFileSync("bash", ["-c", `set -euo pipefail\n${write?.line}\n${check?.line}`], { cwd: directory, stdio: "pipe" })
      const sums = readFileSync(join(directory, "release", "SHA256SUMS"), "utf8").trim().split("\n")
      expect({ lines: sums.length }).toEqual({ lines: 2 })
      for (const line of sums) {
        const name = line.split(/\s+/).slice(1).join(" ")
        expect({ name, bare: /^\.\/[^/]+$/.test(name) }).toEqual({ name, bare: true })
      }
      for (const file of ["we-the-rebel-alliance-colab-plugin-0.0.1.tgz", "conformance.json", "SHA256SUMS"]) {
        copyFileSync(join(directory, "release", file), join(download, file))
      }
      execFileSync("sha256sum", ["-c", "SHA256SUMS"], { cwd: download, stdio: "pipe" })
    } finally {
      rmSync(directory, { recursive: true, force: true })
      rmSync(download, { recursive: true, force: true })
    }
  })
})
