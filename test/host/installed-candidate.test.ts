import { execFileSync, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { expect, test } from "vitest"

/**
 * Candidate package v0.0.10, extracted from `npm pack` and loaded through the package's default `./server` export on
 * the real OpenCode 2.6.7 host in an isolated child process. This is not the old v0.0.9 release runtime that #69
 * reported as unproven: the old runtime predates the refresh-binding and invalid-ID-token fixes proved here.
 *
 * The screen assertions stay in `scripts/check-presentation.mjs` and `test/unit/auth-grants-isolation.test.ts`; the
 * replay and restart evidence stays in `test/unit/stateful-synthetic-provider.test.ts` and `test/unit/grants.test.ts`.
 * The child gets only isolated HOME/XDG roots and synthetic credentials, with no model, user configuration or network;
 * it proves the narrowed rotated grant, expired alias and changed account prevent effects with no unintended provider
 * calls, and reports no credentials on failure.
 */
const ROOT = fileURLToPath(new URL("../../", import.meta.url))
const CHILD = fileURLToPath(new URL("../support/installed-host-child.mjs", import.meta.url))

function candidatePackage(work: string): { readonly directory: string; readonly entry: string; readonly version: string } {
  const packed = JSON.parse(
    execFileSync("npm", ["pack", "--ignore-scripts", "--json", "--pack-destination", work], { cwd: ROOT, encoding: "utf8" }),
  ) as [{ readonly filename: string }]
  const directory = join(work, "candidate")
  mkdirSync(directory, { recursive: true })
  execFileSync("tar", ["-xzf", join(work, packed[0].filename), "-C", directory, "--strip-components=1"])
  const pkg = JSON.parse(readFileSync(join(directory, "package.json"), "utf8")) as { readonly version: string; readonly exports: Record<string, string> }
  expect(pkg.version).toBe("0.0.10")
  expect(pkg.version).not.toBe("0.0.9")
  expect(pkg.exports["./server"]).toBe("./dist/index.js")
  // The tarball carries no node_modules; the host supplies its public @opencode runtime module.
  mkdirSync(join(directory, "node_modules"), { recursive: true })
  symlinkSync(join(ROOT, "node_modules", "@opencode"), join(directory, "node_modules", "@opencode"), "dir")
  const entry = join(directory, "dist", "index.js")
  const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex")
  expect(digest(readFileSync(entry))).toBe(digest(readFileSync(join(ROOT, "dist", "index.js"))))
  return { directory, entry, version: pkg.version }
}

function isolatedEnv(work: string): NodeJS.ProcessEnv {
  const keep = new Set(["PATH", "LANG", "TZ", "TERM", "SystemRoot", "ComSpec", "PATHEXT", "WINDIR"])
  const base = Object.fromEntries(Object.entries(process.env).filter(([key]) => keep.has(key)))
  const home = join(work, "home")
  const dirs = {
    HOME: home,
    XDG_CONFIG_HOME: join(work, "xdg-config"),
    XDG_DATA_HOME: join(work, "xdg-data"),
    XDG_CACHE_HOME: join(work, "xdg-cache"),
    XDG_STATE_HOME: join(work, "xdg-state"),
    TMPDIR: join(work, "tmp"),
  }
  for (const directory of Object.values(dirs)) mkdirSync(directory, { recursive: true })
  return { ...base, ...dirs }
}

test("the extracted candidate package default entry runs on OpenCode 2.6.7 with isolated synthetic grants and accounts", () => {
  const work = mkdtempSync(join(realpathSync("/tmp"), "colab-installed-candidate-"))
  try {
    const candidate = candidatePackage(work)
    expect(candidate.entry).toBe(join(candidate.directory, "dist", "index.js"))
    for (const directory of [join(work, "config"), join(work, "project"), join(work, "pty")]) mkdirSync(directory, { recursive: true })
    const child = spawnSync(process.execPath, [CHILD, candidate.directory, work], {
      cwd: work,
      env: isolatedEnv(work),
      encoding: "utf8",
      timeout: 120_000,
      stdio: ["ignore", "pipe", "pipe"],
    })
    if (child.status !== 0) {
      const detail = (child.stderr ?? "")
        .replace(/(?:ya29\.|GOCSPX-|synthetic-|not-a-real-)[^\s"']+/gi, "[redacted]")
        .replace(/(?:refresh|access|client)[_-]?(?:token|secret)\s*[:=]\s*\S+/gi, "[redacted]")
        .trim()
        .slice(0, 4_000)
      throw new Error(detail === "" ? `installed candidate host child failed with status ${String(child.status)}` : detail)
    }
    const summary = JSON.parse(child.stdout.trim().split("\n").at(-1) ?? "") as {
      readonly ok?: unknown
      readonly providerCalls?: unknown
      readonly refreshTags?: unknown
    }
    expect(summary).toEqual({ ok: true, providerCalls: 2, refreshTags: ["work-old", "personal-expired"] })
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}, 120_000)
