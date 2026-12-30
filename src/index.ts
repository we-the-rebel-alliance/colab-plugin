/**
 * The plugin entry: one `register` call wires all 46 methods through the contract's doors, the accounts module holds
 * one Agent Platform MCP server per static or dynamic alias, skills stay quiet until an account is connected, and the
 * commands stay outside the manifest.
 */
import { realpath } from "node:fs/promises"
import { Plugin } from "@opencode/plugin"
import { createAccountTelemetry, createQuietSurface, hasConnectedAccount, type QuietSurface } from "@we-the-rebel-alliance/plugin-contract/accounts"
import { assertHost, register } from "@we-the-rebel-alliance/plugin-contract/register"
import { accountDetailsFor, accountsFor, registerColabAccounts } from "./accounts.js"
import { registerCommands } from "./commands.js"
import { grantWiring } from "./grant.js"
import { createHandlers } from "./handlers/index.js"
import { accountSignal } from "./handlers/status.js"
import type { SpendAuthority } from "./provider/cost/metering.js"
import { manifest, pkg, version } from "./manifest.js"
import { loadOptions } from "./options.js"
import { createProvider } from "./provider/index.js"
import { startAutomation } from "./provider/cost/index.js"
import type { AuthHost, HostConnection, HostCredential } from "./provider/auth/host.js"
import { readSkills, registerSkills } from "./skills.js"
import { createSkillsSync, type SkillsSync } from "./skills-sync.js"

/** The host's integration connection API, reduced to the credential store auth reads. */
function authHostOf(ctx: Plugin.Context): AuthHost {
  return {
    active: (integrationID) => ctx.integration.connection.active(integrationID) as Promise<HostConnection | undefined>,
    resolve: (connection) => ctx.integration.connection.resolve(connection as never) as Promise<HostCredential | undefined>,
    ...(ctx.integration.connection.status
      ? {
          report: async (integrationID: string, connection: HostConnection, message: string) =>
            ctx.integration.connection.status!({ integrationID, connection: connection as never, status: { status: "needs_auth", message } }),
        }
      : {}),
  }
}

type RegisterCall = typeof register

export default Plugin.define({
  id: manifest.plugin.name,
  async setup(ctx, hostRegister?: RegisterCall) {
    assertHost(ctx, manifest)
    const rawOptions = (ctx.options ?? {}) as Readonly<Record<string, unknown>>
    const options = loadOptions(rawOptions)
    const directory = await realpath(ctx.location.directory)
    const integrationIDs = new Map<string, string>()
    const deps = createProvider({ options, directory, integrationIDs })
    const host = authHostOf(ctx)
    const problems: string[] = []
    let skillsSync: SkillsSync | undefined
    let pendingSkillsSync = false
    const scheduleSkillsSync = (): void => {
      if (skillsSync !== undefined) {
        skillsSync.sync()
      } else {
        pendingSkillsSync = true
      }
    }
    const accounts = await registerColabAccounts(ctx, {
      manifest,
      rawOptions,
      options,
      host,
      integrationIDs,
      problems,
      deferSync: true,
      onRevoke: async (alias) => {
        deps.auth.revoke?.(alias)
        scheduleSkillsSync()
      },
      onAccountsChanged: () => {
        scheduleSkillsSync()
      },
    })
    const profiles = accountsFor(manifest, rawOptions)
    const accountEvents = createAccountTelemetry(manifest, { version })
    // Contract §8: a host-signed grant is a confirmation for a commit over RPC. The wiring is absent when the host
    // published no action key, so a permission ask still works and a grant-bearing call is refused.
    // The executing host injects the trusted atomic grant journal (#230); plugin-owned storage is never used as one.
    const grant = grantWiring({ journal: (ctx as unknown as { readonly journal?: unknown }).journal }, pkg.name)
    // Stock OpenCode supplies no host registration and no signed-grant wiring, so its path is plugin-local: a paid
    // consumer runtime or run discloses the contract's unknown-price bound and asks freshly under ask-changes or a user
    // ask rule. A hosted or signed-grant path stays strictly USD-bounded.
    const spendAuthority: SpendAuthority = hostRegister === undefined && grant === undefined ? "plugin-local" : "host"
    const handlers = createHandlers({
      deps,
      manifest,
      version,
      hostVersion: ctx.app.version,
      profiles,
      getProfiles: () => accounts.resolvedProfiles(),
      problems,
      accountEvents,
      accountDetails: (profile) => accountDetailsFor(ctx, integrationIDs, profile, deps.auth),
      addAccount: (input) => accounts.add(input),
      removeAccount: (input) => accounts.remove(input),
      onAccountStates: async (states) => {
        await skillsSync?.applyStatuses(states)
      },
      spendAuthority,
    })
    let registration: Awaited<ReturnType<typeof register>>
    try {
      const registrar = hostRegister ?? register
      registration = await registrar(ctx, manifest, handlers, {
        ...(grant === undefined ? {} : { grant }),
        telemetry: { version },
        getAccounts: () => accounts.profiles(),
      })
    } catch (error) {
      await accounts.detach()
      throw error
    }
    let automation: { dispose(): Promise<void> } | undefined
    let skillSurface: QuietSurface | undefined
    try {
      await accounts.sync()
      // Initial fetchStatuses below already reflects the accounts synced above.
      pendingSkillsSync = false
      const skills = readSkills()
      const fetchStatuses = async () =>
        Promise.all(accounts.resolvedProfiles().map((account) => accountSignal(deps, account)))
      const initialStatuses = await fetchStatuses()
      const initialConnected = hasConnectedAccount(initialStatuses)
      skillSurface = await createQuietSurface({
        connected: initialConnected,
        register: async () => {
          const registered = await registerSkills(ctx, skills)
          return () => registered.dispose()
        },
      })
      const activeSurface = skillSurface
      skillsSync = createSkillsSync({
        initialConnected,
        fetchStatuses,
        setConnected: (connected) => activeSurface.setConnected(connected),
      })
      if (pendingSkillsSync) {
        pendingSkillsSync = false
        skillsSync.sync()
      }
      automation = startAutomation(deps)
      const commands = await registerCommands(ctx, {
        deps,
        manifest,
        options,
        profiles,
        getProfiles: () => accounts.resolvedProfiles(),
        version,
        hostVersion: ctx.app.version,
        host,
      })
      return async () => {
        skillsSync?.dispose()
        await automation?.dispose().catch(() => undefined)
        await commands.dispose().catch(() => undefined)
        await skillSurface?.dispose().catch(() => undefined)
        await accounts.detach()
        await registration.dispose().catch(() => undefined)
      }
    } catch (error) {
      skillsSync?.dispose()
      await automation?.dispose().catch(() => undefined)
      await skillSurface?.dispose().catch(() => undefined)
      await accounts.detach()
      await registration.dispose().catch(() => undefined)
      throw error
    }
  },
})
