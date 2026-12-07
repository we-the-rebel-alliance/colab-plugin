/**
 * The action-grant verifier's wiring (contract §8, §13): the host's published Ed25519 public key, this package's name
 * as the grant's `aud`, and a durable single-use ledger for each spent `jti`, backed by OpenCode's `ctx.storage`.
 *
 * A plugin holds public keys and never the private one, and it never calls `verifyGrant` itself: `register` verifies a
 * grant carried in an RPC envelope whenever this wiring is present. No host key published means no wiring at all, so a
 * permission ask still confirms an RPC write and a grant-bearing call is refused with `GRANT_INVALID`. A published key
 * with no durable storage is refused for the same reason: an in-memory map would resurrect a spent grant after a
 * restart, so the store throws and the verifier answers `GRANT_STORE_UNAVAILABLE`.
 *
 * The key is whatever the host publishes on `globalThis` under one of the two documented symbols: either
 * `{ kid, jwk }`, `{ kid, publicKey }` (a PEM or SPKI DER) or `{ kid, publicKey, revoked }`. A private key is refused,
 * so a host that publishes one by mistake is told no rather than trusted.
 */
import { createPublicKey, type KeyObject } from "node:crypto"
import type { GrantClaims, GrantKeys, GrantStore } from "@we-the-rebel-alliance/plugin-contract/grant"
import type { GrantWiring } from "@we-the-rebel-alliance/plugin-contract/register"

/** The symbol the platform's host publishes its action key under. */
const PLATFORM_ACTION_KEY = Symbol.for("metal.action-key")

/** The symbol a host with no platform profile publishes its action key under. */
const HOST_ACTION_KEY = Symbol.for("opencode.action-key")

/** The storage prefix each spent grant's receipt is kept under. */
export const GRANT_RECEIPT_PREFIX = "grant:jti:"

const KID = /^[A-Za-z0-9._:-]{1,64}$/
const PRIVATE_PEM = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/
const SCAN_PAGE = 100
const SCAN_PAGES = 10

/** The receipt one spent grant leaves in storage: enough to see what it was for, and never its token. */
export interface GrantReceipt {
  readonly act: string
  readonly digest: string
  readonly exp: number
  readonly cfm: boolean
}

/** The durable storage surface this needs, as OpenCode's `ctx.storage` gives it. */
export interface GrantStorage {
  readonly get: (key: string) => Promise<unknown>
  readonly set: (key: string, value: unknown) => Promise<void>
  readonly remove?: ((key: string) => Promise<void>) | undefined
  readonly scan?: ((options: { readonly prefix: string; readonly after?: string; readonly limit?: number }) => Promise<{ readonly entries: readonly { readonly key: string; readonly value: unknown }[]; readonly next?: string }>) | undefined
}

/** The context slice the wiring reads: the host's storage, and the key the host publishes globally. */
export interface GrantContext {
  readonly storage?: unknown
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)

/** True for an Ed25519 public `KeyObject`, and never for a private one. */
function publicKeyOf(value: unknown): KeyObject | undefined {
  if (typeof value === "object" && value !== null && typeof (value as KeyObject).export === "function" && "asymmetricKeyType" in value) {
    const key = value as KeyObject
    return key.type === "public" && key.asymmetricKeyType === "ed25519" ? key : undefined
  }
  return undefined
}

/** An Ed25519 public key from a JWK, a PEM or SPKI DER, and never a private key. */
function keyMaterial(value: unknown): KeyObject | undefined {
  const object = publicKeyOf(value)
  if (object !== undefined) return object
  if (typeof value === "string") {
    if (PRIVATE_PEM.test(value)) return undefined
    try {
      return publicKeyOf(createPublicKey(value))
    } catch {
      return undefined
    }
  }
  if (value instanceof Uint8Array) {
    try {
      return publicKeyOf(createPublicKey({ key: Buffer.from(value), format: "der", type: "spki" }))
    } catch {
      return undefined
    }
  }
  return undefined
}

/** The public key a JWK names, when it is an Ed25519 public one with no private component. */
function jwkKey(value: unknown): KeyObject | undefined {
  if (!isRecord(value) || value["kty"] !== "OKP" || value["crv"] !== "Ed25519" || typeof value["x"] !== "string" || value["d"] !== undefined) return undefined
  try {
    const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: value["x"] }, format: "jwk" })
    return publicKeyOf(key)
  } catch {
    return undefined
  }
}

