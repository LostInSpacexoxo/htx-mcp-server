import assert from 'node:assert/strict';
import { Decimal } from 'decimal.js';
import { connect, call } from './client.mjs';

async function probe(mode, env) {
  const session = await connect(mode, { env, args: ['--max-notional-usd', '1000000'] });
  try {
    assert.equal(session.client.getServerVersion()?.version, '0.1.0');
    const { tools } = await session.client.listTools();
    assert.equal(tools.length, 13);
    const read = async (name, args) => {
      const result = await call(session.client, 'htx_' + name, args);
      assert.equal(
        result.failed,
        false,
        name + ' failed for ' + args.symbol + ': ' + JSON.stringify(result.value),
      );
      return result.value;
    };
    for (const instrument of [
      { market: 'spot', symbol: 'BTC/USDT' },
      { market: 'swap', symbol: 'BTC-USDT' },
    ]) {
      const t = await read('get_ticker', instrument);
      const price = new Decimal(t.last);
      assert.ok(price.gt(0));
      const b = await read('get_order_book', { ...instrument, depth: 5 });
      assert.ok(b.bids.length && b.asks.length);
      const c = await read('get_candles', { ...instrument, interval: '5m', limit: 3 });
      assert.ok(c.candles.length && new Decimal(c.candles[0].close).gt(0));
      const r = await read('get_instrument_rules', instrument);
      const limitPrice = price.toNearest(r.tickSize, Decimal.ROUND_DOWN);
      const quantity = Decimal.max(r.minQty, r.qtyStep, new Decimal(r.minNotional ?? 0).div(limitPrice))
        .toNearest(r.qtyStep, Decimal.ROUND_UP)
        .toFixed();
      const order = { ...instrument, side: 'buy', price: limitPrice.toFixed(), quantity };
      const rounded = await read('round_order', order);
      assert.equal(rounded.quantity, quantity);
      const slipped = await read('estimate_slippage', {
        ...instrument,
        side: 'buy',
        baseQty: quantity,
        depth: 5,
      });
      assert.ok(new Decimal(slipped.vwap).gt(0) && slipped.levelsConsumed > 0);
      const preview = await read('preview_order', order);
      assert.equal(preview.mode, 'dry-run');
      assert.equal(preview.notional, rounded.notional);
      if (r.market === 'swap') {
        const f = await read('get_funding_rate', { symbol: instrument.symbol });
        assert.ok(new Decimal(f.fundingRate).isFinite() && (f.markPrice === null || new Decimal(f.markPrice).gt(0)));
      }
    }
  } finally {
    await session.close();
  }
}

const args = process.argv.slice(2);
assert.ok(!args.length || (args.length === 1 && args[0] === '--fixture'), 'Expected optional --fixture');
const fixture = args.length ? await (await import('../test/fixture.mjs')).fixture() : undefined;
try {
  for (const mode of ['stdio', 'http']) {
    await probe(mode, fixture?.env);
    console.log(mode + ' keyless spot and perpetual checks passed, server exited cleanly.');
  }
} finally {
  await fixture?.close();
}
