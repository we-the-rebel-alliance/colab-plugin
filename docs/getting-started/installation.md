# Installation

## Requirements

- OpenCode `2.6.7`. `v0.0.0-beta.3` is a beta release for OpenCode 2.6.7.
- Node.js 24 for the plugin host; the plugin itself has no runtime dependency.
- A Google account with Colab. For Colab Enterprise, a Google Cloud project with the Vertex AI API and the permissions
  the account needs.
- An OAuth Desktop client id and secret for interactive sign-in, or Application Default Credentials for a headless
  account.

## Install the plugin

```sh
opencode plugin add github:we-the-rebel-alliance/colab-plugin#v0.0.0-beta.3
```

The committed bundle in `dist/` is what the plugin loads, so there is no build and no install script.

## Sign in

1. Add the aliases you want to `opencode.json`:

   ```json
   {
     "plugins": [
       {
         "package": "github:we-the-rebel-alliance/colab-plugin#v0.0.0-beta.3",
         "options": { "accounts": { "work": {}, "personal": {} } }
       }
     ]
   }
   ```

2. In a terminal on the machine where OpenCode runs, run `opencode mcp auth colab-work` (or `opencode mcp auth colab`
   for `default`). OpenCode's app does not list this sign-in because the server works without one. Paste the OAuth
   Desktop client id and secret, or set `oauthClient` in the alias's profile or in the plugin's options.
3. Choose Read-only or Read and write. The form lists every scope it requests before Google's own consent screen.
4. Run `/colab` for the account states and the plugin's cost.

A profile can be empty (`{}`). Its fields are in [accounts](../accounts.md); the options are in
[configuration](../configuration.md).

## A headless account

An account with `mode: "adc"` uses Application Default Credentials, and one with `mode: "token"` reads a token from the
environment variable named by `tokenEnv`. Neither has an OpenCode sign-in and neither uses `opencode mcp auth`.
Set `allowAdcInHost` to use ADC inside the OpenCode host.

## Next

Continue with the [quick start](quick-start.md).
