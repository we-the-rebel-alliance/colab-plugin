/**
 * Byte-checked packed entry proof for the programmatic Colab synthetic fixture tests.
 *
 * The package is packed with npm pack, extracted, and its packed `dist/index.js` is compared byte for byte with the
 * repository bundle before the extracted package is loaded on the real OpenCode 2.6.7 SDK host in an isolated child.
 * Activation is queued with resume:false, activation errors propagate, no model or network fetch is allowed, and one
 * real local plan_edit/edit callback pair plus refusal and replay controls run through the registered SDK RPC door.
 * The child tears the host down on every path. The generic plugin-contract v0.8.3 worker is not run here.
 */
import { execFileSync, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, test } from "vitest"

const ROOT = fileURLToPath(new URL("../../", import.meta.url))
const CHILD = fileURLToPath(new URL("../support/synthetic-fixture-host-child.mjs", import.meta.url))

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
  return { ...base, ...dirs, OPENCODE_DISABLE_MODELS_FETCH: "1", npm_config_offline: "true" }
}

describe("the packed Colab entry over the model-free SDK host", () => {
  test("byte-checks the packed dist, activates without a model turn, and answers plan_edit/edit, refusal and replay", () => {
    const work = mkdtempSync(join(tmpdir(), "colab-fixture-host-"))
    try {
      const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex")
      const distBefore = readFileSync(join(ROOT, "dist", "index.js"))
      const packed = JSON.parse(
        execFileSync("npm", ["pack", "--ignore-scripts", "--json", "--pack-destination", work], {
          cwd: ROOT,
          encoding: "utf8",
          env: { ...process.env, npm_config_offline: "true", npm_config_update_notifier: "false" },
        }),
      ) as [{ readonly filename: string }]
      const directory = join(work, "candidate")
      mkdirSync(directory, { recursive: true })
      execFileSync("tar", ["-xzf", join(work, packed[0].filename), "-C", directory, "--strip-components=1"])
      const pkg = JSON.parse(readFileSync(join(directory, "package.json"), "utf8")) as {
        readonly version: string
        readonly exports: Record<string, string>
      }
      expect(pkg.exports["./server"]).toBe("./dist/index.js")
      const packedEntry = join(directory, "dist", "index.js")
      expect(digest(readFileSync(packedEntry))).toBe(digest(distBefore))
      expect(Buffer.compare(readFileSync(packedEntry), distBefore)).toBe(0)
      mkdirSync(join(directory, "node_modules"), { recursive: true })
      symlinkSync(join(ROOT, "node_modules", "@opencode"), join(directory, "node_modules", "@opencode"), "dir")
      for (const folder of ["project", "config"]) mkdirSync(join(work, folder), { recursive: true })

      const child = spawnSync(process.execPath, [CHILD, directory, work, pkg.version], {
        cwd: work,
        env: isolatedEnv(work),
        encoding: "utf8",
        timeout: 120_000,
        stdio: ["ignore", "pipe", "pipe"],
      })
      if (child.status !== 0) {
        const detail = (child.stderr ?? "")
          .replace(/(?:ya29\.|GOCSPX-|synthetic-|not-a-real-)[^\s"']+/gi, "[redacted]")
          .trim()
          .slice(0, 4_000)
        throw new Error(detail === "" ? `packed fixture host child failed with status ${String(child.status)}` : detail)
      }
      const summary = JSON.parse(child.stdout.trim().split("\n").at(-1) ?? "") as {
        readonly ok?: unknown
        readonly version?: unknown
        readonly path?: unknown
        readonly messageTypes?: unknown
        readonly assistantMessages?: unknown
        readonly inferenceFetches?: unknown
        readonly unexpectedFetches?: unknown
      }
      expect(summary).toEqual({
        ok: true,
        version: pkg.version,
        path: "packed-fixture.ipynb",
        bytes: Buffer.byteLength('{\n "cells": [],\n "metadata": {},\n "nbformat": 4,\n "nbformat_minor": 5\n}\n'),
        messageTypes: [],
        assistantMessages: 0,
        inferenceFetches: 0,
        unexpectedFetches: 0,
      })
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  }, 180_000)
})
