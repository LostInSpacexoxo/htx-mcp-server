import { createServer } from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { makeServer } from './server.js';
export async function listen(cfg, trading) {
    const host = cfg.host.includes(':') ? '[' + cfg.host + ']' : cfg.host;
    const server = createServer(async (req, res) => {
        const address = server.address();
        const boundHost = cfg.host === '0.0.0.0' || cfg.host === '::' ? req.socket.localAddress : cfg.host;
        const authority = address && typeof address !== 'string' && boundHost
            ? (boundHost.includes(':') ? '[' + boundHost + ']' : boundHost) +
                (address.port === 80 ? '' : ':' + address.port)
            : null;
        if (req.headers.host !== authority ||
            (req.headers.origin !== undefined && req.headers.origin !== 'http://' + authority)) {
            res.writeHead(403).end();
            return;
        }
        if (req.url === '/healthz' && req.method === 'GET') {
            res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
            return;
        }
        if (req.url !== '/mcp') {
            res.writeHead(404).end();
            return;
        }
        if (req.method !== 'POST') {
            res.writeHead(405, { Allow: 'POST' }).end();
            return;
        }
        if (req.headers['content-type']?.split(';')[0] !== 'application/json') {
            res.writeHead(415).end();
            return;
        }
        const chunks = [];
        let length = 0;
        try {
            for await (const chunk of req) {
                length += chunk.length;
                if (length > 128 * 1024) {
                    res.writeHead(413).end();
                    return;
                }
                chunks.push(chunk);
            }
            let body;
            try {
                body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            }
            catch {
                res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({
                    jsonrpc: '2.0',
                    id: null,
                    error: { code: -32700, message: 'Parse error' },
                }));
                return;
            }
            const mcp = makeServer(trading);
            const transport = new StreamableHTTPServerTransport({
                sessionIdGenerator: undefined,
                enableJsonResponse: true,
            });
            // Register before dispatch, including for immediately completed notifications.
            res.once('close', () => void mcp.close().catch(() => { }));
            await mcp.connect(transport);
            await transport.handleRequest(req, res, body);
        }
        catch {
            if (!res.headersSent)
                res.writeHead(500);
            res.end();
        }
    });
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(cfg.port, cfg.host, resolve);
    });
    const address = server.address();
    if (!address || typeof address === 'string')
        throw new Error('HTTP listen failed');
    process.stderr.write('Listening on http://' + host + ':' + address.port + '/mcp\n');
    return () => new Promise((resolve) => {
        const deadline = setTimeout(() => server.closeAllConnections(), 4000).unref();
        server.close(() => {
            clearTimeout(deadline);
            resolve();
        });
    });
}
