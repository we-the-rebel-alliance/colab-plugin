import "./isolate.js"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { OpenCode } from "@opencode/sdk"
import { expect, it } from "vitest"

/**
 * `events_list` over OpenCode 2.6.7's real RPC door, from the built bundle, with a signed-in account and a populated
 * page.
 *
 * The page schema carries a `pattern` keyword on `source`, and the host refuses to encode an RPC answer against a
 * schema it does not trust. `plugin-contract` v0.4.1 attaches the Standard Schema validator to every RPC output
 * schema, so the page crosses the door; before it, the same call fails with `rpc.invalid_output`.
 */
const root = fileURLToPath(new URL("../../", import.meta.url))

interface ListedServer {
  readonly name: string
  readonly integrationID?: string
  readonly status: { readonly status: string }
}

interface IntegrationMethod {
  readonly type: string
  readonly id: string
}

async function isolatedHost() {
  const home = await mkdtemp(join(tmpdir(), "colab-rpc-"))
  process.env["HOME"] = home
  for (const key of ["XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME"]) process.env[key] = join(home, key.toLowerCase())
  const project = join(home, "project")
  const config = join(home, "config")
  await mkdir(project)
  await mkdir(config)
  const host = await OpenCode.create({
    config: { content: JSON.stringify({ plugins: [{ package: root, options: {} }] }), directory: config, project: false },
    app: { name: "opencode", version: "2.6.7" },
    models: { fetch: false },
    fs: { filewatcher: false },
    log: { level: "error", emit: () => undefined },
  })
  return {
    host,
    project,
    async close() {
      await host.close()
      await rm(home, { recursive: true, force: true })
    },
  }
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Activate the plugin, wait for its one MCP server, and sign its Google integration in. */
async function signedIn(host: Awaited<ReturnType<typeof isolatedHost>>["host"], project: string): Promise<string> {
  const session = await host.sessions.create({ location: { directory: project }, agent: "build" })
  await host.sessions.prompt({ sessionID: session.id, text: "activate the colab plugin", delivery: "queue" }).catch(() => undefined)
  let server: ListedServer | undefined
  const deadline = Date.now() + 30_000
  for (;;) {
    const servers = (await host.mcp.list({ location: { directory: project } })).data as readonly ListedServer[]
    server = servers.find((entry) => entry.name === "colab" && entry.integrationID !== undefined)
    if (server !== undefined) break
    if (Date.now() > deadline) throw new Error(`the host registered no signed-in colab MCP server; it listed ${servers.map((entry) => entry.name).join(", ") || "nothing"}`)
    await wait(100)
  }
  expect(server.status.status).not.toBe("disabled")
  // The attach is retried until the host has created the integration; poll for the Google method, then sign in.
  const until = Date.now() + 15_000
  let last = ""
  for (;;) {
    try {
      const { data } = await host.integration.get({ integrationID: server.integrationID! })
      const methods = (data.methods as readonly IntegrationMethod[]).map((method) => `${method.type}:${method.id}`)
      if (methods.includes("oauth:google")) break
      last = methods.join(", ") || "no method"
    } catch (error) {
      last = error instanceof Error ? error.message : String(error)
    }
    if (Date.now() > until) throw new Error(`the integration ${server.integrationID} carries ${last}`)
    await wait(200)
  }
  await host.credential.create({
    integrationID: server.integrationID!,
    value: {
      type: "oauth",
      methodID: "google",
      refresh: "",
      access: "host-test-access",
      expires: 0,
      metadata: {
        clientId: "test-client.apps.googleusercontent.com",
        clientSecret: ["not", "a", "real", "value"].join("-"),
        clientSource: "plugin",
        access: "read",
        requestedScopes: ["openid", "https://www.googleapis.com/auth/userinfo.email", "https://www.googleapis.com/auth/colaboratory"],
        grantedScopes: ["openid", "https://www.googleapis.com/auth/userinfo.email", "https://www.googleapis.com/auth/colaboratory"],
        identity: { email: "alice@example.test", verified: true },
      },
    },
    activate: true,
  })
  return session.id
}

/** One finished run in the plugin's own ledger, so the page carries an event. */
async function seedRun(): Promise<void> {
  const state = process.env["XDG_STATE_HOME"]
  if (state === undefined) throw new Error("the host has no XDG_STATE_HOME")
  const folder = join(state, "colab", "ledger", "runs")
  await mkdir(folder, { recursive: true })
  const ended = new Date()
  const started = new Date(ended.getTime() - 1_000)
  await writeFile(
    join(folder, "run-rpc.json"),
    JSON.stringify({
      runId: "run-rpc",
      account: "default",
      backend: "colab",
      cellIds: ["c1"],
      spec: "CPU",
      startedAt: started.toISOString(),
      endedAt: ended.toISOString(),
      state: "ok",
      outputPaths: [],
      summary: "Running code on CPU",
    }),
  )
}

it("answers a signed-in events_list page over the real 2.6.7 RPC door", async () => {
  const world = await isolatedHost()
  try {
    const sessionID = await signedIn(world.host, world.project)
    await seedRun()
    const statusAnswer = await world.host.rpc.call({
      rpcID: "colab",
      method: "status",
      input: { sessionID, input: {} },
      location: { directory: world.project },
    })
    const statusAccounts = (statusAnswer.output as { accounts: readonly { alias: string; owner?: { id: string; label: string } }[] }).accounts
    const runsProbeAnswer = await world.host.rpc.call({
      rpcID: "colab",
      method: "probe",
      input: { sessionID, input: { source: "runs" } },
      location: { directory: world.project },
    })
    const runtimesProbeAnswer = await world.host.rpc.call({
      rpcID: "colab",
      method: "probe",
      input: { sessionID, input: { source: "runtimes" } },
      location: { directory: world.project },
    })
    const answer = await world.host.rpc.call({
      rpcID: "colab",
      method: "events_list",
      input: { sessionID, input: { source: "runs", limit: 10 } },
      location: { directory: world.project },
    })
    const page = answer.output as { source: string; account: string; owner: { id: string; label: string }; events: readonly unknown[]; trust: string }
    const runsProbe = runsProbeAnswer.output as { owner: { id: string; label: string } }
    const runtimesProbe = runtimesProbeAnswer.output as { owner: { id: string; label: string } }
    const statusOwner = statusAccounts.find((account) => account.alias === "default")?.owner
    expect(page.source).toBe("runs")
    expect(page.account).toBe("default")
    expect(page.owner.id).toBe("mailto:alice@example.test")
    expect(statusOwner).toEqual(page.owner)
    expect(runsProbe.owner).toEqual(page.owner)
    expect(runtimesProbe.owner).toEqual(page.owner)
    expect(page.trust).toBe("untrusted")
    expect(page.events.length).toBeGreaterThan(0)
  } finally {
    await world.close()
  }
}, 60_000)
