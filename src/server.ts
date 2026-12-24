import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { version } from './config.js';
import { check, ToolError, decimalPattern } from './decimal.js';
import { candles, estimate, funding, orderBook, rules, ticker } from './market.js';
import { round, type Trading } from './orders.js';

const market = z.enum(['spot', 'swap']);
const symbol = z
  .string()
  .max(80)
  .regex(/^[A-Z0-9]+(?:[\/-][A-Z0-9]+)?$/i)
  .describe('HTX spot pair (BTC/USDT, btcusdt) or linear perpetual (BTC-USDT)');
const instrument = { market, symbol };
const side = z.enum(['buy', 'sell']);
const decimal = z.string().max(81).regex(decimalPattern);
const order = {
  ...instrument,
  side,
  price: decimal.describe('Limit price in quote currency'),
  offset: z
    .enum(['open', 'close'])
    .optional()
    .describe('Swap position effect, default open. Cross margin at 1x.'),
  quantity: decimal.describe('Quantity in base currency, including for swaps'),
};
const depth = z.number().int().min(1).max(100).default(20);
export function makeServer(trading: Trading) {
  const server = new McpServer({ name: 'htx-mcp-server', version });
  function tool<S extends z.ZodRawShape>(
    name: string,
    description: string,
    shape: S,
    run: (input: z.infer<z.ZodObject<S>>, signal: AbortSignal) => unknown,
    access: 'read' | 'preview' | 'place' | 'cancel' = 'read',
  ) {
    const schema = z.strictObject(shape);
    server.registerTool(
      'htx_' + name,
      {
        description,
        inputSchema: schema,
        annotations: {
          readOnlyHint: access === 'read',
          destructiveHint: access === 'place' || access === 'cancel',
          idempotentHint: access !== 'place',
          openWorldHint: true,
        },
      },
      async (input: unknown, { signal }) => {
        try {
          const value = await run(schema.parse(input), signal);
          return { content: [{ type: 'text', text: JSON.stringify(value) }] };
        } catch (e) {
          const message =
            e instanceof ToolError
              ? e.message
              : 'HTX request failed. Check the instrument, permissions and exchange availability.';
          return { isError: true, content: [{ type: 'text', text: message }] };
        }
      },
    );
  }

  const client = trading.publicClient;
  tool('get_ticker', 'Read the current HTX ticker for one market.', instrument, (a) => ticker(client, a));
  tool(
    'get_order_book',
    'Read bids and asks as [price, base quantity] levels.',
    { ...instrument, depth },
    (a) => orderBook(client, a, a.depth),
  );
  tool(
    'get_candles',
    'Read OHLCV bars. Timestamps are Unix milliseconds.',
    {
      ...instrument,
      interval: z.enum(['1m', '5m', '15m', '30m', '1h', '4h', '1d']).default('1m'),
      limit: z.number().int().min(1).max(500).default(100),
    },
    (a) => candles(client, a, a.interval, a.limit),
  );
  tool(
    'get_funding_rate',
    'Read current HTX perpetual fundingRate and mark/index prices.',
    { symbol },
    (a) => funding(client, a.symbol),
  );
  tool(
    'get_instrument_rules',
    'Read price and quantity increments, minimums, trading status and base units per contract.',
    instrument,
    (a) => rules(client, a),
  );
  tool('round_order', 'Round a limit price and base quantity and validate exchange rules.', order, (a) =>
    round(client, a),
  );
  tool(
    'estimate_slippage',
    'Walk depth for exactly one baseQty or quoteNotional. Slippage is adverse bps versus mid.',
    { ...instrument, side, depth, baseQty: decimal.optional(), quoteNotional: decimal.optional() },
    async (a) => {
      check(
        (a.baseQty === undefined) !== (a.quoteNotional === undefined),
        'Supply exactly one of baseQty and quoteNotional.',
      );
      return estimate(await orderBook(client, a, a.depth), a.side, a.baseQty, a.quoteNotional);
    },
  );

  tool('get_balances', 'Read spot balances or USDT cross-margin swap balances.', { market }, (a) =>
    trading.balances(a.market),
  );
  tool('get_positions', 'Read open USDT cross-margin swap positions.', {}, () => trading.positions());
  tool('get_open_orders', 'Read all open orders for one market account.', { market }, (a) =>
    trading.openOrders(a.market),
  );
  tool(
    'preview_order',
    'Preview the exact USD, USDT or USDC limit order SDK arguments after rule and notional checks.',
    order,
    (a) => trading.preview(a),
    'preview',
  );
  tool(
    'place_order',
    'Preview by default. In live mode check account capacity and submit one GTC limit order.',
    order,
    (a, signal) => trading.place(a, signal),
    'place',
  );
  tool(
    'cancel_order',
    'Preview by default. In live mode cancel a single order by exchange order ID.',
    {
      market,
      symbol: symbol.optional().describe('Required for swaps'),
      orderId: z.string().regex(/^[1-9]\d{0,39}$/),
    },
    (a, signal) => trading.cancel(a.market, a.orderId, a.symbol, signal),
    'cancel',
  );
  return server;
}
