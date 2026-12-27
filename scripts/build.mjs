// Build dist/index.js: one self-contained ESM bundle. The host provides @opencode/plugin and its subpaths; everything
// else (zod, the contract's runtime modules) is inlined, so an in-place update never mixes entries.
import { readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { build, stop } from "esbuild"

const root = fileURLToPath(new URL("../", import.meta.url))
const external = ["@opencode/plugin", "@opencode/plugin/*", "@opencode/sdk", "@opencode/client", "@opencode/client/*"]

/** Stops esbuild's long-lived service child and waits until Node has reaped it, so no helper outlives the build. */
async function stopEsbuild() {
  await stop()
  if (process.platform === "linux") {
    const children = `/proc/${process.pid}/task/${process.pid}/children`
    const deadline = Date.now() + 5_000
    for (;;) {
      let live
      try {
        live = readFileSync(children, "utf8").trim()
      } catch {
        return
      }
      if (!live) return
      if (Date.now() >= deadline) throw new Error(`build: esbuild service child process(es) ${live} were not reaped`)
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
  }
  // On other platforms Node reaps the killed child on a later turn of the event loop.
  for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setTimeout(resolve, 10))
}

try {
  rmSync(join(root, "dist"), { recursive: true, force: true })
  await build({
    absWorkingDir: root,
    entryPoints: [join(root, "src/index.ts")],
    outfile: join(root, "dist/index.js"),
    bundle: true,
    splitting: false,
    minify: true,
    format: "esm",
    platform: "node",
    target: "es2022",
    external,
    legalComments: "inline",
    logLevel: "warning",
    // The YAML parser is CommonJS and reads `process` with require(); the bundle is ESM, so give it a real require.
    banner: { js: `import { createRequire } from "node:module";\nconst require = createRequire(import.meta.url);` },
  })
} finally {
  await stopEsbuild()
}
