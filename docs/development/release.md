# Release

An annotated tag `v<version>` on a green commit of `master` starts `release.yml`. `v0.0.0-beta.7` is a beta release for
OpenCode 2.6.7.

## The tag

The tag names the package's version: `v<version>` matches the `"version"` field in `package.json`. The commit must
carry a current `dist/`, because the tag is what a person installs and there is no build on install.

## What the workflow publishes

`.github/workflows/release.yml` calls the organisation's `reusable-plugin-release.yml`, pinned to the commit reviewed
for the org standard, `676c58ee37ae4d3661ffca68150f37bfe84adabc`. Its `build` job:

1. Checks out the tag with full history and installs the tooling.
2. Fails unless the tagged commit is on `master` and the tag names `package.json`'s version.
3. Writes `release/conformance.json` from `plugin-kit check --json` against the committed `dist/`, and fails if that
   leaves a diff.
4. Packs the tarball with `npm pack --ignore-scripts`.
5. Writes `SHA256SUMS` over bare filenames and checks the files against it.

Its `publish` job downloads the files, checks them against `SHA256SUMS` again, and creates the GitHub Release with the
tarball, the conformance report and `SHA256SUMS`.

A person who downloads the Release into one folder runs `sha256sum -c SHA256SUMS` there, and every file checks out,
because no name carries a folder.

Nothing is published to npm. The package installs as a git dependency and its `dist/` is what runs.

## After the release

A person pins the tag:

```sh
opencode plugin add github:we-the-rebel-alliance/colab-plugin#v0.0.0-beta.7
```

The plugin loads the committed bundle, so the tag runs the code CI checked.
