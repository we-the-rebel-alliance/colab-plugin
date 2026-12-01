// The lockfile resolves no copy of cross-spawn below 7.1.0: GHSA-ghv9-86vm-4v8m (CVE-2026-137199) covers
// 7.0.0 to 7.0.6. @opencode/util pins 7.0.6 exactly, so package.json overrides every copy to 7.1.2.
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, test } from "vitest"

const ROOT = fileURLToPath(new URL("../../", import.meta.url))
const FLOOR = [7, 1, 0] as const

interface Lockfile {
  packages?: Record<string, { version?: string }>
}

function below(version: string, floor: readonly number[]): boolean {
  const parts = version.split(".").map(Number)
  for (let at = 0; at < floor.length; at += 1) {
    const part = parts[at] ?? 0
    if (part !== floor[at]) return part < (floor[at] ?? 0)
  }
  return false
}

describe("the lockfile", () => {
  test("resolves every cross-spawn at 7.1.0 or later, past GHSA-ghv9-86vm-4v8m", () => {
    const lock = JSON.parse(readFileSync(join(ROOT, "package-lock.json"), "utf8")) as Lockfile
    const copies = Object.entries(lock.packages ?? {}).filter(([path]) => path.endsWith("node_modules/cross-spawn"))
    expect(copies.length).toBeGreaterThan(0)
    const vulnerable = copies.filter(([, pkg]) => pkg.version === undefined || below(pkg.version, FLOOR))
    expect(vulnerable.map(([path, pkg]) => `${path}: ${pkg.version ?? "no version"}`)).toEqual([])
  })
})
