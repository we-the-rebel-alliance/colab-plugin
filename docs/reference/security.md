# Security

## What leaves the machine

Only the calls the person's method makes: Colab and Vertex API requests, Drive and Cloud Storage requests, and the
runtime's own Jupyter HTTP and WebSocket connections. Sign-in and refresh go to Google's OAuth endpoints. Nothing is
sent to the plugin's authors or to any other app.

## Scopes

- A consumer account requests `colaboratory` for write profiles and `colaboratory.readonly` for read profiles. The
  Colab API also needs the user's own OAuth client; set `oauthClient` per account or plugin.
- An Enterprise account requests `cloud-platform` and a Drive/GCS scope. Enterprise has no narrower read-only scope; a
  `read` profile refuses changes in the plugin even when the token could write.
- The exact scope list is shown in the sign-in form before Google's consent screen. After connection only the scopes
  Google confirmed are shown and checked locally before any request; a refresh naming another account or carrying an
  ID token whose claims fail validation is refused.

## Redaction

No token, refresh token, client secret, runtime URL or notebook text enters an error, status, a log or a bus event.
Status reasons are redacted and cut to 160 characters. An event whose text is secret-shaped is refused with reason
`secret`; instruction-shaped text from someone else may be refused too.

## Permission

The contract's `register` asserts `<name>.<method>` on `<alias>:<operation>` once per call, for every door. Defaults
are allow-by-default under `options.access: "all"`: every non-denied method runs without a forced prompt, while a
person's OpenCode `ask` or `deny` rules and a method's `effect: "deny"` always apply. `ask-changes` asks before every
mutating call (including a `commits` method) with `metadata: { required: true, input }` and no saved answer; `read-only`
refuses every mutating call even with a host-signed grant. The `write` and `run` commits declare `effect: "ask"` and
are spend actions. A host-signed action grant confirms a non-local commit over RPC. On stock OpenCode a paid consumer
`runtime.create` or `run` carries the contract's unknown-price bound (`runtime-hours` or `seconds`), never
`usd_micros: 0`; under `ask-changes` or a user ask rule its commit asks freshly with
`metadata: { required: true, input }` and no saved answer before dispatch, while the default `all` runs changes by
default. Every configured option ceiling still refuses over-limit work. A hosted or signed-grant path stays strictly
USD-bounded and refuses a paid consumer commit before any provider dispatch without a published rate and enforceable
USD ceiling, while free-tier and preview paths stay usable. Enterprise spend plans show numeric exact-microdollar bounds
from an explicitly unverified bundled price table, with no fabricated source or retrieval date, and revalidate them
against the current ceiling and account region before dispatch.

## Plan and commit

A change with a cost or a destructive effect is previewed by `plan_write` or `plan_delete`, which writes nothing and
names the exact target and effects. The person sees the preview; `write` or `delete` commits only `{ planId }`, reads
the plan the register kept, and re-checks the target. `register` keeps each preview and its result locally in
`opencode/plugin-data/colab/execution.sqlite` under `$XDG_DATA_HOME` (otherwise `~/.local/share`), readable only by
that person's account. It holds the whole preview (and whatever the question shortens) and no sign-in token or key: for
`edit`, the planned cell operations and their source text; for `run`, `job.create` and `schedule.create`, up to 200
lines of secret-screened code across up to 20 cells plus up to 40 flagged lines (and the full inline `code` for an
inline `run`); and for a completed `run`, the returned cell outputs (`stdout`, `stderr`, `result`, `error` and output
paths). A plan can be committed for 15 minutes, including after a restart, and still passes the permission gate. A preview's content
is deleted when its commit ends, or at the next preview, start or late commit after its 15 minutes if nobody commits it; its ids and
times and the answer of a successful commit stay for at least seven days, and a commit with an unknown outcome stays on
record without the content, so nothing is sent twice. Runtime release is never performed by `/colab-cleanup` (it reports
only), and the background automation is off by default: it releases only after the person explicitly sets `automation`
to `auto` or `on`. A download binds the source revision and the exact existing target bytes; an upload writes the same
bytes whose hash the plan bound.

## Files

Local reads and writes resolve inside the project or an allowed root; a symlink that escapes is refused. Writes are a
temporary file plus a rename. A download never overwrites an existing path unless the call says so.

## Local files and the host's edit permission

A local notebook write is gated by the contract's `colab.edit` action (or `colab.upload`/`colab.download` for the
transfer methods) and by the plugin's path rules: the target must resolve inside the project or an allowed root, a
symbolic link that escapes is refused, and an existing file needs its current hash or `overwrite`. The plugin does not
assert OpenCode's generic `edit` permission separately; the contract's register is the one permission door.
