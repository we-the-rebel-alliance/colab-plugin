/**
 * Independent effect and state-transition checks for the programmatic Colab synthetic fixture tests.
 */
import type { SyntheticEffectInput, SyntheticExpectedEffect } from "@we-the-rebel-alliance/plugin-contract/conformance"

type Json = unknown

export const canonicalJson = (value: Json): string => {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, Json>
    return `{${Object.keys(record)
      .sort()
      .filter((key) => record[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(",")}}`
  }
  return JSON.stringify(value)
}

export const sameJson = (left: Json, right: Json): boolean => canonicalJson(left) === canonicalJson(right)

export function pathState(root: Json, path: readonly string[]): { readonly present: boolean; readonly value: Json } {
  let current: Json = root
  for (const key of path) {
    if (current === null || typeof current !== "object" || Array.isArray(current) || !Object.hasOwn(current, key)) {
      return { present: false, value: undefined }
    }
    current = (current as Record<string, Json>)[key]
  }
  return { present: true, value: current }
}

export function removePath(root: Json, path: readonly string[]): Json {
  if (path.length === 0) return null
  if (root === null || typeof root !== "object" || Array.isArray(root)) return root
  const record = root as Record<string, Json>
  const [head, ...rest] = path
  if (head === undefined || !Object.hasOwn(record, head)) return root
  const copy: Record<string, Json> = { ...record }
  if (rest.length === 0) delete copy[head]
  else copy[head] = removePath(record[head], rest)
  return copy
}

/** Compare one complete before/after state snapshot with an expected target-bearing transition. */
export function stateProblems(before: Json, after: Json, expected: SyntheticExpectedEffect | undefined): string[] {
  if (expected === undefined) return ["no expected effect was declared"]
  if (sameJson(before, after)) return ["state was unchanged"]
  const problems: string[] = []
  const transition = expected.state
  if (!sameJson(removePath(before, transition.path), removePath(after, transition.path))) {
    problems.push(`state changed outside ${JSON.stringify(transition.path)}`)
  }
  const beforeAt = pathState(before, transition.path)
  const afterAt = pathState(after, transition.path)
  if ("before" in transition) {
    if (!beforeAt.present || !sameJson(beforeAt.value, transition.before)) problems.push("before state differs")
  } else if (beforeAt.present) problems.push("before target was present")
  if ("after" in transition) {
    if (!afterAt.present || !sameJson(afterAt.value, transition.after)) problems.push("after state differs")
  } else if (afterAt.present) problems.push("after target was still present")
  return problems
}

/** Check one recorded effect and the complete state transition it caused. */
export function effectProblems(
  effects: readonly SyntheticEffectInput[],
  before: Json,
  after: Json,
  expected: SyntheticExpectedEffect | undefined,
): string[] {
  if (expected === undefined) return ["no expected effect was declared"]
  if (effects.length !== 1) return [`recorded ${effects.length} provider effects, not exactly one`]
  const actual = effects[0]!
  const problems: string[] = []
  if (actual.operation !== expected.operation) problems.push(`operation ${actual.operation} != ${expected.operation}`)
  if (actual.account !== expected.account) problems.push(`account ${String(actual.account)} != ${expected.account}`)
  if (actual.target !== expected.target) problems.push(`target ${actual.target} != ${expected.target}`)
  problems.push(...stateProblems(before, after, expected))
  return problems
}
