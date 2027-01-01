// Child process for the packed Colab fixture proof: isolated HOME/XDG come from the parent's environment, the host has
// no model or network, activation is queued with resume:false and every activation error propagates, and the packed
// entry answers one local plan/edit pair plus refusal controls through the real SDK RPC door.
import assert from "node:assert/strict"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const redact = (value) =>
  String(value)
    .replace(/(?:ya29\.|GOCSPX-|synthetic-|not-a-real-)[^\s"']+/gi, "[redacted]")
    .replace(/(?:refresh|access|client)[_-]?(?:token|secret)\s*[:=]\s*\S+/gi, "[redacted]")
const fail = (error) => {
  const text = error?.stack ?? error?.message ?? error
  process.stderr.write(`packed fixture host child failed: ${redact(text)}\n`)
  process.exit(1)
}
process.on("uncaughtException", fail)
process.on("unhandledRejection", fail)

const [candidateDir, work, expectedVersion] = process.argv.slice(2)
assert.equal(typeof candidateDir, "string", "candidate package directory is required")
assert.equal(typeof work, "string", "host work directory is required")
assert.equal(typeof expectedVersion, "string", "expected package version is required")
assert.equal(typeof process.env["HOME"], "string", "isolated HOME is required")

const fetchUrls = []
const offlineFetch = async (input) => {
  const url = String(input instanceof Request ? input.url : input)
  fetchUrls.push(url)
  throw new Error(`offline host fetch refused ${url}`)
}
const originalFetch = globalThis.fetch
globalThis.fetch = offlineFetch

const { OpenCode } = await import("@opencode/sdk")
const { load, resolve } = await import("@opencode/plugin/host")

const resolved = resolve({ directory: candidateDir })
assert.ok(resolved.server, "the packed candidate has no default server entry")
assert.equal(fileURLToPath(resolved.server), join(candidateDir, "dist", "index.js"))
const loaded = await load(resolved.server)
assert.equal(loaded.default?.id, "colab")

const project = join(work, "project")
const config = join(work, "config")
const options = { access: "all", accounts: { work: { access: "write" }, personal: { access: "write" } } }
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms))
let host
try {
  host = await OpenCode.create({
    config: { content: JSON.stringify({ plugins: [{ package: candidateDir, options }] }), directory: config, project: false },
    app: { name: "opencode", version: "2.6.7" },
    database: { path: join(work, "opencode.db") },
    pty: { root: join(work, "pty") },
    events: { persist: false },
    models: { fetch: false, snapshot: false },
    instructions: { claude: false },
    fs: { filewatcher: false, fff: false },
    fetch: offlineFetch,
    log: { level: "error", emit: () => undefined },
  })

  const session = await host.sessions.create({
    location: { directory: project },
    agent: "build",
    permissions: [{ action: "*", resource: "*", effect: "allow" }],
  })
  await host.sessions.prompt({ sessionID: session.id, text: "activate the packed colab fixture host", delivery: "queue", resume: false })
  const untilActive = Date.now() + 30_000
  for (;;) {
    const listed = await host.plugin.list({ location: { directory: project } })
    if (listed.data.some((entry) => entry.id === "colab")) break
    if (Date.now() > untilActive) throw new Error("the packed colab plugin did not activate")
    await sleep(50)
  }

  const call = async (method, input) => {
    try {
      const answer = await host.rpc.call({ rpcID: "colab", method, input: { sessionID: session.id, input }, location: { directory: project } })
      return { ok: true, output: answer?.output ?? answer }
    } catch (error) {
      const message = String(error?.data?.what ?? error?.data?.next ?? error?.message ?? error)
      const leading = /^(?:rpc\.)?([A-Za-z][A-Za-z0-9_.-]*):/.exec(message)?.[1]
      return {
        ok: false,
        code: error?.data?.code ?? error?.code ?? leading ?? "UNAVAILABLE",
        message,
      }
    }
  }

  const status = await call("status", {})
  assert.equal(status.ok, true)
  assert.equal(status.output.name, "colab")
  assert.equal(status.output.version, expectedVersion)
  assert.deepEqual(status.output.accounts.map((account) => account.alias), ["work", "personal"])

  const path = "packed-fixture.ipynb"
  const target = join(project, path)
  assert.equal(existsSync(target), false, "the fixture notebook must not exist before the preview")
  const preview = await call("plan_edit", { account: "work", path, ops: [{ op: "create", cells: [] }] })
  assert.equal(preview.ok, true, `plan_edit failed: ${preview.message}`)
  assert.equal(preview.output.method, "edit")
  assert.equal(typeof preview.output.planId, "string")
  assert.notEqual(preview.output.planId, "")
  assert.equal(existsSync(target), false, "the preview wrote the notebook")

  const invalid = await call("plan_edit", { account: "work", path, ops: [{ op: "create", cells: [] }], __extra: "sentinel" })
  assert.equal(invalid.ok, false, "an undeclared preview argument was accepted")
  assert.match(`${invalid.code} ${invalid.message}`, /INPUT_INVALID|rpc\.invalid_input|invalid|schema|unrecognized|unexpected|unknown/i)
  assert.equal(existsSync(target), false, "an invalid preview wrote the notebook")

  const planId = preview.output.planId
  const commit = await call("edit", { planId })
  assert.equal(commit.ok, true, `edit failed: ${commit.message}`)
  assert.equal(commit.output.state, "ok")
  assert.equal(existsSync(target), true, "the commit wrote no notebook")
  const bytes = readFileSync(target, "utf8")
  assert.deepEqual(JSON.parse(bytes), { cells: [], metadata: {}, nbformat: 4, nbformat_minor: 5 })

  const replay = await call("edit", { planId })
  assert.equal(replay.ok, true, `edit replay failed: ${replay.message}`)
  assert.deepEqual(replay.output, commit.output)
  assert.equal(readFileSync(target, "utf8"), bytes)
  const unknown = await call("edit", { planId: "plan_unknown_packed_fixture" })
  assert.equal(unknown.ok, false, "an unknown planId committed")
  assert.equal(readFileSync(target, "utf8"), bytes)

  // The queued activation prompt must not start a model turn. The host may probe loopback model discovery or try to
  // connect the plugin's registered remote MCP server, and the offline fetch refuses every one before any network.
  const allowed = fetchUrls.every(
    (url) => /^http:\/\/127\.0\.0\.1:(1234|11434|8000)\//.test(url) || url === "https://aiplatform.googleapis.com/mcp/notebook",
  )
  assert.equal(allowed, true, `unexpected host fetch: ${JSON.stringify(fetchUrls)}`)
  const inference = fetchUrls.filter((url) => /\/(?:chat\/completions|responses|generate|messages)$/i.test(url))
  assert.equal(inference.length, 0, `inference fetch attempted: ${JSON.stringify(inference)}`)
  assert.equal(typeof host.sessions.context, "function", "the host exposes no session context observer")
  const rawMessages = await host.sessions.context({ sessionID: session.id })
  assert.ok(Array.isArray(rawMessages) || Array.isArray(rawMessages?.data), "the session context observation returned no message list")
  const messages = Array.isArray(rawMessages) ? rawMessages : rawMessages.data
  const messageTypes = messages.map((message) => String(message?.type ?? "unknown")).sort()
  const assistantMessages = messageTypes.filter((type) => type === "assistant").length
  writeFileSync(join(work, "packed-fixture-notebook.ipynb"), bytes)
  process.stdout.write(
    `${JSON.stringify({
      ok: true,
      version: status.output.version,
      path,
      bytes: bytes.length,
      messageTypes,
      assistantMessages,
      inferenceFetches: inference.length,
      unexpectedFetches: 0,
    })}\n`,
  )
} finally {
  await host?.close().catch(() => undefined)
  globalThis.fetch = originalFetch
}
