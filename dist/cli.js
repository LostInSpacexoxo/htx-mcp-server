#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { config, version } from './config.js';
import { ToolError } from './decimal.js';
import { listen } from './http.js';
import { Trading } from './orders.js';
import { makeServer } from './server.js';
const help = `htx-mcp-server [--stdio | --http] [options]

  --stdio                  MCP over stdin/stdout (default)
  --http                   Streamable HTTP at /mcp, health at /healthz
  --host HOST              HTTP bind address (default 127.0.0.1)
  --port N                 HTTP port (default 3000)
  --live                   Enable placement and cancellation with environment keys
  --max-notional-usd N     Maximum rounded USD/USDT/USDC order notional (default 100)
  --max-open-orders N      Maximum open orders (default 5)
  --help                   Show usage
  --version                Show version`;
async function main() {
    const cfg = config(process.argv.slice(2));
    if (cfg.help || cfg.version) {
        console.log(cfg.help ? help : version);
        return;
    }
    const trading = new Trading(cfg);
    let close;
    if (cfg.http)
        close = await listen(cfg, trading);
    else {
        const server = makeServer(trading);
        await server.connect(new StdioServerTransport());
        close = () => server.close();
        process.stdin.once('end', () => void stop());
    }
    let stopping = false;
    async function stop() {
        if (stopping)
            return;
        stopping = true;
        await close();
        process.stdin.pause();
    }
    process.once('SIGINT', () => void stop());
    process.once('SIGTERM', () => void stop());
}
main().catch((e) => {
    console.error(e instanceof ToolError ? e.message : 'Server startup failed.');
    process.exitCode = 1;
});
