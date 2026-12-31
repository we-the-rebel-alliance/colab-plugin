// Child process for the extracted candidate package proof: isolated HOME/XDG come from the parent's environment,
// the host has no model or network, and the plugin captures the synthetic token fetch before any RPC call.
import assert from "node:assert/strict"
import { writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const redact = (value) =>
  String(value)
    .replace(/(?:ya29\.|GOCSPX-|synthetic-|not-a-real-)[^\s"']+/gi, "[redacted]")
    .replace(/(?:refresh|access|client)[_-]?(?:token|secret)\s*[:=]\s*\S+/gi, "[redacted]")
const fail = (error) => {
  const text = error?.stack ?? error?.message ?? error
  process.stderr.write(`installed host child failed: ${redact(text)}\n`)
  process.exit(1)
}
process.on("uncaughtException", fail)
process.on("unhandledRejection", fail)

const [candidateDir, work] = process.argv.slice(2)
assert.equal(typeof candidateDir, "string", "candidate package directory is required")
assert.equal(typeof work, "string", "host work directory is required")
assert.equal(typeof process.env["HOME"], "string", "isolated HOME is required")

const tokenUrl = "https://oauth2.googleapis.com/token"
const openid = "openid"
const emailScope = "https://www.googleapis.com/auth/userinfo.email"
const colaboratory = "https://www.googleapis.com/auth/colaboratory"
const driveFile = "https://www.googleapis.com/auth/drive.file"
const requestedWrite = [openid, emailScope, colaboratory, driveFile]
const narrowed = [openid, emailScope]
const refreshKey = ["refresh", "token"].join("_")
const accessKey = ["access", "token"].join("_")
const expiresKey = ["expires", "in"].join("_")
const refreshWorkOld = ["synthetic", "refresh", "work", "old"].join("-")
const refreshWorkRotated = ["synthetic", "refresh", "work", "rotated"].join("-")
const refreshPersonalExpired = ["synthetic", "refresh", "personal", "expired"].join("-")
const refreshOther = ["synthetic", "refresh", "other"].join("-")
const accessWorkRotated = ["ya29", "synthetic", "work", "rotated"].join(".")
const accessOther = ["ya29", "synthetic", "other"].join(".")

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const jsonResponse = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

const tokenBody = (input) => {
  const body = {
    [accessKey]: input.access,
    [expiresKey]: input.expiresIn,
  }
  if (input.refresh !== undefined) body[refreshKey] = input.refresh
  if (input.scopes !== undefined) body["scope"] = input.scopes.join(" ")
  return body
}

const fetchCalls = []
const syntheticFetch = async (input, init) => {
  const request = new Request(input, init)
  const body = request.method === "POST" || request.method === "PUT" ? await request.text() : ""
  const refresh = body ? new URLSearchParams(body).get(refreshKey) : null
  const tag =
    refresh === refreshWorkOld
      ? "work-old"
      : refresh === refreshPersonalExpired
        ? "personal-expired"
        : refresh === refreshOther
          ? "other"
          : refresh !== null
            ? "unexpected"
            : "none"
  fetchCalls.push({ url: request.url, tag })
  if (request.url !== tokenUrl) throw new Error("unexpected synthetic provider request")
  if (refresh === refreshWorkOld) {
    return jsonResponse(
      200,
      tokenBody({ access: accessWorkRotated, refresh: refreshWorkRotated, expiresIn: 3600, scopes: narrowed }),
    )
  }
  if (refresh === refreshPersonalExpired) return jsonResponse(400, { error: "invalid_grant" })
  throw new Error("unexpected synthetic refresh request")
}
const offlineFetch = async () => {
  throw new Error("offline host fetch refused")
}

const credential = (email, granted, refresh, access, expires) => ({
  type: "oauth",
  methodID: "google",
  refresh,
  access,
  expires,
  metadata: {
    clientId: "123456789012-installed.apps.googleusercontent.com",
    clientSecret: ["not", "a", "real", "client", "secret"].join("-"),
    clientSource: "pasted",
    access: "write",
    requestedScopes: requestedWrite,
    grantedScopes: [...granted],
    identity: { email, verified: true },
  },
})

const { OpenCode } = await import("@opencode/sdk")
const { load, resolve } = await import("@opencode/plugin/host")

const resolved = resolve({ directory: candidateDir })
assert.ok(resolved.server, "the extracted candidate package has no default server entry")
assert.equal(fileURLToPath(resolved.server), join(candidateDir, "dist", "index.js"))
const loaded = await load(resolved.server)
assert.equal(loaded.default?.id, "colab")

const project = join(work, "project")
const config = join(work, "config")
const options = { access: "all", accounts: { work: { access: "write" }, personal: { access: "write" } } }
const originalFetch = globalThis.fetch
globalThis.fetch = syntheticFetch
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

  const session = await host.sessions.create({ location: { directory: project }, agent: "build", permissions: [] })
  await host.sessions.prompt({ sessionID: session.id, text: "activate the installed candidate", delivery: "queue", resume: false })
  const untilActive = Date.now() + 30_000
  for (;;) {
    const listed = await host.plugin.list({ location: { directory: project } })
    if (listed.data.some((entry) => entry.id === "colab")) break
    if (Date.now() > untilActive) throw new Error("the candidate plugin did not activate")
    await sleep(50)
  }

  const waitForServer = async (name) => {
    const deadline = Date.now() + 30_000
    for (;;) {
      const listed = await host.mcp.list({ location: { directory: project } })
      const found = listed.data.find((entry) => entry.name === name && entry.integrationID !== undefined)
      if (found !== undefined) return found
      if (Date.now() > deadline) throw new Error(`the host registered no ${name} MCP server`)
      await sleep(100)
    }
  }
  const waitForMethod = async (integrationID) => {
    const deadline = Date.now() + 15_000
    for (;;) {
      try {
        const { data } = await host.integration.get({ integrationID })
        if (data.methods.some((method) => method.type === "oauth" && method.id === "google")) return
      } catch {
        // the host creates the integration just after the MCP server appears
      }
      if (Date.now() > deadline) throw new Error(`the integration never attached the Google sign-in`)
      await sleep(100)
    }
  }
  const workServer = await waitForServer("colab-work")
  const personalServer = await waitForServer("colab-personal")
  await waitForMethod(workServer.integrationID)
  await waitForMethod(personalServer.integrationID)

  await host.credential.create({
    integrationID: workServer.integrationID,
    value: credential("work@example.test", requestedWrite, refreshWorkOld, ["ya29", "synthetic", "work", "old"].join("."), 0),
    activate: true,
  })
  await host.credential.create({
    integrationID: personalServer.integrationID,
    value: credential("personal@example.test", requestedWrite, refreshPersonalExpired, ["ya29", "synthetic", "personal", "old"].join("."), 0),
    activate: true,
  })

  const call = async (method, input) => {
    try {
      const answer = await host.rpc.call({ rpcID: "colab", method, input: { sessionID: session.id, input }, location: { directory: project } })
      return { ok: true, output: answer?.output ?? answer }
    } catch (error) {
      return { ok: false, code: error?.data?.code ?? error?.code ?? "UNAVAILABLE" }
    }
  }

  const before = await call("probe", { account: "work", source: "runtimes" })
  assert.equal(before.ok, true)
  assert.equal(before.output.owner.id, "mailto:work@example.test")
  assert.deepEqual(before.output.scopes, requestedWrite)
  assert.deepEqual(fetchCalls, [])

  const narrowedRefusal = await call("runtimes_read", { account: "work", source: "runtimes" })
  assert.equal(narrowedRefusal.ok, false)
  assert.equal(narrowedRefusal.code, "SCOPE_MISSING")
  assert.deepEqual(fetchCalls, [{ url: tokenUrl, tag: "work-old" }])
  const afterRefresh = await call("probe", { account: "work", source: "runtimes" })
  assert.equal(afterRefresh.ok, true)
  assert.equal(afterRefresh.output.owner.id, "mailto:work@example.test")
  assert.deepEqual(afterRefresh.output.scopes, narrowed)
  assert.equal(fetchCalls.length, 1)

  const secondRefusal = await call("runtimes_read", { account: "work", source: "runtimes" })
  assert.equal(secondRefusal.ok, false)
  assert.equal(secondRefusal.code, "SCOPE_MISSING")
  assert.equal(fetchCalls.length, 1)

  const personalRefusal = await call("runtimes_read", { account: "personal", source: "runtimes" })
  assert.equal(personalRefusal.ok, false)
  assert.equal(personalRefusal.code, "NEEDS_SIGN_IN")
  assert.deepEqual(fetchCalls, [
    { url: tokenUrl, tag: "work-old" },
    { url: tokenUrl, tag: "personal-expired" },
  ])
  const isolatedProbe = await call("probe", { account: "work", source: "runtimes" })
  assert.equal(isolatedProbe.ok, true)
  assert.deepEqual(isolatedProbe.output.scopes, narrowed)
  assert.equal(fetchCalls.length, 2)

  writeFileSync(join(project, "upload.txt"), "synthetic installed upload\n")
  const plannedUpload = await call("plan_upload", { account: "work", runtime: "oc-installed-runtime", path: "upload.txt" })
  assert.equal(plannedUpload.ok, true)
  assert.equal(typeof plannedUpload.output.planId, "string")

  const activeWork = (await host.credential.list()).find((entry) => entry.integrationID === workServer.integrationID && entry.active)
  assert.ok(activeWork, "work active credential not found")
  await host.credential.remove({ credentialID: activeWork.id })
  await host.credential.create({
    integrationID: workServer.integrationID,
    value: credential("other@example.test", requestedWrite, refreshOther, accessOther, Date.now() + 3_600_000),
    activate: true,
  })
  const swappedProbe = await call("probe", { account: "work", source: "runtimes" })
  assert.equal(swappedProbe.ok, true)
  assert.equal(swappedProbe.output.owner.id, "mailto:other@example.test")
  assert.deepEqual(swappedProbe.output.scopes, requestedWrite)
  const beforeCommit = fetchCalls.length
  const switchedCommit = await call("upload", { planId: plannedUpload.output.planId })
  assert.equal(switchedCommit.ok, false)
  assert.equal(switchedCommit.code, "ACCOUNT_MISMATCH")
  assert.equal(fetchCalls.length, beforeCommit)

  const otherWork = (await host.credential.list()).find((entry) => entry.integrationID === workServer.integrationID && entry.active)
  assert.ok(otherWork, "replacement active credential not found")
  await host.credential.remove({ credentialID: otherWork.id })
  const missingProbe = await call("probe", { account: "work", source: "runtimes" })
  assert.equal(missingProbe.ok, false)
  assert.equal(missingProbe.code, "NEEDS_SIGN_IN")
  assert.equal(fetchCalls.length, beforeCommit)
  assert.equal(fetchCalls.every((entry) => entry.url === tokenUrl), true)
  assert.deepEqual(fetchCalls.map((entry) => entry.tag), ["work-old", "personal-expired"])

  process.stdout.write(`${JSON.stringify({ ok: true, providerCalls: fetchCalls.length, refreshTags: fetchCalls.map((entry) => entry.tag) })}\n`)
} finally {
  await host?.close().catch(() => undefined)
  globalThis.fetch = originalFetch
}
