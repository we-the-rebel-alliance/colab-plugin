// The repository reads to the repository style: the README's sections, an MkDocs site and the docs job the required
// `ci` check needs. The rules live in principles/how-we-work/repository-style.md.
import { describe, expect, test } from "vitest"
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import { join, relative } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = fileURLToPath(new URL("../..", import.meta.url))
const read = (file: string) => readFileSync(join(ROOT, file), "utf8")

const SECTIONS = ["What it does", "Highlights", "30-second start", "Documentation", "Development", "Release", "Licence"]

function prose(text: string): string {
  return text
    .replace(/(```|~~~).*?\1/gs, "")
    .replace(/<!--.*?-->/gs, "")
    .replace(/`[^`\n]*`/g, "")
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

  test("the ci job needs a docs job that builds the site on boxd-public", () => {
    const ci = read(".github/workflows/ci.yml")
    expect(ci).toMatch(/docs:\s*\n(?:.*\n)*?\s*runs-on:\s*boxd-public/)
    expect(ci).toContain("mkdocs build --strict")
    expect(ci).toMatch(/needs:\s*\[docs\]/)
  })
})
