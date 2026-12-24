import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const dir = await mkdtemp(join(tmpdir(), 'htx-pack-'));
const run = (cmd, args) => execFileSync(cmd, args, { cwd: root, encoding: 'utf8' });
const rules = [
  /-----BEGIN [^-]*PRIVATE KEY-----|\b(?:gh[pousr]_|github_pat_|npm_|sk-proj-)[a-zA-Z0-9_-]{16,}/,
  /\bAKIA[A-Z0-9]{16}\b|https?:\/\/[^\s/@:]+:[^\s/@]+@/i,
  /(?:HTX_API_(?:KEY|SECRET)|password|apiKey|apiSecret|apiPassphrase)["']?\s*[:=]\s*["'][^"'\n]+["']/i,
  /(?:\/(?:workspace|home|Users|root|tmp)\/|[A-Z]:\\Users\\|file:\/\/\/)/,
  /\b(?:siebly-sdk-tester|codex-runs|factory-htx|JJ-Cro)\b/i,
];
try {
  const fresh = join(dir, 'fresh-build');
  run(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '--outDir', fresh]);
  const [pack] = JSON.parse(
    run('npm', ['pack', '--cache', join(dir, 'cache'), '--json', '--pack-destination', dir]),
  );
  const archive = join(dir, pack.filename);
  const files = run('tar', ['-tzf', archive]).trim().split('\n');
  const modules = (await readdir(join(root, 'src')))
    .filter((n) => n.endsWith('.ts'))
    .map((n) => 'dist/' + n.slice(0, -3) + '.js');
  const configs = ['claude-code.json', 'claude-desktop.json', 'codex.toml', 'cursor.json', 'opencode.json'];
  const expected = [
    ...modules,
    ...configs.map((n) => 'mcp-configs/' + n),
    'package.json',
    'server.json',
    'README.md',
    'LICENSE',
  ];
  assert.deepEqual(files.sort(), expected.map((f) => 'package/' + f).sort(), 'Unexpected tarball layout');
  const contents = new Map();
  for (const path of files) {
    const data = run('tar', ['-xOzf', archive, path]);
    for (const pattern of rules) assert.ok(!pattern.test(data), 'Sensitive material in ' + path);
    const relative = path.slice('package/'.length);
    if (relative.startsWith('dist/')) {
      assert.equal(data, await readFile(join(fresh, relative.slice(5)), 'utf8'), 'Rebuild ' + relative);
    }
    contents.set(relative, data);
  }
  const pkg = JSON.parse(contents.get('package.json'));
  const manifest = JSON.parse(contents.get('server.json'));
  assert.equal(manifest.name, pkg.mcpName);
  assert.equal(manifest.version, pkg.version);
  assert.equal(manifest.packages[0].identifier, pkg.name);
  assert.equal(manifest.packages[0].version, pkg.version);
  assert.ok(contents.get(pkg.bin[pkg.name]).startsWith('#!/usr/bin/env node\n'));
  assert.equal(manifest.name, 'io.github.LostInSpacexoxo/htx-mcp-server');
  assert.equal(manifest.packages[0].transport.type, 'stdio');
  assert.equal(pkg.version, '0.1.0');
  assert.equal(pkg.engines.node, '>=20');
  for (const hook of ['prepare', 'preinstall', 'install', 'postinstall']) assert.ok(!(hook in pkg.scripts));
  const command = 'htx-mcp-server';
  for (const name of ['claude-code', 'claude-desktop', 'cursor']) {
    const { mcpServers } = JSON.parse(contents.get('mcp-configs/' + name + '.json'));
    assert.equal(mcpServers.htx.command, command);
    assert.deepEqual(mcpServers.htx.args, ['--stdio']);
  }
  const opencode = JSON.parse(contents.get('mcp-configs/opencode.json'));
  assert.equal(opencode.mcp.servers.htx.type, 'local');
  assert.deepEqual(opencode.mcp.servers.htx.command, [command, '--stdio']);
  const codex = contents.get('mcp-configs/codex.toml');
  assert.match(codex, /^\[mcp_servers\.htx\]$/m);
  assert.match(codex, /^command = "htx-mcp-server"$/m);
  assert.match(codex, /^args = \["--stdio"\]$/m);
  const forwarded = /^env_vars = (.+)$/m.exec(codex);
  assert.ok(forwarded, 'Codex environment forwarding is missing');
  assert.deepEqual(JSON.parse(forwarded[1]), [
    'HTX_API_KEY',
    'HTX_API_SECRET',
    'HTX_ACCOUNT_ID',
  ]);
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.license, 'MIT');
  assert.deepEqual(pkg.dependencies, {
    '@modelcontextprotocol/sdk': '1.32.3',
    '@siebly/htx-api': '1.2.0',
    'decimal.js': '10.6.0',
    'lossless-json': '4.3.4',
    zod: '4.6.7',
  });
  const lock = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'));
  assert.deepEqual(pkg.dependencies, lock.packages[''].dependencies);
  for (const [name, version] of Object.entries(pkg.dependencies)) {
    assert.match(version, /^\d+\.\d+\.\d+$/);
    assert.equal(lock.packages['node_modules/' + name].version, version);
  }

  // Execute the extracted bin with only its installed dependencies available.
  run('tar', ['-xzf', archive, '-C', dir]);
  await symlink(join(root, 'node_modules'), join(dir, 'package/node_modules'), 'dir');
  const cli = join(dir, 'package', pkg.bin[pkg.name]);
  assert.equal(run(cli, ['--version']).trim(), pkg.version);
  assert.match(run(cli, ['--help']), /--max-notional-usd/);
  console.log(
    'Verified ' +
      pack.filename +
      ' (' +
      files.length +
      ' files), CLI, manifest, client configs and content scan.',
  );
} finally {
  await rm(dir, { recursive: true, force: true });
}
