/**
 * A recording boundary around Node's file system promises for the fixture tests. It keeps the real operations and
 * records every mutating attempt at entry, including attempts that fail and the exact payload each write carried,
 * separately from applied renames/writes. Open write handles have their `writeFile` and `write` methods instrumented.
 */
export type FsBoundaryOperation = "writeFile" | "open" | "handleWriteFile" | "handleWrite" | "rename" | "unlink"

export interface FsBoundaryAttempt {
  readonly operation: FsBoundaryOperation
  readonly path: string
  readonly destination?: string | undefined
  readonly flags?: string | undefined
  readonly payload?: string | undefined
  readonly payloadBase64?: string | undefined
  readonly bytes?: number | undefined
  outcome: "pending" | "applied" | "failed"
  code?: string | undefined
  error?: string | undefined
}

interface ArmedFailure {
  readonly operation: FsBoundaryOperation
  readonly match: (path: string) => boolean
  readonly code: string
  readonly message: string
}

export const fsBoundary: {
  readonly attempts: FsBoundaryAttempt[]
  armFailure: (operation: FsBoundaryOperation, match: (path: string) => boolean, code?: string) => void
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

function injected(operation: FsBoundaryOperation, path: string): Error | undefined {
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

const bufferOf = (data: unknown, options?: unknown, explicitEncoding?: unknown): Buffer => {
  if (typeof data === "string") {
    const fromOptions =
      typeof options === "string"
        ? options
        : typeof options === "object" && options !== null && "encoding" in options
          ? String((options as { readonly encoding: unknown }).encoding)
          : undefined
    const encoding = typeof explicitEncoding === "string" ? explicitEncoding : (fromOptions ?? "utf8")
    return Buffer.from(data, encoding as BufferEncoding)
  }
  if (data instanceof Uint8Array) return Buffer.from(data)
  if (data instanceof ArrayBuffer) return Buffer.from(data)
  return Buffer.from(String(data), "utf8")
}

const payloadFields = (buffer: Buffer): Pick<FsBoundaryAttempt, "payload" | "payloadBase64" | "bytes"> => ({
  payload: buffer.toString("utf8"),
  payloadBase64: buffer.toString("base64"),
  bytes: buffer.byteLength,
})

const handleWriteBuffer = (args: readonly unknown[]): Buffer => {
  const first = args[0]
  if (typeof first === "string") {
    const encoding = typeof args[1] === "string" ? args[1] : typeof args[2] === "string" ? args[2] : undefined
    return bufferOf(first, undefined, encoding)
  }
  if (first instanceof Uint8Array) {
    const offset = typeof args[1] === "number" ? args[1] : 0
    const length = typeof args[2] === "number" ? args[2] : first.byteLength - offset
    return Buffer.from(first.subarray(offset, offset + Math.max(0, length)))
  }
  return bufferOf(first)
}

const markFailed = (record: FsBoundaryAttempt, error: unknown): void => {
  record.outcome = "failed"
  record.code = errorCode(error)
  record.error = error instanceof Error ? error.message : String(error)
}

export function wrapFsPromises<T extends Record<string, unknown>>(actual: T): T {
  const wrapHandle = (handle: unknown, openRecord: FsBoundaryAttempt): unknown => {
    if (typeof handle !== "object" || handle === null) return handle
    const target = handle as Record<string, unknown>
    const wrapWrite = (
      operation: "handleWriteFile" | "handleWrite",
      run: (...args: unknown[]) => Promise<unknown>,
      payloadOf: (...args: unknown[]) => Buffer,
    ) =>
      async (...args: unknown[]): Promise<unknown> => {
        const record: FsBoundaryAttempt = {
          operation,
          path: openRecord.path,
          ...payloadFields(payloadOf(...args)),
          outcome: "pending",
        }
        fsBoundary.attempts.push(record)
        const fault = injected(operation, record.path)
        if (fault !== undefined) {
          markFailed(record, fault)
          throw fault
        }
        try {
          const result = await run(...args)
          record.outcome = "applied"
          return result
        } catch (error) {
          markFailed(record, error)
          throw error
        }
      }
    return new Proxy(target, {
      get(object, property) {
        if (property === "writeFile" && typeof object["writeFile"] === "function") {
          const writeFile = object["writeFile"] as (...args: unknown[]) => Promise<unknown>
          return wrapWrite("handleWriteFile", (...args) => writeFile.apply(object, args), (data, options) => bufferOf(data, options))
        }
        if (property === "write" && typeof object["write"] === "function") {
          const write = object["write"] as (...args: unknown[]) => Promise<unknown>
          return wrapWrite("handleWrite", (...args) => write.apply(object, args), (...args) => handleWriteBuffer(args))
        }
        const value = Reflect.get(object, property, object)
        return typeof value === "function" ? value.bind(object) : value
      },
    })
  }

  const wrapped = {
    ...actual,
    async writeFile(path: unknown, data: unknown, options?: unknown) {
      const record: FsBoundaryAttempt = {
        operation: "writeFile",
        path: pathText(path),
        ...payloadFields(bufferOf(data, options)),
        outcome: "pending",
      }
      fsBoundary.attempts.push(record)
      const fault = injected("writeFile", record.path)
      if (fault !== undefined) {
        markFailed(record, fault)
        throw fault
      }
      try {
        const result = await (actual["writeFile"] as (...args: unknown[]) => Promise<unknown>)(path, data, options)
        record.outcome = "applied"
        return result
      } catch (error) {
        markFailed(record, error)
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
        markFailed(record, fault)
        throw fault
      }
      try {
        const result = await (actual["open"] as (...args: unknown[]) => Promise<unknown>)(path, flags, mode)
        record.outcome = "applied"
        return wrapHandle(result, record)
      } catch (error) {
        markFailed(record, error)
        throw error
      }
    },
    async rename(from: unknown, to: unknown) {
      const record: FsBoundaryAttempt = { operation: "rename", path: pathText(from), destination: pathText(to), outcome: "pending" }
      fsBoundary.attempts.push(record)
      const fault = injected("rename", record.path)
      if (fault !== undefined) {
        markFailed(record, fault)
        throw fault
      }
      try {
        const result = await (actual["rename"] as (...args: unknown[]) => Promise<unknown>)(from, to)
        record.outcome = "applied"
        return result
      } catch (error) {
        markFailed(record, error)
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
        markFailed(record, error)
        throw error
      }
    },
  }
  return wrapped as T
}
