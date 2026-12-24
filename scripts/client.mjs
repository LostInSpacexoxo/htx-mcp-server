import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
// Explicit environment keeps keyless runs separate from the caller's trading accounts.
export async function connect(
  mode,
  { args = [], env = {}, command = process.execPath, prefix = [cli] } = {},
) {
  const client = new Client({ name: 'htx-mcp-check', version: '0.1.0' });
  let child, exited, transport, url;
  try {
    if (mode === 'stdio') {
      transport = new StdioClientTransport({
        command,
        args: [...prefix, '--stdio', ...args],
        env,
        stderr: 'pipe',
      });
    } else {
      child = spawn(command, [...prefix, '--http', '--port', '0', ...args], {
        env: { PATH: process.env.PATH, ...env },
        stdio: ['ignore', 'ignore', 'pipe'],
      });
      exited = once(child, 'exit');
      const lines = createInterface({ input: child.stderr });
      const timeout = AbortSignal.timeout(15000);
      try {
        const [line] = await Promise.race([
          once(lines, 'line', { signal: timeout }),
          exited.then(() => {
            throw new Error('Server exited before listening');
          }),
        ]);
        const match = /^Listening on (http:\/\/127\.0\.0\.1:\d+\/mcp)$/.exec(line);
        if (!match) throw new Error('Unexpected HTTP startup message');
        url = new URL(match[1]);
      } finally {
        lines.close();
      }
      transport = new StreamableHTTPClientTransport(url);
    }
    await client.connect(transport);
    // The pinned SDK owns the stdio child and exposes only its PID publicly.
    // Observe its exit to distinguish clean EOF from the SDK's SIGKILL fallback.
    if (!child) exited = once(transport._process, 'exit');
  } catch (e) {
    child?.kill('SIGTERM');
    await transport?.close().catch(() => {});
    throw e;
  }
  return {
    client,
    url,
    transport,
    async close(signal = 'SIGTERM') {
      await client.close();
      if (child) {
        child.kill(signal);
      }
      const [code] = await Promise.race([exited, delay(5000, [], { ref: false })]);
      if (code !== 0) {
        child?.kill('SIGKILL');
        throw new Error(mode + ' server shutdown failed');
      }
    },
  };
}
export async function call(client, name, args) {
  const result = await client.callTool({ name, arguments: args });
  return {
    failed: !!result.isError,
    value: result.isError ? result.content[0].text : JSON.parse(result.content[0].text),
  };
}
