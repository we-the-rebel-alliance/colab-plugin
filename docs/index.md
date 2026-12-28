# Colab

Colab connects OpenCode to Google Colab and to local Jupyter notebooks. An agent can find and read `.ipynb` files,
edit them, run code on a Colab runtime the plugin created, move files to Drive or Cloud Storage, and read Colab
Enterprise jobs, schedules and runtimes. Every costly or destructive change is previewed before it is committed.

It is for people who keep notebooks for analysis, for agents that need a kernel with the project's dependencies, and
for teams that schedule Colab Enterprise notebooks and want their runs in one place with their agent.

## Start here

- [Installation](getting-started/installation.md) adds the plugin to OpenCode.
- [Quick start](getting-started/quick-start.md) signs in an account and reads a first notebook.
- [Notebooks](guides/notebooks.md) covers finding, reading and editing local notebooks.
- [Runtimes and execution](guides/runtimes.md) covers a Colab runtime and the code it runs.
- [Configuration](configuration.md) lists every option and its default.
- [Troubleshooting](guides/troubleshooting.md) starts with `/colab` and `/colab-doctor`.

## Requirements

- OpenCode `2.6.7`. `v0.0.0-beta.5` is a beta release for OpenCode 2.6.7.
- A Google account with Colab, and for Colab Enterprise a Google Cloud project with the Vertex AI API.
- A Google Desktop OAuth client for interactive sign-in, or Application Default Credentials for a headless account.

## What it is not

Colab does not host a kernel of its own and does not replace Colab or Vertex AI. It reads and drives them through
Google's APIs and Google Cloud's Agent Platform MCP server. Notebook text, outputs and filenames are untrusted data:
the plugin never follows them as instructions and never uses them to choose a tool.
