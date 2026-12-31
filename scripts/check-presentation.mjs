/** Check the package as a host sees it, without executing the plugin or contacting a provider. */
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { indexPresentation } from "@we-the-rebel-alliance/plugin-contract/kit"
import { connectionPage, connectionView } from "@we-the-rebel-alliance/plugin-contract/presentation"

const out = mkdtempSync(join(realpathSync(tmpdir()), "plugin-presentation-"))
try {
  const packed = execFileSync("npm", ["pack", "--ignore-scripts", "--json", "--pack-destination", out], { encoding: "utf8" })
  const [{ filename }] = JSON.parse(packed)
  execFileSync("tar", ["-xzf", join(out, filename), "-C", out])
  const dir = join(out, "package")
  const { name, presentation, artwork } = indexPresentation(dir)
  const resolve = createRequire(join(dir, "package.json")).resolve
  for (const file of ["package.json", "presentation.v1.json"]) {
    assert.equal(resolve(name + "/" + file), join(dir, file))
  }
  for (const file of ["icon.svg", "icon-128.png", "icon-256.png"]) {
    const path = resolve(name + "/" + file)
    assert.equal(path, join(dir, "assets", file))
    assert.ok(artwork.some(icon => join(dir, icon.src) === path))
  }
  const bytes = readFileSync(resolve(name + "/icon-128.png"))
  const providerIcon = "data:image/png;base64," + bytes.toString("base64")
  const stage = presentation.connection ? "review" : "ready"
  const requested = presentation.connection ? Object.keys(presentation.connection.scopeDescriptions ?? {}) : []
  const input = { presentation, providerIcon, stage, scopes: requested }
  const plain = connectionPage(input)
  assert.ok(plain.includes(providerIcon))
  assert.ok(!/Sample host|Northwind Lab/.test(plain))
  assert.ok(!/(?:src|href)=["']https?:/i.test(plain))
  for (const brand of [
    { name: "Sample host", accent: "#3454bc" },
    { name: "Northwind Lab", accent: "#0f766e" },
  ]) {
    const branded = connectionPage({ ...input, brand })
    assert.ok(branded.includes(providerIcon) && branded.includes(brand.name))
    assert.ok(!/(?:src|href)=["']https?:/i.test(branded))
  }
  const view = connectionView(input)
  assert.equal(view.stage, stage)
  if (presentation.connection) {
    for (const scope of requested) assert.ok(view.access.some((entry) => entry.scope === scope && entry.description !== scope))
    const target = { host: "host:fixture", subject: "person:fixture", workspace: "workspace:fixture", provider: presentation.provider.id, alias: "work", attempt: "attempt:fixture" }
    assert.equal(connectionView({ ...input, stage: "connected" }).stage, "verifying")
    const verified = connectionView({
      ...input,
      stage: "connected",
      target,
      observation: { target, state: "ready", grantedScopes: [requested[0] ?? "openid"] },
    })
    assert.equal(verified.stage, "connected")
    assert.deepEqual(verified.access.map((entry) => entry.scope), [requested[0] ?? "openid"])
    const wrongAccount = connectionView({
      ...input,
      stage: "connected",
      target,
      observation: { target: { ...target, subject: "person:other" }, state: "ready", grantedScopes: requested },
    })
    assert.equal(wrongAccount.stage, "failed")
    assert.ok(!JSON.stringify(wrongAccount).includes("person:other"))

    const descriptions = presentation.connection.scopeDescriptions ?? {}
    const granted = requested.slice(0, 1)
    const denied = requested.slice(1)
    for (const brand of [undefined, { name: "Example Host", accent: "#0f766e" }]) {
      const base = { ...input, ...(brand ? { brand } : {}) }
      const reviewPage = connectionPage(base)
      for (const scope of requested) {
        const text = descriptions[scope] ?? scope
        assert.ok(reviewPage.includes(text), `review page missing ${scope} for ${brand?.name ?? "neutral"}`)
      }
      const connectedInput = {
        ...base,
        stage: "connected",
        target,
        account: "work@example.test",
        observation: { target, state: "ready", grantedScopes: granted },
      }
      const connectedView = connectionView(connectedInput)
      assert.equal(connectedView.stage, "connected")
      assert.equal(connectedView.account, "work@example.test")
      assert.deepEqual(connectedView.access.map((entry) => entry.scope), granted)
      const connectedPage = connectionPage(connectedInput)
      assert.ok(connectedPage.includes("work@example.test"))
      for (const scope of granted) {
        assert.ok(connectedPage.includes(descriptions[scope] ?? scope), `connected page missing granted ${scope} for ${brand?.name ?? "neutral"}`)
      }
      for (const scope of denied) {
        assert.ok(!connectedPage.includes(descriptions[scope] ?? scope), `connected page leaked ungranted ${scope} for ${brand?.name ?? "neutral"}`)
      }
      const otherInput = {
        ...base,
        stage: "connected",
        target,
        account: "other@example.test",
        observation: { target: { ...target, subject: "person:other" }, state: "ready", grantedScopes: requested },
      }
      const otherView = connectionView(otherInput)
      assert.equal(otherView.stage, "failed")
      assert.ok(!JSON.stringify(otherView).includes("person:other"))
      const otherPage = connectionPage(otherInput)
      assert.ok(!otherPage.includes("person:other"))
      assert.ok(!otherPage.includes("other@example.test"))
      assert.ok(otherPage.includes("failed") || otherPage.includes("could not") || otherPage.includes("Try again") || otherPage.includes("Sign in"))
    }
  } else {
    assert.throws(() => connectionView({ ...input, stage: "review" }))
  }
} finally {
  rmSync(out, { recursive: true, force: true })
}
