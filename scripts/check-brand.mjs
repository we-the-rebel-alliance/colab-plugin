#!/usr/bin/env node
/**
 * The repository's brand guard: no tracked text file names a product of ours.
 *
 * The checked names are assembled from fragments, so this file carries none of them and needs no exception. A name
 * needs a word edge before it, where an edge is the start of a line or a byte that is not a letter or a digit, so an
 * ordinary English word such as `prune` passes while a name and its hyphenated or underscored spellings fail. The
 * compact client's four-letter name is checked in lower case only, so a type such as `RunEvent` keeps its capital.
 * Built output, dependencies and font binaries are not read: the contract's own sign-in page in `dist/` names its
 * default brand, and that leaves only when the contract stops exporting it.
 *
 *   node scripts/check-brand.mjs              check every tracked file
 *   node scripts/check-brand.mjs --self-test  prove a planted name fails and an ordinary word passes
 */
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { extname, join } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = fileURLToPath(new URL("..", import.meta.url))
const PRODUCTS = [["jel", "ly"].join(""), ["to", "qan"].join("")]
const COMPACT = ["ru", "ne"].join("")
const PATTERNS = [
  new RegExp(`(?<![A-Za-z0-9])(?:${PRODUCTS.join("|")})[-_A-Za-z0-9.+]*`, "g"),
  new RegExp(`(?<![A-Za-z0-9])${COMPACT}[-_a-z0-9.+]*`, "g"),
]
const SKIP_DIRECTORIES = ["dist/", "node_modules/", ".git/", "site/", "coverage/"]
const SKIP_FILES = ["package-lock.json"]
const SKIP_EXTENSIONS = new Set([".woff2", ".png", ".jpg", ".jpeg", ".gif", ".ico", ".zip", ".tgz", ".pdf"])

/** Every occurrence in a text, as the token itself. */
function occurrences(text) {
  return PATTERNS.flatMap((pattern) => [...text.matchAll(pattern)].map((match) => match[0]))
}

/** Every tracked and unignored file, as paths relative to the repository root. */
function trackedFiles() {
  return execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    cwd: ROOT,
    encoding: "utf8",
  })
    .split("\0")
    .filter((path) => path !== "")
}

/** Why a path is not read, or undefined when it is. */
function skipped(path) {
  if (SKIP_DIRECTORIES.some((prefix) => path.startsWith(prefix))) return "built output or dependency"
  if (SKIP_FILES.includes(path)) return "history"
  if (SKIP_EXTENSIONS.has(extname(path).toLowerCase())) return "binary"
  return undefined
}

/** Every finding in the tree, as `path:line: token`. */
function findings() {
  const found = []
  for (const path of trackedFiles()) {
    if (skipped(path) !== undefined || !existsSync(join(ROOT, path))) continue
    const text = readFileSync(join(ROOT, path), "utf8")
    if (text.includes("\0")) continue
    for (const [index, line] of text.split(/\r?\n/).entries()) {
      for (const token of occurrences(line)) found.push(`${path}:${index + 1}: ${token}`)
    }
  }
  return found
}

if (process.argv.includes("--self-test")) {
  const planted = ["a ", PRODUCTS[0], " host"].join("")
  const compact = ["the ", COMPACT, " client"].join("")
  const ordinary = ["prune", "the", "run", "events"].join(" ")
  if (occurrences(planted).length !== 1) {
    console.error("brand self-test: a planted product name was not found")
    process.exit(1)
  }
  if (occurrences(compact).length !== 1) {
    console.error("brand self-test: a planted compact name was not found")
    process.exit(1)
  }
  if (occurrences(ordinary).length !== 0) {
    console.error("brand self-test: an ordinary word was read as a name")
    process.exit(1)
  }
  console.log("brand self-test: ok")
  process.exit(0)
}

const found = findings()
if (found.length > 0) {
  for (const finding of found) console.error(finding)
  console.error(`brand: ${found.length} finding(s)`)
  process.exit(1)
}
console.log("brand: ok")
