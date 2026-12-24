import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));

test('CLI rejects invalid limits, mixed transports and SDK tracing', () => {
  for (const args of [
    ['--max-notional-usd', '-1'],
    ['--max-open-orders', '1.5'],
    ['--stdio', '--http'],
    ['--http', '--port', '65536'],
    ['--host', '127.0.0.1'],
    ['--api-key', 'unused'],
  ]) {
    const run = spawnSync(process.execPath, [cli, ...args], { env: {}, encoding: 'utf8' });
    assert.equal(run.status, 1);
    assert.equal(run.stdout, '');
    assert.doesNotMatch(run.stderr, /unused/);
  }
  const trace = spawnSync(process.execPath, [cli], { env: { HTXTRACE: '1' }, encoding: 'utf8' });
  assert.equal(trace.status, 1);
  assert.match(trace.stderr, /Disable HTXTRACE/);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  test('default stdio exits cleanly on ' + signal + ' with stdin still open', async () => {
    const transport = new StdioClientTransport({ command: process.execPath, args: [cli], env: {} });
    const client = new Client({ name: 'shutdown-test', version: '0.1.0' });
    await client.connect(transport);
    try {
      const exited = once(transport._process, 'exit');
      process.kill(transport.pid, signal);
      assert.deepEqual(await Promise.race([exited, delay(4000, null, { ref: false })]), [0, null]);
    } finally {
      await client.close();
    }
  });
}
