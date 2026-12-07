# opencode-obleth-provider

An [opencode](https://opencode.ai) server plugin that discovers the models in an
[obleth](https://www.obleth.com) gateway registry and registers them as an
opencode provider. There is no static model list to maintain.

opencode's built-in discovery plugins cover Ollama, LM Studio and vLLM. obleth's
`/v1/models` is hardcoded `owned_by: "obleth"` and carries `context_window` /
`supports_*` instead of vLLM's `owned_by: "vllm"` / `max_model_len`, so the
vLLM discovery filter matches nothing. This plugin reads the registry directly
and registers what it finds.

## What it does

1. On plugin load, `GET {baseURL}/models`.
2. Keeps chat models only (`model_type`/`mode` == `chat`), skips variants.
3. Registers a provider `@opencode/ai/providers/openai-compatible` with
   `baseURL` as given and the API key, with one model per registry entry:
   `tools` ← `supports_function_calling`, image input ← `supports_vision`,
   `context` ← `context_window` (fallback `max_input_tokens`, then
   `defaultContext`).
4. Always adds the static `auto` routing model. obleth serves it by name but
   hides it from `/v1/models` (`listed: false`), so discovery alone would drop
   it. Disable with `includeHiddenAuto: false`.
5. No standing timer. Refreshes only on (a) plugin load, (b) new sessions
   (`session.created` events, throttled to at most one fetch per
   `minRefreshSeconds`, default 300; the floor is 300 even if set lower), and
   (c) an explicit `obleth-refresh` command, which always fetches. There is no
   way to observe registry changes without fetching, so this is as close to
   change-driven as HTTP allows. If a fetch fails, keeps the last good
   registry; if it fails at startup, the provider is not registered and
   opencode starts normally (plugin error is logged).

## Install

From a git remote (once one is set up for this repo):

```bash
opencode plugin add git+ssh://git@<host>/<you>/opencode-obleth-provider.git
```

Or configure it directly, which also lets you pass options:

```jsonc
// opencode.json(c)
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "git+ssh://git@<host>/<you>/opencode-obleth-provider.git",
      "options": {
        "baseURL": "https://your-gateway.example.com/v1",
        "apiKey": "sk-..."
      }
    }
  ]
}
```

For local development, use the checkout path instead of a URL:

```jsonc
{
  "plugins": [
    {
      "package": "/path/to/opencode-obleth-provider",
      "options": { "baseURL": "https://your-gateway.example.com/v1" }
    }
  ]
}
```

Instead of `options`, export `OBLETH_BASE_URL` and `OBLETH_API_KEY` and omit
`options` entirely; the plugin reads them as fallbacks. Explicit env
references like `{env:VAR}` are not expanded inside plugin options; do not
commit keys into the config file. For a server (not a desktop app), the
environment of the opencode process is what counts.

Once installed, `/obleth-refresh` in a session forces an immediate registry
fetch. New sessions refresh automatically subject to `minRefreshSeconds`.

### Options

| Option | Default | Purpose |
| --- | --- | --- |
| `baseURL` | `$OBLETH_BASE_URL` | Gateway `/v1` root, required |
| `apiKey` | `$OBLETH_API_KEY` | Sent as `Authorization: Bearer` |
| `providerID` | `obleth` | Provider ID; models appear as `obleth/<id>` |
| `providerName` | `obleth` | Display name |
| `package` | `@opencode/ai/providers/openai-compatible` | Runtime provider package |
| `minRefreshSeconds` | `300` (floor 300, cannot go lower) | Minimum interval between automatic registry fetches; explicit `obleth-refresh` ignores it |
| `defaultContext` | `131072` | Context limit when the registry reports none |
| `includeHiddenAuto` | `true` | Add the static `auto` routing model |
| `autoContext` / `autoOutput` | `262144` / `262143` | Limits for `auto` |

## Notes

- `limit.output` is reported as `context - 1` for every model because the
  registry does not report max output tokens. Override per model with a regular
  `providers.<id>.models.<id>` config entry if needed.
- `model_type`/`mode` other than `chat` and variant entries are skipped; only
  chat models are offered for sessions anyway.
- Tested with opencode 2.4.3 against a production obleth registry.
- Deployments that disable opencode plugins (managed or site-controlled
  installs) should inline the equivalent discovery in their managed
  configuration instead of loading this plugin.
