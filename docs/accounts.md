# Accounts

Every account is an Agent Platform MCP server: `colab` for `default`, `colab-<alias>` for any other alias, with the
plugin's Google sign-in on the integration OpenCode gives the server. An alias matches `^[a-z][a-z0-9]{0,31}$`. Every
method that takes an account is declared `accounts: "optional"`; with more than one alias and none named, the call is
`ACCOUNT_REQUIRED` and the next step lists the aliases.

## Profiles

`options.accounts` is a map of alias to profile. Every field is optional, so `{}` is a valid profile.

<!-- generated:accounts -->
Accounts are held by the **mcp** mechanism: the vendor's MCP server holds them.

| Field | Type | Required |
|---|---|---|
| `backend` | `colab` \| `enterprise` | no |
| `mode` | `interactive` \| `adc` \| `token` \| `broker` | no |
| `access` | `read` \| `write` | no |
| `drive` | boolean | no |
| `project` | string | no |
| `region` | string | no |
| `outputBucket` | string | no |
| `serviceAccount` | string | no |
| `runAsUser` | boolean | no |
| `oauthClient` | string | no |
| `scopes` | array | no |
| `tokenEnv` | string | no |
| `impersonate` | string | no |
| `budget` | object | no |
<!-- /generated:accounts -->

## Sign in

1. Add the aliases to `options.accounts`.
2. Run `opencode mcp auth <server>` (`colab` for `default`, `colab-<alias>` for another alias) in a terminal on the
   machine where OpenCode runs, and paste a Google Desktop OAuth client ID and secret (or set `oauthClient` in the
   profile or the plugin options). OpenCode's app does not list this sign-in because the server works without one.
3. Choose Read-only or Read and write. The form lists every scope it requests before Google's own consent screen.
   After connection, `probe` reports only the scopes Google confirmed and the verified account; a strict subset is shown
   and enforced, and a refresh that names another account is refused with `ACCOUNT_MISMATCH`; a supplied ID token whose
   claims fail validation is refused rather than ignored.

A `read` profile refuses every change on that account even if the sign-in holds a write scope. A `write` profile follows
the plugin's `access` level.

Headless accounts use `mode: "adc"` (Enterprise; application default credentials) or `mode: "token"` (a token in the
environment variable named by `tokenEnv`), and hosted consumer accounts can use `mode: "broker"` (short-lived tokens from
the host connector-token broker). They have no MCP sign-in and no method, so they keep the plugin's own
reads, including the Enterprise reads an interactive account passes through to the server.

## The Enterprise reads

Google Cloud's Agent Platform MCP server (`https://aiplatform.googleapis.com/mcp/notebook`) serves an interactive
account's Enterprise jobs, schedules, runtime templates and runtimes. Its tools are the manifest's `mcp:` rows:
`mcp:notebook_execution_list_jobs`, `mcp:notebook_execution_get_job`, `mcp:list_notebook_execution_schedules`,
`mcp:get_notebook_execution_schedule`, `mcp:colab_enterprise_list_notebook_runtime_templates`,
`mcp:colab_enterprise_list_notebook_runtimes`, `mcp:colab_enterprise_get_notebook_runtime` and `mcp:get_operation`. The
plugin's own copies of those reads refuse with `UNAVAILABLE` and name the tool. The plugin's plans, cost view and
sources keep their reads because the server offers no preview, cost or cursor, and its create, update and delete
methods stay the plugin's plan-then-commit.

## Choosing an account in a call

```json
{ "account": "work", "notebook": { "path": "analysis.ipynb" } }
```

With one alias, omit `account`. With several, name it. `status` lists every alias with `ready`, `needs_sign_in` or
`error`; `accounts_list` lists every configured alias with its server, backend, mode, non-secret connection details and
`active` state without mutating active credentials; `probe` names the signed-in owner without reading content.
Revoking or disconnecting one alias clears only that alias's cached credentials without affecting any other alias.
