# Release

A release is a GitHub Release on a `v*` tag. The tag is cut on a `master` commit whose CI passed, by the owner; an
agent never pushes a tag on its own.

## The tag

The tag names the package's version: `v0.0.7` matches `"version": "0.0.7"` in `package.json`. The commit must carry a
current `dist/`, because the tag is what a person installs and there is no build on install.

## What the workflow publishes

`.github/workflows/release.yml` calls the organisation's `reusable-plugin-release.yml`, pinned to the commit reviewed
for the org standard, `df619fa03ec7fcd69cf0c415170edc204c6418b9`. Its `build` job:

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
opencode plugin add github:we-the-rebel-alliance/colab-plugin#v<version>
```

The plugin loads the committed bundle, so the tag runs the code CI checked.
