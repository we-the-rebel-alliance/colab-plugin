# Notebooks

A notebook is an nbformat 4 `.ipynb` file, local or remote. The plugin reads and edits it without running anything, and
treats its text, outputs and filenames as untrusted data.

## Find a notebook

`find` looks in one of three places, named by `where`:

- `workspace`, by a glob such as `analysis/**/*.ipynb` in `pattern`;
- `drive`, by a name query in `pattern`, for the files the plugin may see;
- `gcs`, under the `gs://bucket/prefix` in `prefix`.

```json
{ "where": "workspace", "pattern": "analysis/**/*.ipynb" }
```

The answer lists each notebook's path, source, name and modified time. A path outside the project is refused unless it
is inside an allowed root (`allowedRoots`).

## Read a notebook

`notebook` takes a notebook reference (`path`, `drive`, `gcs` or `run`) and answers the cells, their outputs
summarised, the kernel and the file's current hash. Read before you write: the hash is what an edit is bound to.

Remote notebooks keep their own identity: a Drive file id or a `gs://` URI. Local notebooks are read from the project.

## Edit a local notebook

`edit` applies an ordered operation list to one local notebook, all or nothing:

| Operation | Does |
|---|---|
| `create` | Creates an absent file; it must be the first operation. |
| `insert` | Inserts a cell at an index, after a cell id, or before one. |
| `replace` | Replaces one cell's source. |
| `delete` | Removes one cell. |
| `move` | Moves one cell to a new index. |
| `clearOutputs` | Clears the outputs of the selected cells. |
| `setMetadata` | Sets notebook or cell metadata. |

Every edit except a first `create` needs `ifHash`, the hash from the latest `notebook` read. The file is written to a
temporary file and renamed, so a failed edit leaves the notebook unchanged. A file that changed since the read is
refused with `NOTEBOOK_CHANGED`: read it again, then edit.

A write needs a `write` account and the plugin's `access` level to allow it. `all` (the default) runs it unless a
user rule or `effect: "deny"` stops it; `ask-changes` asks first, and `read-only` refuses it.

## Push and pull a notebook

A local notebook reaches Drive through a plan: `plan_write` with `action: "drive.create"` creates a file,
`drive.update` pushes a new revision, and `plan_delete` with `drive.trash` moves one to the bin. Each preview names the
file and the outputs policy (`strip` or `keep`).

`download` brings a Drive notebook or a GCS object into the project, by default under `.colab/files`. It never
overwrites an existing path unless the call says `overwrite: true`.
