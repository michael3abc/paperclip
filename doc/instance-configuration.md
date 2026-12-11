# Instance configuration switches

Environment switches and startup configuration that are not part of everyday local development.

## Task browser companion

Set both `PAPERCLIP_TASK_BROWSER_URL` (an HTTP(S) origin, without path, credentials,
query or fragment) and `PAPERCLIP_TASK_BROWSER_TOKEN_FILE` (a server-readable file
containing the companion's Paperclip-role bearer token). No host, port or token
path is assumed. Neither set disables the feature; setting just one is a startup
configuration error. The token file supports the existing home-aware path syntax,
is read asynchronously once on first use (maximum 4096 bytes), and stays private
to the server. Replace the server process to load a rotated token. Invalid or
unreadable files produce 503; upstream failures/invalid payloads produce 502.
Requests and upstream WS handshakes have a ten-second deadline. Opening Linux
Chrome allows 45 seconds for cold startup. Requests never follow redirects or
retry mutations.

The companion implements HOM-1057's `/v1/sessions`, session control/delete/VNC,
and `/v1/novnc/` APIs. Session list reads return a JSON array. Set
`PAPERCLIP_TASK_BROWSER_PERSONAL_PROFILE` to a named profile matching
`^[a-z0-9-]{1,40}$` to offer **Linux Chrome** in the task and Agent Chat resource
menu. The name is deployment-specific and a malformed value prevents startup.
Leave it unset to retain only the agent-created browser workflow. The companion
must support Paperclip-role consent opens and company/profile session filters.
It owns input filtering, browser processes and session cleanup. Existing Paperclip HTTPS/WSS
carries viewing and input; no separate public viewer endpoint is required.

HOM-1197 adds `PAPERCLIP_TASK_BROWSER_POLICY_TOKEN_FILE`, the home-aware path
to a distinct owner-only regular bearer token file (0600) shared with the
companion. Set it on the Paperclip process at release cutover. When the
companion's `agentPolicySource` is `host`, it uses its existing host settings.
After confirming the new endpoint, set `paperclipOrigin` to the local
Paperclip HTTP origin and `agentPolicySource` to `paperclip` in the companion's
0600 `agent-profiles.json`. The companion reads the file on each named open.
The reverse `GET /api/internal/task-browser/profile-policy` requires the token
and the `issueId`, `companyId`, and `actor` query parameters. An agent request
also requires a signed active run tied to that task and its current agent.
The response contains only `{profiles}`. `null` delegates to the companion's
host defaults and `[]` permits temporary sessions only. Missing or failed
policy reads refuse named opens. To revert, set `agentPolicySource` to `host`.
See `docs/api/issues.md` and `docs/agents/ui-features.md` for the human-only API
and viewer behavior.

HOM-1219 lets the companion select the singleton `tiny11` consent profile through
`GET /v1/profiles/personal`. Its `backend` and display label drive the entry in
Paperclip. An older response with missing backend metadata uses Linux defaults.
The companion and Tiny11 gateway own readiness and exclusive access. An offline
Tiny11 open returns 503 without launching a Linux browser.

## Internal Connection Token Brokers

Paperclip Cloud connector identities support `development`, `test`, `staging`,
and `production`. To enroll a self-hosted instance against the test broker, set
`PAPERCLIP_CLOUD_CONNECTOR_BASE_URL=https://test.paperclip.app`; its environment
is inferred as `test`. Managed instances also receive
`PAPERCLIP_CLOUD_CONNECTOR_ENVIRONMENT=test`. Standard Cloud broker hosts reject
identities for another environment, and enrollment keys remain local to the
selected broker.

Connection token exchanges carry a resolved parent credential, so their URLs
are public-only by default even in local/private deployments. To intentionally
use an internal broker, configure an exact hostname allowlist:

```sh
PAPERCLIP_TOKEN_BROKER_ALLOWED_HOSTS=broker.internal.example,10.0.0.42
```

Entries are comma- or whitespace-separated exact hostnames (no wildcards). The
host configured by `PAPERCLIP_PAGES_API_URL` is included automatically. Every
broker hostname is resolved once and the request is pinned to the approved
address; IPv4 and IPv6 link-local destinations remain denied even when their
host is allowlisted.

## HTTP Adapter Private Endpoints

HTTP adapters can call public HTTP(S) endpoints by default. Requests use the
same DNS-pinning guard as remote connections, do not follow redirects, and
reject loopback, RFC1918/private, and link-local or cloud-metadata destinations.

Server owners can opt a trusted private service in with a comma-separated list
of exact origins:

```sh
PAPERCLIP_HTTP_ADAPTER_PRIVATE_ENDPOINT_ALLOWLIST=http://hooks.internal.example:8080,https://10.0.0.42
```

Each entry must contain only a scheme, hostname, and optional port. Paths,
credentials, query strings, fragments, and wildcards are ignored. Matching is
by exact normalized origin, so allowing one port does not allow another.
Link-local destinations remain denied even when explicitly listed.

## Company Deletion Toggle

Company deletion is intended as a dev/debug capability and can be disabled at runtime:

```sh
PAPERCLIP_ENABLE_COMPANY_DELETION=false
```

Default behavior:

- `local_trusted`: enabled
- `authenticated`: disabled

## Cloud startup configuration

Cloud stores nonsecret startup choices in a private PostgreSQL singleton.
Bootstrap connection credentials stay in the supplied environment. A bounded
one-time config-file seed preserves existing choices, then later starts use the
database without loading home `.env` files or repairing worktree config. See
[Cloud runtime configuration](cloud-runtime-configuration.md) for field ownership,
secret handling, initialization order and migration interfaces.
