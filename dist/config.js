import { parseArgs } from 'node:util';
import { amount, check, ToolError } from './decimal.js';
export const version = '0.1.0';
export function config(args) {
    let values;
    try {
        ({ values } = parseArgs({
            args,
            options: {
                stdio: { type: 'boolean' },
                http: { type: 'boolean' },
                live: { type: 'boolean' },
                host: { type: 'string' },
                port: { type: 'string' },
                'max-notional-usd': { type: 'string' },
                'max-open-orders': { type: 'string' },
                help: { type: 'boolean' },
                version: { type: 'boolean' },
            },
        }));
    }
    catch {
        throw new ToolError('Invalid command line. See --help.');
    }
    check(!(values.http && values.stdio), 'Choose one transport.');
    check(values.http || (values.host === undefined && values.port === undefined), '--host and --port require --http.');
    check(values.host === undefined || values.host.trim().length > 0, 'Invalid --host');
    const port = unsigned(values.port ?? '3000', '--port');
    check(port <= 65535, 'Invalid --port');
    return {
        ...values,
        port,
        host: values.host ?? '127.0.0.1',
        live: values.live ?? false,
        maxOpenOrders: unsigned(values['max-open-orders'] ?? '5', '--max-open-orders'),
        maxNotional: amount(values['max-notional-usd'] ?? '100', '--max-notional-usd', true),
    };
}
function unsigned(text, name) {
    const n = Number(text);
    check(/^\d+$/.test(text) && Number.isSafeInteger(n), 'Invalid ' + name);
    return n;
}
