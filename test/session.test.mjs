import test from 'node:test';
import { get } from 'node:http';
import { randomBytes } from 'node:crypto';
import assert from 'node:assert/strict';
import { SpotClient, FuturesClient, getOrderIdPrefix } from '@siebly/htx-api';
import { connect, call } from '../scripts/client.mjs';
import { fixture, ids, submitPaths } from './fixture.mjs';

const instruments = [
  { market: 'spot', symbol: 'BTC/USDT' },
  { market: 'swap', symbol: 'BTC-USDT' },
];
const order = { side: 'buy', price: '100.009', quantity: '0.50009' };
const toolNames = [
  'get_ticker',
  'get_order_book',
  'get_candles',
  'get_funding_rate',
  'get_instrument_rules',
  'round_order',
  'estimate_slippage',
  'get_balances',
  'get_positions',
  'get_open_orders',
  'preview_order',
  'place_order',
  'cancel_order',
];
function fakeEnv() {
  return { HTX_API_KEY: randomBytes(16).toString('hex'), HTX_API_SECRET: randomBytes(32).toString('hex') };
}

async function withSession(mode, opts, fn) {
  const local = await fixture();
  try {
    const session = await connect(mode, { args: opts.args, env: { ...local.env, ...opts.env } });
    const invoke = (tool, args) => call(session.client, 'htx_' + tool, args);
    async function read(tool, args) {
      const result = await invoke(tool, args);
      assert.equal(result.failed, false, JSON.stringify(result.value));
      return result.value;
    }
    async function reject(tool, args, pattern) {
      const result = await invoke(tool, args);
      assert.equal(result.failed, true, tool);
      assert.match(result.value, pattern);
    }
    try {
      await fn({ ...session, ...local, invoke, read, reject });
    } finally {
      await session.close(opts.signal);
    }
  } finally {
    await local.close();
  }
}

function compareWire(market, actual, direct) {
  assert.ok(direct.body.channel_code);
  assert.ok(direct.headers['user-agent']);
  const stable = ({ body, query, ...rest }) => {
    const { Signature, Timestamp, ...params } = query;
    assert.ok(Signature && Timestamp && params.AccessKeyId);
    assert.equal(params.SignatureMethod, 'HmacSHA256');
    const payload = { ...body };
    if (market === 'spot') {
      // Only the SDK's random suffix changes between calls.
      const id = payload['client-order-id'];
      assert.ok(id.startsWith(getOrderIdPrefix()));
      assert.match(id.slice(getOrderIdPrefix().length), /^[a-f0-9]{54}$/);
      payload['client-order-id'] = getOrderIdPrefix();
    }
    return { ...rest, params, payload };
  };
  assert.deepEqual(stable(actual), stable(direct));
}

