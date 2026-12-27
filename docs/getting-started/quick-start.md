# Quick start

1. Install the plugin and start OpenCode:

   ```sh
   opencode plugin add github:we-the-rebel-alliance/colab-plugin#v0.0.0-beta.1
   opencode
   ```

2. Run `/connect` and choose Colab, then the alias's Google integration. Run `/colab` to see the account state.

3. Ask the agent to find a notebook:

   ```text
   Find my notebooks under analysis/ and read the newest one.
   ```

   The agent calls `find` for the glob and `notebook` for the cells, the outputs, the kernel and the current hash.

4. Ask for a change and read the preview before it commits:

   ```text
   Add a cell that imports pandas at the top of analysis/clean.ipynb.
   ```

   `edit` applies an operation list to a local notebook and needs the hash from the latest read, so a file that
   changed meanwhile is refused and nothing is written.

5. Ask the agent to run a cell:

   ```text
   Run that notebook's first three cells.
   ```

   `run` starts or reuses a Colab runtime the plugin created and executes over its Jupyter kernel. `/colab-cleanup`
   reports what costs money and shows the runtimes `plan_cleanup` would release; it releases nothing itself.

## What to read next

- [Notebooks](../guides/notebooks.md) for selectors, hashes and atomic edits.
- [Runtimes and execution](../guides/runtimes.md) for specs, the runtime cap and idle release.
- [Files and storage](../guides/files.md) to move files to Drive or Cloud Storage.
- [Troubleshooting](../guides/troubleshooting.md) when a step does not start.
