# Files and storage

Files move between the project, a Colab runtime, Drive and Cloud Storage. Every path is resolved inside the project or
an allowed root, and a symbolic link that escapes is refused.

## On a runtime

`files` lists the files on a runtime the plugin created, `/content` by default, and marks the ones outside `keep`.

`upload` sends a workspace file or folder to a runtime the plugin created. It refuses a secret-shaped file by name or by
content: an env file, a key or a credential. A flagged file is refused with `UPLOAD_SECRET_REFUSED`, and the person may
set `allowSecretUpload` to allow it. A folder is all or nothing: every file is screened before any is written.

`download` brings a runtime file into the project, by default under `.colab/files`. Pass `runtime` and `path` together
for a runtime file, `drive` for a Drive notebook, or `gcs` for an object. `overwrite: true` replaces an existing path;
without it, an existing path is refused with `FILE_EXISTS`.

## Sizes

- `maxUploadBytes` (default 512 MiB) caps one upload.
- `maxDownloadBytes` (default 2 GiB) caps one download, a Drive pull, job output or a GCS object.
- `maxOutputBytesPerCell` (default 1 MiB) caps one cell's captured output; the rest is cut and flagged.

A file over the cap is refused with `FILE_TOO_LARGE`; raising `maxDownloadBytes` also raises the cap on a local notebook
read.

## Drive

A local notebook reaches Drive through a plan, so the preview names the file and the outputs policy before anything is
written:

- `drive.create` creates a file, optionally in a folder and with a name;
- `drive.update` pushes a new revision, optionally stripping or keeping the outputs;
- `drive.trash` moves a file to the bin.

The sync record holds the base revision. If Drive's head revision differs from it, the plan is refused with
`DRIVE_CONFLICT`: pull to another path, merge, then plan again. A pull that would overwrite local edits that were not
pushed is refused with `LOCAL_CHANGED`.

## Where the plugin writes

`workDir` (default `.colab`) holds run output, pulled files and the local ledger. `allowedRoots` (default none) names
absolute folders outside the project that local notebook and download paths may use. The ledger keeps run, runtime and
job records for `ledgerDays` (default 90) and never holds cell text, tokens or runtime URLs.
