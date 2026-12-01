# Release

A release is a GitHub Release on a `v*` tag. The tag is cut on a `master` commit whose CI passed, by the owner; an
agent never pushes a tag on its own.

## The tag

The tag names the package's version: `v0.0.2` matches `"version": "0.0.2"` in `package.json`. The commit must carry a
current `dist/`, because the tag is what a person installs and there is no build on install.

## What the workflow publishes

`.github/workflows/release.yml` has one job, `release`, with a contents write token. It:

1. Checks out the tag and installs the tooling.
2. Runs `npm run check` again on the tag.
3. Fails when the tag and the package's version differ.
4. Writes `release/conformance.json` from `plugin-kit check`, packs the tarball and writes `SHA256SUMS`. Each sum names
   its file by bare name, `./<file>`, never `release/<file>`.
5. Checks the files against `SHA256SUMS` in `release/`.
6. Creates the GitHub Release with the tarball, the conformance report and `SHA256SUMS`.

A person who downloads the Release into one folder runs `sha256sum -c SHA256SUMS` there, and every file checks out,
because no name carries the `release/` folder.

Nothing is published to npm. The package installs as a git dependency and its `dist/` is what runs.

## After the release

A person pins the tag:

```sh
opencode plugin add github:we-the-rebel-alliance/colab-plugin#v<version>
```

The plugin loads the committed bundle, so the tag runs the code CI checked.
