# CI

Every job runs on the organisation's public self-hosted runner, `boxd-public`. Actions are pinned by commit.

## The `ci` workflow

`.github/workflows/ci.yml` runs on a pull request, on a push to `master` and by hand. It has two jobs:

- `docs` builds the MkDocs site with `mkdocs build --strict`, after installing the pinned `docs/requirements.txt` in a
  virtual environment.
- `ci` needs `docs`, so a site that does not build fails the one check the default branch requires. The job runs even
  when `docs` fails (`if: always()`), and its first step fails unless `docs` succeeded, because GitHub counts a skipped
  required check as passed.

The `ci` job then:

1. Checks out the repository without credentials.
2. Installs Node 24 and the npm cache.
3. Fetches plugin-contract over HTTPS.
4. Runs `npm ci --ignore-scripts`.
5. Fails when the committed `dist/` is not the bundle the sources make.
6. Runs `npm run check`.

The docs job runs first, so the required check fails on a broken site before the slower suites start.

## The `docs` workflow

`.github/workflows/docs.yml` publishes the site to GitHub Pages on a push to `master`. It builds with the same pinned
requirements, configures Pages, uploads the site and deploys it. The deploy job carries its own guard,
`github.event_name == 'push' && github.ref == 'refs/heads/master'`, so a run by hand, from any branch, builds the site
and stops before the deploy.

## The `release` workflow

`.github/workflows/release.yml` runs on a `v*` tag. It re-runs `npm run check` on the tag, checks that the tag names the
package's version, packs the tarball, writes the conformance report and `SHA256SUMS`, checks the files against
`SHA256SUMS`, and creates the GitHub Release. Each sum names its file by bare name, so the check also passes in the
folder a person downloads. See [release](release.md).

## Locally

Run the same checks before a pull request:

```sh
npm ci --ignore-scripts
npm run bundle && git diff --exit-code -- dist/
npm run check
python3 -m venv .venv && .venv/bin/pip install -r docs/requirements.txt
.venv/bin/mkdocs build --strict
```
