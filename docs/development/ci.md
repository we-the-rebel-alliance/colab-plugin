# CI

Every job runs on the organisation's public runner, `boxd-public`. The gate calls the organisation's reusable plugin CI
at commit `b05dc2ef3d171ecce412b4bae157f82f879744ac`, its reusable repository check from `master`, and the release calls
the reusable plugin release at the commit reviewed for the org standard.

## The `ci` workflow

`.github/workflows/ci.yml` runs on a pull request, on a push to `master` and on the merge queue. It has six
jobs:

- `plugin` calls `reusable-plugin-ci.yml` at `b05dc2ef3d171ecce412b4bae157f82f879744ac` with
  `opencode-version: "2.6.7"`, which has its own jobs: `check`
  (`npm ci --ignore-scripts`, lint, typecheck, the committed `dist/` that the sources produce, the tests,
  `plugin-kit check` and `plugin-kit docs --check`), `docs` (the MkDocs site with `mkdocs build --strict`), `actionlint`
  over every workflow with the org's runner labels, and `install` (the pushed commit installed in OpenCode 2.6.7 in an
  isolated `HOME`). GitHub reports them as `plugin / check`, `plugin / docs`, `plugin / actionlint`, `plugin / install`
  and `plugin / ci`.
- `pack` runs `npm run test:pack`, the one step of the old `check` script the reusable does not run: it packs the
  tarball, installs it against the real 2.6.7 CLI in an isolated `HOME` and loads it. The host test is already part of
  `npm test`.
- `brand` runs `scripts/check-brand.mjs --self-test` and then the guard itself: the self-test proves a planted name
  fails and an ordinary word passes, and the guard proves the tree names no product of ours.
- `docs` builds the site with `mkdocs build --strict` and proves what a reader receives: the OpenMono and Inter faces
  are in `site/`, the stylesheet sets code in OpenMono, and no page names a font host. The reusable's own `docs` job only
  builds, so this repository holds the standard's full proof.
- `repo-check` calls `reusable-repository-check.yml` at `master` with `kind: plugin` and `runner: boxd-public`, so the
  organisation's repository standard runs against this checkout.
- `ci` is the one check the default branch requires. A called workflow's jobs report as `<caller> / <callee>`, so none
  of them is named exactly `ci`: `ci` is a top-level job that needs `plugin`, `pack`, `brand`, `docs` and `repo-check`.
  It runs even when they fail (`if: always()`) and fails unless every result is `success`, because GitHub counts a
  skipped required check as passed.

The concurrency group cancels a superseded pull request run but never a push to `master`.

## The `docs` workflow

`.github/workflows/docs.yml` builds the site with the pinned `docs/requirements.txt`, proves its faces, and deploys it
to GitHub Pages: `build` runs `mkdocs build --strict` and the face proof, then uploads the Pages artefact, and `deploy`
runs `actions/deploy-pages` only on `github.event_name == 'push' && github.ref == 'refs/heads/master'`, so a run by
hand from any branch builds the site and stops before the deploy. Every action is pinned to a full commit. Turning
Pages on is a repository setting.

## The `release` workflow

`.github/workflows/release.yml` calls `reusable-plugin-release.yml` at
`676c58ee37ae4d3661ffca68150f37bfe84adabc` on a `v*` tag. It checks that the tag is on `master`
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
