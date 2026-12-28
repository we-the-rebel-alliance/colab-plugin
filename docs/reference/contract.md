# Contract

What this repository is for, and where its concerns end. The README carries the same five lines; this page says them
in full.

## For

Colab gives an OpenCode agent Google Colab and local Jupyter notebooks: it finds and reads `.ipynb` files, edits them
atomically, runs code on a Colab runtime the plugin created, moves files to Drive or Cloud Storage, and reads Colab
Enterprise jobs, schedules and runtimes. It is for people who keep notebooks for analysis, for agents that need a
kernel with the project's dependencies, and for teams that schedule Colab Enterprise notebooks and want their runs
beside their agent.

## Not for

It is not an OpenCode host, a notebook service or runtime, or the plugin contract. `plugin-contract` holds the contract
this repository consumes, and OpenCode and Google's Colab and Vertex AI hold the host and the services. It does not
hold credentials: OpenCode keeps the sign-in for each account alias.

## Publishes

Each release is a GitHub Release on the `v<version>` tag, which names `package.json`'s version. It carries:

- the packed `@we-the-rebel-alliance/colab-plugin` tarball: the committed `dist/index.js` bundle, the skills and the
  assets, with its plugin manifest at capabilities version 2, targeting the OpenCode beta release 2.6.7 (other releases
  start and report untested status);
- `conformance.json`, the contract's conformance report from `plugin-kit check`;
- `SHA256SUMS`, the digest of each file above.

Nothing is published to npm. A person installs the tag as
`github:we-the-rebel-alliance/colab-plugin#v<version>`.

## Consumes

- `@we-the-rebel-alliance/plugin-contract` `v0.0.0-beta.7`, at commit `3a916c63e9f3696ad9be5793f2ce54d6eda71444`, as a development dependency for the manifest, the register
  and the conformance suite.
- Google's Colab API `v1` and `v1beta`, Drive API `v3`, Cloud Storage JSON API `v1` and Vertex AI API `v1`, and Google
  Cloud's Agent Platform MCP notebook server at `https://aiplatform.googleapis.com/mcp/notebook`. These are remote
  services, reached at their published versions rather than pinned in this repository.
- OpenCode's public plugin API, targeting the beta release 2.6.7 with the tested list empty and other releases
  starting with untested status, as the host the bundle runs in.

## Run by

The OpenCode hosts that install it: a hosted OpenCode and a person's own OpenCode. A host pins a `v<version>` tag, and
`deploy` does not run this repository.