for (const mode of ['stdio', 'http']) {
  test(mode + ' discovery, public reads and keyless guards', async () => {
    await withSession(mode, { signal: 'SIGINT' }, async ({ client, url, read, reject, state }) => {
      assert.deepEqual(client.getServerVersion(), { name: 'htx-mcp-server', version: '0.1.0' });
      const { tools } = await client.listTools();
      assert.deepEqual(tools.map((t) => t.name).sort(), toolNames.map((n) => 'htx_' + n).sort());
      for (const t of tools) {
        const name = t.name.slice(4);
        const write = ['preview_order', 'place_order', 'cancel_order'].includes(name);
        assert.deepEqual(t.annotations, {
          readOnlyHint: !write,
          destructiveHint: write && name !== 'preview_order',
          idempotentHint: name !== 'place_order',
          openWorldHint: true,
        });
        assert.equal(t.inputSchema.type, 'object');
        assert.equal(t.inputSchema.additionalProperties, false);
        assert.doesNotMatch(JSON.stringify(t.inputSchema.properties), /apiKey|secret|broker/i);
      }
      if (url) {
        assert.deepEqual(await (await fetch(new URL('/healthz', url))).json(), { ok: true });
        for (const headers of [{ Host: 'invalid.example' }, { Origin: 'https://invalid.example' }]) {
          const response = await new Promise((resolve, reject) =>
            get(url, { headers }, resolve).on('error', reject),
          );
          response.resume();
          assert.equal(response.statusCode, 403);
        }
        assert.equal((await fetch(url)).status, 405);
        assert.equal(
          (await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{' }))
            .status,
          400,
        );
      }
      for (const instrument of instruments) {
        const { market, symbol } = instrument;
        const input = { ...instrument, ...order };
        assert.equal((await read('get_ticker', instrument)).last, '100');
        assert.deepEqual((await read('get_order_book', { ...instrument, depth: 1 })).bids, [['99', '1']]);
        assert.deepEqual((await read('get_candles', instrument)).candles[0], {
          timestamp: 1700000000000,
          open: '100',
          close: '101',
          high: '102',
          low: '99',
          volume: '2',
        });
        const rules = await read('get_instrument_rules', instrument);
        assert.equal(rules.tickSize, market === 'spot' ? '0.01' : '0.25');
        assert.equal(rules.qtyStep, market === 'spot' ? '0.0001' : '0.01');
        const rounded = await read('round_order', { ...input, side: 'sell' });
        assert.equal(rounded.price, market === 'spot' ? '100.01' : '100.25');
        assert.equal(rounded.quantity, '0.5');
        const slip = await read('estimate_slippage', { ...instrument, side: 'buy', baseQty: '2' });
        assert.equal(slip.mid, '100');
        assert.equal(slip.vwap, '101.5');
        assert.equal(slip.slippageBps, '150');
        assert.equal(slip.levelsConsumed, 2);
        const partial = await read('estimate_slippage', {
          ...instrument,
          side: 'sell',
          quoteNotional: '200',
        });
        assert.equal(partial.remaining, '3');
        assert.equal(partial.fullyFilled, false);
        await reject('estimate_slippage', { ...instrument, side: 'buy' }, /exactly one/);
        const preview = await read('preview_order', input);
        assert.equal(preview.mode, 'dry-run');
        assert.equal(preview.notional, '50');
        if (market === 'spot') assert.equal(preview.payload['account-id'], null);
        assert.deepEqual(await read('place_order', input), preview);
        assert.equal((await read('cancel_order', { ...instrument, orderId: ids[market] })).mode, 'dry-run');
        for (const tool of ['preview_order', 'place_order']) {
          await reject(tool, { ...input, quantity: '2' }, /max-notional-usd/);
          await reject(tool, { ...input, quantity: '0.0000001' }, /minimum/);
        }
        await reject('get_balances', { market }, /HTX_API_KEY/);
        await reject('cancel_order', { market }, /orderId/);
        await reject('cancel_order', { market, orderId: '1,2' }, /orderId/);
        await reject('place_order', { ...input, apiKey: 'unused' }, /unrecognized|unknown/i);
        if (market === 'spot') {
          assert.equal((await read('get_ticker', { market, symbol: 'btcusdt' })).last, '100');
          await reject('round_order', { ...input, quantity: '0.0003' }, /minimum quote/);
          await reject('round_order', { ...input, quantity: '25' }, /maximum/);
          state.spot.state = 'offline';
          await reject('preview_order', input, /unavailable/);
          state.spot.state = 'online';
          state.overrides.set(
            '/market/detail/merged',
            '{"status":"ok","tick":{"close":99.999999999999999991,"ask":[101,1],"bid":[99,1]}}',
          );
          assert.equal((await read('get_ticker', instrument)).last, '99.999999999999999991');
        } else {
          assert.deepEqual(await read('get_funding_rate', { symbol }), {
            symbol,
            fundingRate: '-0.0000234',
            fundingTime: '1700000000000',
            markPrice: '100',
            indexPrice: '100.25',
          });
          state.overrides.set('/linear-swap-api/v1/swap_index', { status: 'error' });
          assert.equal((await read('get_funding_rate', { symbol })).indexPrice, null);
          await reject('get_ticker', { market, symbol: 'BTC-USD' }, /USDT/);
          state.swap.contract_status = 0;
          await reject('preview_order', input, /unavailable/);
        }
      }
      assert.ok(state.requests.every((r) => !r.query.AccessKeyId && r.method === 'GET'));
    });
  });

  test(mode + ' authenticated private reads, serialized capacity and SDK wire parity', async () => {
    const env = fakeEnv();
    await withSession(
      mode,
      { env, args: ['--live', '--max-open-orders', '1', '--max-notional-usd', '50'] },
      async ({ state, baseUrl, read, reject, invoke }) => {
        const options = { baseUrl, apiKey: env.HTX_API_KEY, apiSecret: env.HTX_API_SECRET };
        const spot = new SpotClient(options, { proxy: false });
        const swap = new FuturesClient(options, { proxy: false });
        assert.equal((await read('get_positions', {})).positions.length, 1);
        for (const instrument of instruments) {
          const { market } = instrument;
          const input = { ...instrument, ...order };
          const expected =
            market === 'spot'
              ? { 'account-id': '123', symbol: 'btcusdt', type: 'buy-limit', price: '100', amount: '0.5' }
              : {
                  contract_code: 'BTC-USDT',
                  direction: 'buy',
                  offset: 'open',
                  lever_rate: 1,
                  order_price_type: 'limit',
                  price: '100',
                  volume: 50,
                };
          assert.deepEqual((await read('preview_order', input)).payload, expected);
          assert.equal((await read('get_balances', { market })).balances.length, 1);
          await reject('place_order', { ...input, quantity: '0.55' }, /max-notional-usd/);
          // Simultaneous tool calls through separate HTTP transports on the server share one write queue.
          const racers = await Promise.all([invoke('place_order', input), invoke('place_order', input)]);
          const accepted = racers.filter((r) => !r.failed);
          assert.equal(accepted.length, 1);
          assert.deepEqual(accepted[0].value.payload, expected);
          assert.equal(accepted[0].value.orderId, ids[market]);
          assert.match(racers.find((r) => r.failed).value, /max-open-orders/);
          const submissions = state.requests.filter((r) => r.path === submitPaths[market]);
          assert.equal(submissions.length, 1);
          assert.equal((await read('get_open_orders', { market })).orders.length, 1);
          const other = instruments.find((i) => i.market !== market);
          await reject('place_order', { ...other, ...order }, /max-open-orders/);
          if (market === 'spot') await spot.submitOrder({ ...expected });
          else await swap.submitLinearSwapCrossOrder({ ...expected });
          compareWire(market, submissions[0], state.requests.at(-1));
          const cancelled = await read('cancel_order', { ...instrument, orderId: ids[market] });
          assert.equal(cancelled.status, 'cancel-request-accepted');
          assert.equal((await read('get_open_orders', { market })).orders.length, 0);
        }
        state.overrides.set('/v1/order/openOrders', { status: 'ok', data: null });
        const before = state.requests.filter((r) => r.path === submitPaths.spot).length;
        await reject('place_order', { ...instruments[0], ...order }, /open orders response/);
        assert.equal(state.requests.filter((r) => r.path === submitPaths.spot).length, before);
        state.overrides.clear();
        state.overrides.set(submitPaths.spot, { status: 'error', 'err-msg': env.HTX_API_KEY });
        const failed = await invoke('place_order', { ...instruments[0], ...order });
        assert.equal(failed.failed, true);
        assert.equal(failed.value, 'Placement was not confirmed. Check order history before retrying.');
        state.overrides.set('/linear-swap-api/v1/swap_cross_cancel', {
          status: 'ok',
          data: { successes: '', errors: [{ err_code: 1 }] },
        });
        await reject('cancel_order', { ...instruments[1], orderId: ids.swap }, /not confirmed/);
      },
    );
  });

  test(mode + ' credentials and live flag are separate gates', async () => {
    await withSession(mode, { args: ['--live'] }, async ({ reject, state }) => {
      for (const instrument of instruments) {
        await reject('place_order', { ...instrument, ...order }, /HTX_API_KEY/);
        await reject('cancel_order', { ...instrument, orderId: ids[instrument.market] }, /HTX_API_KEY/);
      }
      assert.equal(state.requests.length, 0);
    });
    await withSession(mode, { env: { ...fakeEnv(), HTX_ACCOUNT_ID: '123' } }, async ({ read, state }) => {
      for (const instrument of instruments) {
        assert.equal((await read('place_order', { ...instrument, ...order })).mode, 'dry-run');
        assert.equal(
          (await read('cancel_order', { ...instrument, orderId: ids[instrument.market] })).mode,
          'dry-run',
        );
      }
      assert.ok(state.requests.every((r) => r.method === 'GET' && !r.query.AccessKeyId));
    });
  });
}

test('complete account pagination, precision and incomplete pages', async () => {
  await withSession('http', { env: fakeEnv() }, async ({ state, read, reject }) => {
    state.open.spot = Array.from({ length: 501 }, (_, i) => ({
      id: String(9007199254741999999n - BigInt(i)),
    }));
    state.open.swap = Array.from({ length: 51 }, (_, i) => ({ order_id_str: String(i + 1) }));
    assert.equal((await read('get_open_orders', { market: 'spot' })).orders.length, 501);
    assert.equal((await read('get_open_orders', { market: 'swap' })).orders.length, 51);
    state.overrides.set('/linear-swap-api/v1/swap_cross_openorders', {
      status: 'ok',
      data: { current_page: 1, total_page: 1, total_size: 1, orders: [] },
    });
    await reject('get_open_orders', { market: 'swap' }, /pagination/);
    state.overrides.set('/v1/order/openOrders', '{"status":"ok","data":[{"id":9007199254740993123}]}');
    assert.equal((await read('get_open_orders', { market: 'spot' })).orders[0].id, ids.spot);
  });
});
