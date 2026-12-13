# Twelve Data MCP developer reference

## Local connection

Run `npm start` from `app/`. Configure an MCP client for Streamable HTTP at the workspace's loopback origin followed by `/mcp`. The development server defaults to port `4182`. Use the port printed when your server starts.

```sh
codex mcp add twelve-chart --url http://127.0.0.1:4182/mcp
claude mcp add --transport http twelve-chart http://127.0.0.1:4182/mcp
gemini mcp add --transport http twelve-chart http://127.0.0.1:4182/mcp
```

A desktop client that supports stdio can launch Node with the absolute path to `chart-agent.mjs`. Set `PORT` in the subprocess environment to match the running chart instance. Snapshots and strategy runs are held in that process and are cleared when it restarts. [Codex configuration](https://learn.chatgpt.com/docs/extend/mcp?surface=cli) · [Claude Code configuration](https://code.claude.com/docs/en/mcp) · [Gemini CLI configuration](https://geminicli.com/docs/tools/mcp-server/)

```sh
codex mcp add twelve-chart --env PORT=4182 -- node '/absolute/path/to/app/chart-agent.mjs'
```

## Available tools

| Tool | Context |
| --- | --- |
| `read_visible_chart` | Reads the viewport most recently selected by a chart tab in the local instance. Includes visible OHLCV candles, studies, display settings, pattern evidence and any active measurement. |
| `read_market_sessions` | Reads session windows and observed session statistics for the connected `symbol`. |
| `read_chart_snapshot` | Accepts an `id` or an **Open saved chart** `url` copied from Twelve Analyst. The link's annotation arguments reproduce its pinned breakout evidence, price levels or candle label. Multi-timeframe comparisons retain the saved cutoff. |
| `read_strategy_run` | Accepts the `id` of a completed local screen or backtest. Returns the stored result, supporting evidence and methodology. |

The tools read retained data without consuming additional Twelve Data credits. A tool returns an error if its context is missing or expired. Read viewport context from the current chart or pass a saved link for a fixed reference. The local viewport is shared by tabs on the same server.

## Verify the endpoint

`GET /api/v1/agent-connection` reports `enabled`, `endpoint`, `transport`, `scope`, `auth` and `protocolVersions`. The client can verify the connection by listing the local gateway's four tools.

```sh
curl -s http://127.0.0.1:4182/api/v1/agent-connection

curl -s http://127.0.0.1:4182/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -H 'MCP-Protocol-Version: 2026-07-28' \
  -H 'Mcp-Method: server/discover' \
  --data '{"jsonrpc":"2.0","id":1,"method":"server/discover","params":{"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{}}}}'
```

The endpoint uses stateless Streamable HTTP with JSON responses. Revision `2026-07-28` uses per-request metadata and `server/discover`. Clients using `2025-11-25`, `2025-06-18` or `2025-03-26` negotiate their revision with `initialize` and send `notifications/initialized`. POST bodies are limited to 16 KiB and five seconds of receive time. Tool data is capped at 8 MiB of JSON before MCP encoding. [Current MCP Streamable HTTP specification](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http) · [Legacy handshake specification](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle)

## Optional shared-feed connection

Hosted browser workspaces use the [session-scoped HTTP API](AGENT-API.md). The configuration below applies to a separate shared-feed deployment.

A hosted chart process keeps MCP disabled until the operator configures `PUBLIC_MODE=1`, sets `MCP_PUBLIC_ORIGIN` to the exact HTTPS chart origin, and injects a random `MCP_BEARER_TOKEN` of at least 32 characters through the host’s secret store. Terminate TLS at the reverse proxy, forward the configured public `Host` and preserve the incoming `Origin` and `Authorization` headers. The MCP route authenticates the bearer on each request. If an Origin header is present, it must match the configured HTTPS origin. Keep the Node origin isolated behind the proxy.

Give the client the HTTPS `/mcp` URL and configure its bearer token separately. For example, you can point Codex at an environment variable that holds the token. [Codex bearer configuration](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)

```sh
codex mcp add twelve-chart \
  --url https://charts.example.com/mcp \
  --bearer-token-env-var TWELVE_MCP_TOKEN
```

Hosted connections expose `read_chart_snapshot` only. The caller supplies a saved ID or an **Open saved chart** link on the configured host. The URL is parsed to extract a snapshot reference and annotation parameters. The service reads its own in-memory store. Anyone with a hosted chart's saved link can already open that chart through the existing share flow, so treat the link as shared evidence. Loopback URLs work from clients running on this Mac. A cloud-hosted client requires its own reachable HTTPS deployment and support for the chosen authentication method.
