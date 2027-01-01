/**
 * A recording boundary around Node's file system promises for the fixture tests. It keeps the real operations and
 * records every mutating attempt at entry, including attempts that fail, separately from applied renames/writes.
 */
export interface FsBoundaryAttempt {
  readonly operation: "writeFile" | "open" | "rename" | "unlink"
  readonly path: string
  readonly destination?: string | undefined
  readonly flags?: string | undefined
  outcome: "pending" | "applied" | "failed"
  code?: string | undefined
  error?: string | undefined
}

interface ArmedFailure {
  readonly operation: FsBoundaryAttempt["operation"]
  readonly match: (path: string) => boolean
  readonly code: string
  readonly message: string
}

export const fsBoundary: {
  readonly attempts: FsBoundaryAttempt[]
  armFailure: (operation: FsBoundaryAttempt["operation"], match: (path: string) => boolean, code?: string) => void
  clearFailure: () => void
} = {
  attempts: [],
  armFailure(operation, match, code = "EIO") {
    const armed = { operation, match, code, message: `injected ${code} at the ${operation} boundary` }
    armedFailure = armed
  },
  clearFailure() {
    armedFailure = undefined
  },
}

let armedFailure: ArmedFailure | undefined

function injected(operation: FsBoundaryAttempt["operation"], path: string): Error | undefined {
  if (armedFailure === undefined) return undefined
  if (armedFailure.operation !== operation || !armedFailure.match(path)) return undefined
  const held = armedFailure
  armedFailure = undefined
  return Object.assign(new Error(held.message), { code: held.code })
}

const pathText = (value: unknown): string => {
  if (typeof value === "string") return value
  if (value instanceof URL) return value.pathname
  return typeof value === "object" && value !== null && "path" in value ? String((value as { readonly path: unknown }).path) : String(value)
}

const errorCode = (error: unknown): string | undefined =>
  typeof error === "object" && error !== null && "code" in error ? String((error as { readonly code: unknown }).code) : undefined

const isWriteFlag = (flags: unknown): boolean => {
  if (typeof flags === "string") return /[wax+]/.test(flags)
  if (typeof flags === "number") {
    const write = 0o1 | 0o2 | 0o100 | 0o1000 | 0o2000
    return (flags & write) !== 0
  }
  return false
}

export function wrapFsPromises<T extends Record<string, unknown>>(actual: T): T {
  const wrapped = {
    ...actual,
    async writeFile(path: unknown, data: unknown, options?: unknown) {
      const record: FsBoundaryAttempt = { operation: "writeFile", path: pathText(path), outcome: "pending" }
      fsBoundary.attempts.push(record)
      const fault = injected("writeFile", record.path)
      if (fault !== undefined) {
        record.outcome = "failed"
        record.code = errorCode(fault)
        record.error = fault.message
        throw fault
      }
      try {
        const result = await (actual["writeFile"] as (...args: unknown[]) => Promise<unknown>)(path, data, options)
        record.outcome = "applied"
        return result
      } catch (error) {
        record.outcome = "failed"
        record.code = errorCode(error)
        record.error = error instanceof Error ? error.message : String(error)
        throw error
      }
    },
    async open(path: unknown, flags?: unknown, mode?: unknown) {
      if (!isWriteFlag(flags)) return await (actual["open"] as (...args: unknown[]) => Promise<unknown>)(path, flags, mode)
      const record: FsBoundaryAttempt = {
        operation: "open",
        path: pathText(path),
        ...(typeof flags === "string" ? { flags } : {}),
        outcome: "pending",
      }
      fsBoundary.attempts.push(record)
      const fault = injected("open", record.path)
      if (fault !== undefined) {
        record.outcome = "failed"
        record.code = errorCode(fault)
        record.error = fault.message
        throw fault
      }
      try {
        const result = await (actual["open"] as (...args: unknown[]) => Promise<unknown>)(path, flags, mode)
        record.outcome = "applied"
        return result
      } catch (error) {
        record.outcome = "failed"
        record.code = errorCode(error)
        record.error = error instanceof Error ? error.message : String(error)
        throw error
      }
    },
    async rename(from: unknown, to: unknown) {
      const record: FsBoundaryAttempt = { operation: "rename", path: pathText(from), destination: pathText(to), outcome: "pending" }
      fsBoundary.attempts.push(record)
      const fault = injected("rename", record.path)
      if (fault !== undefined) {
        record.outcome = "failed"
        record.code = errorCode(fault)
        record.error = fault.message
        throw fault
      }
      try {
        const result = await (actual["rename"] as (...args: unknown[]) => Promise<unknown>)(from, to)
        record.outcome = "applied"
        return result
      } catch (error) {
        record.outcome = "failed"
        record.code = errorCode(error)
        record.error = error instanceof Error ? error.message : String(error)
        throw error
      }
    },
    async unlink(path: unknown) {
      const record: FsBoundaryAttempt = { operation: "unlink", path: pathText(path), outcome: "pending" }
      fsBoundary.attempts.push(record)
      try {
        const result = await (actual["unlink"] as (...args: unknown[]) => Promise<unknown>)(path)
        record.outcome = "applied"
        return result
      } catch (error) {
        record.outcome = "failed"
        record.code = errorCode(error)
        record.error = error instanceof Error ? error.message : String(error)
        throw error
      }
    },
  }
  return wrapped as T
}