/** The keys a host published, or undefined when it published none this accepts. */
function publishedKeys(raw: unknown): GrantKeys | undefined {
  if (!isRecord(raw)) return undefined
  const kid = raw["kid"]
  if (typeof kid !== "string" || !KID.test(kid)) return undefined
  const key = raw["jwk"] !== undefined ? jwkKey(raw["jwk"]) : keyMaterial(raw["publicKey"])
  if (key === undefined) return undefined
  const revoked = Array.isArray(raw["revoked"]) ? raw["revoked"].filter((entry): entry is string => typeof entry === "string") : undefined
  return { keys: { [kid]: key }, ...(revoked === undefined || revoked.length === 0 ? {} : { revoked }) }
}

/** The keys the host published, read once at setup and never from a call. */
function hostKeys(): GrantKeys | undefined {
  const host = globalThis as Record<PropertyKey, unknown>
  return publishedKeys(host[PLATFORM_ACTION_KEY]) ?? publishedKeys(host[HOST_ACTION_KEY])
}

/** Whether `value` is the durable surface this needs. */
function durable(value: unknown): value is GrantStorage {
  if (typeof value !== "object" || value === null) return false
  const storage = value as Record<string, unknown>
  return typeof storage["get"] === "function" && typeof storage["set"] === "function"
}

/** Removes receipts past their grant's expiry, so the ledger does not grow without end. Best effort: a pruning
 * failure never refuses a grant whose receipt was already written. */
async function prune(storage: GrantStorage, nowSeconds: number, kept: string): Promise<void> {
  if (storage.scan === undefined || storage.remove === undefined) return
  try {
    let after: string | undefined
    for (let page = 0; page < SCAN_PAGES; page += 1) {
      const scanned = await storage.scan(after === undefined ? { prefix: GRANT_RECEIPT_PREFIX, limit: SCAN_PAGE } : { prefix: GRANT_RECEIPT_PREFIX, after, limit: SCAN_PAGE })
      for (const entry of scanned.entries) {
        if (entry.key === kept || !entry.key.startsWith(GRANT_RECEIPT_PREFIX)) continue
        const receipt = isRecord(entry.value) ? entry.value : undefined
        if (receipt !== undefined && typeof receipt["exp"] === "number" && receipt["exp"] <= nowSeconds) await storage.remove(entry.key).catch(() => undefined)
      }
      if (typeof scanned.next !== "string" || scanned.next === "" || scanned.next === after) return
      after = scanned.next
    }
  } catch {
    return
  }
}

/**
 * A single-use ledger over the host's durable storage: the first call that writes a `jti` wins, and every later one
 * loses. A missing store or a failing one throws, so the verifier refuses rather than spending a grant twice.
 */
export function grantStore(storage: unknown, now: () => number = () => Math.floor(Date.now() / 1000)): GrantStore {
  const inFlight = new Set<string>()
  const ledger = durable(storage) ? storage : undefined
  return {
    async consume(claims: GrantClaims): Promise<boolean> {
      if (ledger === undefined) throw new Error("GRANT_STORE_UNAVAILABLE: the host gives no durable storage for action grants")
      const key = `${GRANT_RECEIPT_PREFIX}${claims.jti}`
      if (inFlight.has(key)) return false
      inFlight.add(key)
      try {
        if ((await ledger.get(key)) !== undefined) return false
        const receipt: GrantReceipt = { act: claims.act, digest: claims.digest, exp: claims.exp, cfm: claims.cfm === true }
        await ledger.set(key, receipt)
        await prune(ledger, now(), key)
        return true
      } finally {
        inFlight.delete(key)
      }
    },
  }
}

/**
 * The wiring `register` needs, or undefined when the host published no key it accepts. An undefined answer is not a
 * failure: a permission ask still confirms an RPC write, and only a call that carries a grant is refused.
 */
export function grantWiring(context: GrantContext, audience: string, now?: () => number): GrantWiring | undefined {
  const keys = hostKeys()
  if (keys === undefined) return undefined
  return { keys, audience, store: grantStore(context.storage, now), ...(now === undefined ? {} : { now }) }
}
