/**
 * The action-grant verifier's wiring (contract §8, §13): the host's published Ed25519 public key, this package's name
 * as the grant's `aud`, and the host's trusted single-use journal.
 *
 * A plugin holds public keys and never the private one, and it never calls `verifyGrant` itself: `register` verifies a
 * grant carried in an RPC envelope whenever this wiring is present. A plugin-owned key-value store cannot provide
 * atomic insert-if-absent, so it is never used as a grant ledger: the executing host must inject a trusted journal
 * whose `consume` atomically records the first use of a `jti` (the join to #230). With no published key, or with no
 * trusted journal, no grant verifier is wired, so a grant-bearing call is refused with `GRANT_INVALID` before any
 * handler dispatch, and a permission ask still confirms an RPC write.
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

const KID = /^[A-Za-z0-9._:-]{1,64}$/
const PRIVATE_PEM = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/

/** The host's trusted, atomic single-use journal for verified action grants. */
export interface GrantJournal extends GrantStore {
  /** Atomic insert-if-absent keyed by `claims.jti`; true when this call recorded it, false when already spent. */
  consume(claims: GrantClaims): Promise<boolean>
}

/** The context slice the wiring reads: the host's injected trusted journal. Plugin-owned storage is not a journal. */
export interface GrantContext {
  readonly journal?: unknown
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

/** Whether `value` is the host's trusted atomic journal. */
function trustedJournal(value: unknown): GrantJournal | undefined {
  if (value === null || typeof value !== "object") return undefined
  return typeof (value as Record<string, unknown>)["consume"] === "function" ? (value as GrantJournal) : undefined
}

/**
 * The wiring `register` needs, or undefined when the host published no accepted key or injected no trusted journal.
 * An undefined answer is not a failure: a permission ask still confirms an RPC write, and only a call that carries a
 * grant is refused.
 */
export function grantWiring(context: GrantContext, audience: string, now?: () => number): GrantWiring | undefined {
  const keys = hostKeys()
  if (keys === undefined) return undefined
  const journal = trustedJournal(context.journal)
  if (journal === undefined) return undefined
  return { keys, audience, store: journal, ...(now === undefined ? {} : { now }) }
}
