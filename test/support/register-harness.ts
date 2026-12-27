/**
 * A synthetic OpenCode 2.6.7 context for the register's grant tests: agents, tools, sessions and the one RPC
 * registration, with a fake RPC core that resolves a call to the handler the register installed.
 *
 * It follows the host where the contract depends on it: agent rules are the agent's own followed by the session's, and
 * an ask waits for an answer. It is not a second implementation of OpenCode; it is the smallest host whose behaviour
 * these tests assert, and it is deliberately small so a change to the real host shows up in `test/host` instead.
 */
import type { PermissionRule } from "@we-the-rebel-alliance/plugin-contract/access"
import type { RegisterContext } from "@we-the-rebel-alliance/plugin-contract/register"

/** A declared failure the register's RPC answers, as core raises it: the contract code and its next step. */
export class DeclaredFailure extends Error {
  readonly type = "failed"
  readonly data: { readonly code: string; readonly next: string }

  constructor(message: string, data: { readonly code: string; readonly next: string }) {
    super(message)
    this.name = "DeclaredFailure"
    this.data = data
  }
}

interface HostMethod {
  readonly input: unknown
  readonly output: unknown
}

/** One registration, as the fake core holds it. */
interface Registration {
  readonly id: string
  readonly methods: Readonly<Record<string, HostMethod>>
  readonly events: Readonly<Record<string, unknown>>
  readonly handlers: Readonly<Record<string, (input: unknown, call: { readonly signal: AbortSignal; error: DeclaredFailure["data"] extends never ? never : (type: string, message: string, data: { readonly code: string; readonly next: string }) => unknown }) => Promise<unknown>>>
}

export interface HarnessAsk {
  readonly action: string
  readonly resources: readonly string[]
  readonly metadata?: Readonly<Record<string, unknown>>
  readonly save?: readonly string[] | boolean
}

export interface GrantHarness {
  readonly ctx: RegisterContext
  /** Call one registered RPC method; a refusal is raised as the declared failure the register answered. */
  readonly call: (method: string, envelope: unknown) => Promise<unknown>
  /** Every ask the register made, as `action` and `resources`. */
  readonly asks: readonly { readonly action: string; readonly resources: readonly string[] }[]
  /** Every ask the register made, with its metadata and save field. */
  readonly requests: readonly HarnessAsk[]
  readonly dispose: () => Promise<void>
}

const ALLOW: PermissionRule = { action: "*", resource: "*", effect: "allow" }

export function grantHarness(
  options: {
    readonly access?: string
    readonly accounts?: Readonly<Record<string, unknown>>
    readonly sessionRules?: readonly PermissionRule[]
    /** A test's real answer to an ask: throw to decline, resolve to approve. */
    readonly decide?: (input: HarnessAsk) => void | Promise<void>
  } = {},
): GrantHarness {
  const registration: { current?: Registration } = {}
  let disposed = false
  const asks: { action: string; resources: readonly string[] }[] = []
  const requests: HarnessAsk[] = []
  const session = { agent: "build", permissions: [...(options.sessionRules ?? [])] }
  const agent = { id: "build", permissions: [ALLOW] as PermissionRule[] }

  const ctx = {
    options: { ...(options.access === undefined ? {} : { access: options.access }), ...(options.accounts === undefined ? {} : { accounts: options.accounts }) },
    agent: {
      async list() {
        return { data: [agent] }
      },
      async get(input: { readonly agentID: string }) {
        if (input.agentID !== agent.id) throw Object.assign(new Error(`Agent not found: ${input.agentID}`), { _tag: "Agent.NotFoundError" })
        return { data: { permissions: [...agent.permissions] } }
      },
      async transform(callback: (editor: { list(): unknown[]; update(id: string, update: (value: unknown) => void): void }) => void) {
        callback({
          list: () => [agent],
          update(id: string, update: (value: unknown) => void) {
            if (id === agent.id) update(agent)
          },
        })
        return { dispose: async () => undefined }
      },
    },
    tool: {
      async transform(callback: (editor: { namespace(value: unknown): void; add(tool: unknown): void; list(): unknown[]; update(): void }) => void) {
        callback({ namespace: () => undefined, add: () => undefined, list: () => [], update: () => undefined })
        return { dispose: async () => undefined }
      },
    },
    session: {
      async get(input: { readonly sessionID: string }) {
        if (input.sessionID !== "s1") throw Object.assign(new Error(`Session not found: ${input.sessionID}`), { _tag: "Session.NotFoundError" })
        return session
      },
    },
    permission: {
      async assert(input: HarnessAsk) {
        asks.push({ action: input.action, resources: input.resources })
        requests.push(input)
        if (options.decide !== undefined) await options.decide(input)
      },
      async hook() {
        return { dispose: async () => undefined }
      },
    },
    rpc: {
      async register(definition: unknown, handlers: unknown) {
        registration.current = { ...(definition as Omit<Registration, "handlers">), handlers: handlers as Registration["handlers"] }
        return {
          events: { emit: async () => undefined },
          dispose: async () => {
            disposed = true
            registration.current = undefined
          },
        }
      },
    },
  } as unknown as RegisterContext

  return {
    ctx,
    asks,
    requests,
    async call(method, envelope) {
      if (disposed || registration.current === undefined) throw new Error("the fake core holds no registration")
      const handler = registration.current.handlers[method]
      if (handler === undefined) throw new Error(`the fake core holds no method ${method}`)
      // Core fails the RPC call when the handler returns the value `context.error` made: a refusal rejects the call.
      const answer = await handler(envelope, {
        signal: new AbortController().signal,
        error: (_type: string, message: string, data: { readonly code: string; readonly next: string }) => new DeclaredFailure(message, data),
      })
      if (answer instanceof DeclaredFailure) throw answer
      return answer
    },
    async dispose() {
      await registration.current?.handlers["status"]?.({ sessionID: "s1", input: {} }, { signal: new AbortController().signal, error: () => undefined })
      disposed = true
    },
  }
}
