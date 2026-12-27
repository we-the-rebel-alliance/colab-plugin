# Testing

The plugin ships no runtime dependency, so the suite runs on the development tooling that `npm ci` installs.

| Command | Covers |
|---|---|
| `npm run lint` | Biome over the repository; warnings are allowed, errors are not. |
| `npm run typecheck` | TypeScript with no emit. |
| `npm run test` | Vitest: the unit suite, the conformance recorder and the host test. |
| `npm run test:pack` | Packs the tarball, installs it and loads the server entry. |
| `npm run bundle` | esbuild writes the committed `dist/index.js`. |
| `npm run fixtures` | Records the provider fixture and redacts it with `plugin-kit record`. |
| `npm run docs` | Regenerates the manifest-driven doc sections. |
| `npx plugin-kit check` | T0 and T1, the declaration, accounts, sources, bus, plans, docs and forbidden patterns. |

`npm run check` is the gate CI runs: lint, typecheck, bundle, the unit, conformance and host suites, `plugin-kit check`
and the pack test.

## The suites

- `test/unit/` covers the handlers, the ledger, accounts, options, plans, cost and the error mapping, with the in-memory
  fakes in `test/fakes/`.
- `test/conformance/` records a fixture from the host and checks it against the contract. A plain `npm test` asserts the
  committed `fixtures/conformance.json` still matches; `npm run fixtures` writes a new one.
- `test/host/` loads the built bundle in the real 2.6.7 host, including an `events_list` page over its RPC door.
- `test/pack/` proves the tarball packs the exact prebuilt `dist/` unchanged, installs, and its entry loads.

## Before a pull request

```sh
npm ci --ignore-scripts
npm run check
python3 -m venv .venv
.venv/bin/pip install -r docs/requirements.txt
.venv/bin/mkdocs build --strict
```

The first `npm run check` builds `dist/`; run `npm run bundle` and commit the result with a source change, because CI
fails when the committed bundle drifts. The docs site builds with the pinned `docs/requirements.txt` and `--strict`, so a
page missing from `nav` or a broken internal link fails the build.
