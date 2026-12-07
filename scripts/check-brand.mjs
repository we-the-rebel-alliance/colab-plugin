#!/usr/bin/env node
/**
 * The repository's brand guard: no tracked path or text file names a product of ours.
 *
 * The checked names are assembled from fragments, so this file carries none of them and needs no exception. The
 * product names are checked in any case and at any position, so a compound identifier the fragments below call
 * `hey` plus the first name fails as plainly as a bare name does. The compact client's four-letter name keeps a word
 * edge before it and is checked in lower case only, so an ordinary English word such as `prune` and a type such as
 * `RunEvent` pass. Paths are read as well as contents.
 * Built output, dependencies and font binaries are not read: the contract's own sign-in page in `dist/` names its
 * default brand, and that leaves only when the contract stops exporting it.
 *
 *   node scripts/check-brand.mjs              check every tracked file
 *   node scripts/check-brand.mjs --self-test  prove a planted name fails and an ordinary word passes
 */
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { extname, join } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = fileURLToPath(new URL("..", import.meta.url))
const PRODUCTS = [["jel", "ly"].join(""), ["to", "qan"].join("")]
const COMPACT = ["ru", "ne"].join("")
const PATTERNS = [
  // The product names, in any case and at any position, so a compound identifier cannot hide one.
  new RegExp(`(?:${PRODUCTS.join("|")})[-_A-Za-z0-9.+]*`, "gi"),
  // The compact name only at a word edge, so `prune` and `RunEvent` stay ordinary words.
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

/** Every finding under a root, as `path:line: token` or `path: path: token`. */
function findingsAt(root, paths) {
  const found = []
  for (const path of paths) {
    if (skipped(path) !== undefined || !existsSync(join(root, path))) continue
    for (const token of occurrences(path)) found.push(`${path}: path: ${token}`)
    const text = readFileSync(join(root, path), "utf8")
    for (const [index, line] of text.split(/\r?\n/).entries()) {
      for (const token of occurrences(line)) found.push(`${path}:${index + 1}: ${token}`)
    }
  }
  return found
}

/** Every finding in the tracked tree. */
function findings() {
  return findingsAt(ROOT, trackedFiles())
}

if (process.argv.includes("--self-test")) {
  const directory = mkdtempSync(join(tmpdir(), "colab-brand-"))
  const fail = (message) => {
    console.error(`brand self-test: ${message}`)
    process.exit(1)
  }
  try {
    const namedPath = [PRODUCTS[1].toUpperCase(), "-file.txt"].join("")
    // A compound identifier: a product name with no edge in front of it.
    const compound = ["hey", PRODUCTS[0], "Value", "\n"].join("")
    const compactFile = ["the ", COMPACT, " client\n"].join("")
    mkdirSync(join(directory, "nested"))
    writeFileSync(join(directory, "nested", "contents.txt"), ["the ", PRODUCTS[0].toUpperCase(), " product\n"].join(""))
    writeFileSync(join(directory, namedPath), "ordinary\n")
    writeFileSync(join(directory, "compound.txt"), compound)
    writeFileSync(join(directory, "compact.txt"), compactFile)
    writeFileSync(join(directory, "quiet.txt"), ["prune", "the", "run", "events", "RunEvent", "\n"].join(" "))
    const found = findingsAt(directory, ["nested/contents.txt", namedPath, "compound.txt", "compact.txt", "quiet.txt"])
    if (!found.some((entry) => entry.includes(PRODUCTS[0].toUpperCase()))) fail("an uppercase product name in a file was not found")
    if (!found.some((entry) => entry.includes(PRODUCTS[1].toUpperCase()) && entry.includes("path:"))) fail("a product name in a path was not found")
    if (!found.some((entry) => entry.startsWith("compound.txt"))) fail("a compound product name was not found")
    if (!found.some((entry) => entry.startsWith("compact.txt"))) fail("a compact name in a file was not found")
    if (found.some((entry) => entry.startsWith("quiet.txt"))) fail(`an ordinary word or type was read as a name: ${found.filter((entry) => entry.startsWith("quiet.txt")).join(", ")}`)
  } finally {
    rmSync(directory, { recursive: true, force: true })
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
