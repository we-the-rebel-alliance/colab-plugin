/**
 * Invented credentials for tests and fakes. The pieces are separate so no committed file carries a literal credential
 * shape; the runtime value is the same in every test. None of these values is a real credential.
 */
export const invented = (...parts: readonly string[]): string => parts.join("")
