# CI

Every job runs on the organisation's public runner, `boxd-public`, and the workflows call the organisation's reusable
ones in `we-the-rebel-alliance/.github`, pinned to the commit reviewed for the org standard.

## The `ci` workflow

`.github/workflows/ci.yml` runs on a pull request, on a push to `master` and on the merge queue. It has four
jobs:

- `plugin` calls `reusable-plugin-ci.yml`, which has its own jobs: `check` (`npm ci --ignore-scripts`, lint, typecheck,
  the committed `dist/` that the sources produce, the tests, `plugin-kit check` and `plugin-kit docs --check`), `docs`
  (the MkDocs site with `mkdocs build --strict`), `actionlint` over every workflow with the org's runner labels, and
  `install` (the pushed commit installed in OpenCode 2.4.1 in an isolated `HOME`). GitHub reports them as
  `plugin / check`, `plugin / docs`, `plugin / actionlint`, `plugin / install` and `plugin / ci`.
- `pack` runs `npm run test:pack`, the one step of the old `check` script the reusable does not run: it packs the
  tarball, installs it against the real 2.4.1 CLI in an isolated `HOME` and loads it. The host test is already part of
  `npm test`.
- `brand` runs `scripts/check-brand.mjs --self-test` and then the guard itself: the self-test proves a planted name
  fails and an ordinary word passes, and the guard proves the tree names no product of ours.
- `ci` is the one check the default branch requires. A called workflow's jobs report as `<caller> / <callee>`, so none
  of them is named exactly `ci`: `ci` is a top-level job that needs `plugin`, `pack` and `brand`. It runs even when they
  fail (`if: always()`) and fails unless every result is `success`, because GitHub counts a skipped required check as
  passed.

The concurrency group cancels a superseded pull request run but never a push to `master`.

## The `docs` workflow

`.github/workflows/docs.yml` calls `reusable-docs-publish.yml`: on a push to `master` it builds the site with the
pinned `docs/requirements.txt` and deploys it to GitHub Pages. The called workflow's deploy job carries the guard,
`github.event_name == 'push' && github.ref == 'refs/heads/master'`, so a run by hand, from any branch, builds the site
and stops before the deploy. Turning Pages on is a repository setting.

## The `release` workflow

`.github/workflows/release.yml` calls `reusable-plugin-release.yml` on a `v*` tag. It checks that the tag is on `master`
and names the package's version, writes the conformance report and the packed tarball from the committed `dist/`,
writes `SHA256SUMS` with bare filenames, checks the files against `SHA256SUMS` and creates a non-draft GitHub Release.
See [release](release.md).

## Locally

Run the same checks before a pull request:

```sh
npm ci --ignore-scripts
npm run bundle && git diff --exit-code -- dist/
npm run check
node scripts/check-brand.mjs --self-test && node scripts/check-brand.mjs
python3 -m venv .venv && .venv/bin/pip install -r docs/requirements.txt
.venv/bin/mkdocs build --strict
```
