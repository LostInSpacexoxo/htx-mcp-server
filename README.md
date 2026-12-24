# htx-mcp-server

Install from GitHub with Node.js 20 or later. The npm registry release is queued separately.

```sh
npm install -g github:LostInSpacexoxo/htx-mcp-server
htx-mcp-server --stdio
```

You can also start a one-off session with npx.

```sh
npx --yes github:LostInSpacexoxo/htx-mcp-server --stdio
```

This MIT-licensed MCP server exposes HTX Spot and USDT-margined linear perpetual swaps. It starts in dry-run mode. Market data, rounding, slippage estimates and order previews work without credentials. The GitHub package includes the compiled ESM CLI.

All exchange calls use the Siebly `@siebly/htx-api` SDK. Its typed Spot and Linear Swap clients construct requests, sign authenticated calls with HMAC-SHA256 for key/secret pairs, and handle HTX error responses consistently. Order submission and cancellation use the SDK methods directly, preserving its User-Agent, channel code and generated Spot client-order ID. [SDK on npm](https://www.npmjs.com/package/@siebly/htx-api) · [SDK source](https://github.com/sieblyio/htx-api)

## Run the server

```sh
htx-mcp-server
htx-mcp-server --http --host 127.0.0.1 --port 3000
```

| Option | Effect |
| --- | --- |
| `--stdio` | MCP JSON-RPC on stdin/stdout. Default when neither transport flag is set. |
| `--http` | Stateless Streamable HTTP. Send MCP requests to `POST /mcp`. |
| `--host HOST` | HTTP bind address. Default `127.0.0.1`. |
| `--port N` | HTTP port. Default `3000`. Use `0` for an OS-assigned port. |
| `--live` | Enable SDK submissions and cancellations with environment credentials. Preview remains a dry run. |
| `--max-notional-usd N` | Maximum rounded gross notional per order. Default `100`. |
| `--max-open-orders N` | Maximum combined number of open orders in the selected Spot and cross-margin swap accounts. Default `5`. |
| `--help` | Print usage. |
| `--version` | Print the package version. |

The HTTP server prints its listening address on stderr. `GET /healthz` reports process health without contacting HTX. Requests must match the bound Host and an Origin header, if present, must match the server's HTTP origin. The HTTP transport has no client authentication. Any client with network access can exercise the server's configured permissions. Use loopback for local clients. Both transports handle SIGINT and SIGTERM.

## Client setup

Install the CLI globally as shown above and make it available on the MCP client's PATH. These configurations start in dry-run mode.

**Claude Code** can register the server from the command line. The equivalent project configuration is in [claude-code.json](mcp-configs/claude-code.json).

```sh
claude mcp add --transport stdio htx -- htx-mcp-server --stdio
```

**Claude Desktop and Cursor** use the following entry in their MCP settings. [Claude Desktop config](mcp-configs/claude-desktop.json) · [Cursor config](mcp-configs/cursor.json)

```json
{
  "mcpServers": {
    "htx": { "command": "htx-mcp-server", "args": ["--stdio"] }
  }
}
```

**Codex** can forward the named environment variables from the launching process. [Codex config](mcp-configs/codex.toml)

```toml
[mcp_servers.htx]
command = "htx-mcp-server"
args = ["--stdio"]
env_vars = ["HTX_API_KEY", "HTX_API_SECRET", "HTX_ACCOUNT_ID"]
```

**OpenCode v2** reads local server commands from `mcp.servers`. [OpenCode config](mcp-configs/opencode.json) · [OpenCode MCP documentation](https://opencode.ai/docs/mcp-servers/)

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "htx": { "type": "local", "command": ["htx-mcp-server", "--stdio"] }
    }
  }
}
```

For private tools, supply `HTX_API_KEY` and `HTX_API_SECRET` in the **server process environment** using your launcher or secret manager. Desktop clients may need explicit environment forwarding. Private reads require read permission. Live writes also require trading permission. The server rejects credential fields in tool arguments and refuses to start with SDK request tracing (`HTXTRACE`) enabled.

Optionally set `HTX_ACCOUNT_ID` to a numeric Spot account ID. Otherwise the server discovers the single working Spot account with the SDK when credentials are available. If there are multiple working Spot accounts, select one explicitly. Keyless Spot previews report `null` for an unresolved account ID. Set `HTX_ACCOUNT_ID` to include the account ID in a keyless preview.

## Tools and units

Use `market: "spot"` with `BTC/USDT` or `btcusdt`, and `market: "swap"` with `BTC-USDT`. Price and quantity inputs are positive decimal **strings**. Tool results carry JSON in MCP text content. The server preserves large exchange IDs and uses decimal arithmetic for sizes, notionals and depth calculations.

| Tool | Inputs and result |
| --- | --- |
| `htx_get_ticker` | Market and symbol. Returns last, best bid and best ask in quote per base. |
| `htx_get_order_book` | Market, symbol and optional `depth` (1–100 per side, default 20). Levels are `[price, base quantity]` sorted best first. Swap sizes are converted from contracts. |
| `htx_get_candles` | Market, symbol, `interval` (1m, 5m, 15m, 30m, 1h, 4h or 1d) and `limit` (1–500). Defaults to 100 one-minute bars. Oldest first, Unix milliseconds, OHLC prices and base volume. |
| `htx_get_funding_rate` | Swap symbol. Signed funding fraction per funding period, funding time in Unix milliseconds, latest one-minute mark close and index price when available. |
| `htx_get_instrument_rules` | Market and symbol. Price tick, base quantity step, decimal places, minimum base size, minimum quote value, published size limits, trading status and base units per contract. Unavailable limits are null. |
| `htx_round_order` | Market, symbol, side, price and base quantity. Returns exchange-rounded price, base quantity and gross quote notional after instrument checks. |
| `htx_estimate_slippage` | Market, symbol, side and exactly one of `baseQty` or `quoteNotional`. Optional depth. Returns VWAP, mid, adverse slippage in basis points, levels consumed, filled amounts and unfilled remainder. |
| `htx_get_balances` | Private. Market. Spot balance buckets by currency or USDT cross-margin account balances. |
| `htx_get_positions` | Private. Empty argument object. Open USDT perpetual cross-margin positions. Exchange `volume` is in contracts. |
| `htx_get_open_orders` | Private. Market. Paginates the selected Spot or cross-margin account. Spot limit amounts are in base, swap volumes in contracts. |
| `htx_preview_order` | Limit-order fields. Returns rounded SDK arguments and gross quote notional after instrument and cap checks. |
| `htx_place_order` | Same fields as preview. Dry run by default. A confirmed live submission returns its exchange `orderId` as a decimal string. |
| `htx_cancel_order` | Market and explicit decimal-string `orderId`. Swap also requires `symbol`. A live acknowledgment means HTX accepted the cancellation request. |

## Order safeguards

- Buy limits round down to the price tick, sell limits round up, and quantities round down to the base step. A swap step is one whole contract. The server validates trading status, nonzero price and size, minimum quote value and published side-specific size bounds.
- Placement and preview accept only USD, USDT and USDC quote assets. The cap uses the rounded limit price times the rounded base quantity, treating one unit of each permitted quote as one USD. It excludes fees. Swap checks use the full contract exposure.
- Swap orders use cross margin and 1× leverage. The optional swap `offset` is `open` (default) or `close`. For example, selling with `offset: "close"` requests a long-position close in hedge mode.
- Every live placement reads both supported accounts' open orders across instruments. Both private reads must succeed and the combined count must be strictly below the cap. Admission and submission are serialized across MCP sessions in one process. Exchange visibility delays, other processes and manual trading can change the account between the check and exchange acceptance.
- A live placement always revalidates the order. The server makes one submission attempt. If the exchange acknowledgment is lost, check HTX order history before retrying. An accepted cancel can race with a fill. Verify final status with the exchange. [HTX Spot order documentation](https://huobiapi.github.io/docs/spot/v1/en/#submit-cancel-for-an-order)

### Live keyless MCP output

Captured from a real keyless stdio MCP session against live HTX public endpoints (2026-12-24):

- `htx_get_ticker` (`{"market":"spot","symbol":"BTC/USDT"}`):
  `{"market":"spot","symbol":"btcusdt","last":"47214.52","bid":"47224.32","ask":"47224.33"}`
- `htx_get_funding_rate` (`{"symbol":"BTC-USDT"}`):
  `{"symbol":"BTC-USDT","fundingRate":"-0.000009441496082586","fundingTime":"1798099200000","markPrice":"47207.1","indexPrice":"47231.8295"}`
- `htx_estimate_slippage` (`{"market":"swap","symbol":"BTC-USDT","side":"buy","baseQty":"0.05","depth":5}`):
  `mid: "47219.45", vwap: "47219.5", slippageBps: "0.010588...", levelsConsumed: 1, fullyFilled: true`
- `htx_preview_order` (`{"market":"swap","symbol":"BTC-USDT","side":"buy","price":"42486","quantity":"0.01"}`, `--max-notional-usd 5000`):

```json
{
  "mode": "dry-run",
  "market": "swap",
  "symbol": "BTC-USDT",
  "side": "buy",
  "price": "42486",
  "quantity": "0.01",
  "notional": "424.86",
  "quote": "USDT",
  "contractSize": "0.001",
  "payload": {
    "contract_code": "BTC-USDT",
    "direction": "buy",
    "offset": "open",
    "lever_rate": 1,
    "order_price_type": "limit",
    "price": "42486",
    "volume": 10
  }
}
```

## Verification

Run these checks from the source checkout.

```sh
npm ci --ignore-scripts
npm run typecheck
npm run build
npm test
npm run test:live -- --fixture
npm run verify:package
git diff --check
```

The offline suite spawns the built CLI over stdio and Streamable HTTP. It compares loopback SDK order requests on both markets with direct SDK submissions, including all headers, channel fields and the generated Spot client ID prefix. The package check rebuilds TypeScript in a temporary directory, compares the packed distribution, runs the extracted CLI, validates the manifest and client configs, and scans the tarball.

For a **keyless public HTX network probe**, run `npm run test:live` from the checkout. It opens real MCP sessions on both transports, reads Spot and Swap market data, rounds and previews orders, estimates slippage, and checks server shutdown. The fixture flag runs the same client sequence entirely on loopback.
