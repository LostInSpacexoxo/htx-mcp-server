import type { Clients } from './client.js';
import { amount, check, D } from './decimal.js';

export type Market = 'spot' | 'swap';
export type Side = 'buy' | 'sell';
export interface Instrument {
  market: Market;
  symbol: string;
}

export function symbolOf({ market, symbol }: Instrument) {
  if (market === 'swap') {
    check(/^[A-Z0-9]+-USDT$/i.test(symbol), 'Expected a USDT perpetual code such as BTC-USDT.');
    return symbol.toUpperCase();
  }
  check(/^[a-z0-9]+(?:\/[a-z0-9]+)?$/i.test(symbol), 'Expected a Spot pair such as BTC/USDT.');
  return symbol.replace('/', '').toLowerCase();
}

function increment(precision: unknown) {
  check(
    typeof precision === 'number' && Number.isInteger(precision) && precision >= 0 && precision <= 40,
    'Invalid instrument precision.',
  );
  return new D(10).pow(-precision);
}

export async function rules(client: Clients, input: Instrument) {
  const { market } = input;
  const symbol = symbolOf(input);
  if (market === 'spot') {
    const { data } = await client.spot.getMarketSymbolsSettings({ symbols: symbol });
    const row = data.find((r) => r.symbol === symbol);
    check(row?.bc && row.qc && row.state && row.bc + row.qc === symbol, 'Unknown Spot instrument.');
    if (input.symbol.includes('/'))
      check(input.symbol.toLowerCase() === row.bc + '/' + row.qc, 'Unknown Spot pair.');
    const step = increment(row.ap);
    const minQty = D.max(step, amount(row.lominoa ?? row.minoa ?? '0', 'minimum size', true));
    return {
      market,
      symbol,
      base: row.bc.toUpperCase(),
      quote: row.qc.toUpperCase(),
      status: row.state,
      tickSize: increment(row.pp).toFixed(),
      priceDecimals: row.pp!,
      qtyStep: step.toFixed(),
      qtyDecimals: row.ap!,
      minQty: minQty.toFixed(),
      minNotional: amount(row.minov, 'minimum value', true).toFixed(),
      maxBuyQty: maxSize(row.lomaxoa ?? row.maxoa, row.lomaxba),
      maxSellQty: maxSize(row.lomaxoa ?? row.maxoa, row.lomaxsa),
      contractSize: null,
    };
  }
  const { data } = await client.swap.getLinearSwapContractInfo({
    contract_code: symbol,
    business_type: 'swap',
  });
  const row = data.find(
    (r) => r.contract_code === symbol && r.business_type === 'swap' && r.symbol + '-USDT' === symbol,
  );
  check(row, 'Unknown USDT perpetual.');
  const tick = amount(row.price_tick, 'price tick');
  const step = amount(row.contract_size, 'contract size');
  return {
    market,
    symbol,
    base: row.symbol,
    quote: 'USDT',
    status: row.contract_status === 1 ? 'online' : 'unavailable',
    tickSize: tick.toFixed(),
    priceDecimals: tick.dp(),
    qtyStep: step.toFixed(),
    qtyDecimals: step.dp(),
    minQty: step.toFixed(),
    minNotional: null,
    maxBuyQty: null,
    maxSellQty: null,
    contractSize: step.toFixed(),
  };
}

function maxSize(...limits: (number | string | undefined)[]) {
  const values = limits.filter((v) => v != null).map((v) => amount(v, 'maximum size', true));
  return values.length ? D.min(...values).toFixed() : null;
}

export async function ticker(client: Clients, input: Instrument) {
  const symbol = symbolOf(input);
  const { tick } =
    input.market === 'spot'
      ? await client.spot.getTicker({ symbol })
      : await client.swap.getLinearSwapTicker({ contract_code: symbol });
  return {
    market: input.market,
    symbol,
    last: amount(tick.close, 'last price').toFixed(),
    bid: amount(tick.bid[0], 'bid').toFixed(),
    ask: amount(tick.ask[0], 'ask').toFixed(),
  };
}

const periods = {
  '1m': '1min',
  '5m': '5min',
  '15m': '15min',
  '30m': '30min',
  '1h': '60min',
  '4h': '4hour',
  '1d': '1day',
} as const;

export async function candles(
  client: Clients,
  input: Instrument,
  interval: keyof typeof periods,
  size: number,
) {
  const symbol = symbolOf(input);
  const params = { period: periods[interval], size };
  const { data } =
    input.market === 'spot'
      ? await client.spot.getKlines({ symbol, ...params })
      : await client.swap.getLinearSwapKlines({ contract_code: symbol, ...params });
  return {
    market: input.market,
    symbol,
    interval,
    candles: data
      .map((r) => ({
        timestamp: r.id * 1000,
        open: amount(r.open, 'open').toFixed(),
        high: amount(r.high, 'high').toFixed(),
        low: amount(r.low, 'low').toFixed(),
        close: amount(r.close, 'close').toFixed(),
        volume: amount(r.amount, 'volume', true).toFixed(),
      }))
      .sort((a, b) => a.timestamp - b.timestamp)
      .slice(-size),
  };
}

export async function funding(client: Clients, symbol: string) {
  const contract_code = symbolOf({ market: 'swap', symbol });
  const [rate, mark, index] = await Promise.all([
    client.swap.getLinearSwapFundingRate({ contract_code }),
    client.swap.getLinearSwapMarkKlines({ contract_code, period: '1min', size: 1 }).catch(() => null),
    client.swap.getLinearSwapIndexPrice({ contract_code }).catch(() => null),
  ]);
  check(
    rate.data.contract_code === contract_code && new D(rate.data.funding_rate).isFinite(),
    'Invalid funding rate.',
  );
  return {
    symbol: contract_code,
    fundingRate: new D(rate.data.funding_rate).toFixed(),
    fundingTime: rate.data.funding_time,
    markPrice: mark?.data[0] ? amount(mark.data[0].close, 'mark').toFixed() : null,
    indexPrice: index?.data[0] ? amount(index.data[0].index_price, 'index').toFixed() : null,
  };
}

type Level = [price: string, baseSize: string];
export async function orderBook(client: Clients, input: Instrument, depth: number) {
  const { market } = input;
  const symbol = symbolOf(input);
  const [response, multiplier] =
    market === 'spot'
      ? ([await client.spot.getMarketDepth({ symbol, type: 'step0' }), '1'] as const)
      : await Promise.all([
          client.swap.getLinearSwapMarketDepth({ contract_code: symbol, type: 'step0' }),
          rules(client, input).then((r) => r.contractSize!),
        ]);
  function levels(rows: number[][], direction: number): Level[] {
    return rows
      .map(([p, q]): Level => [
        amount(p, 'book price').toFixed(),
        amount(q, 'book size').times(multiplier).toFixed(),
      ])
      .sort(([p], [other]) => direction * new D(p).cmp(other))
      .slice(0, depth);
  }
  return { market, symbol, bids: levels(response.tick.bids, -1), asks: levels(response.tick.asks, 1) };
}
export function estimate(
  book: Awaited<ReturnType<typeof orderBook>>,
  side: Side,
  baseQty?: string,
  quoteNotional?: string,
) {
  let remaining = amount(baseQty ?? quoteNotional, 'target');
  const bid = book.bids[0]?.[0],
    ask = book.asks[0]?.[0];
  const mid = bid && ask ? new D(bid).plus(ask).div(2) : null;
  let base = new D(0),
    quote = new D(0),
    levelsConsumed = 0;
  const levels = side === 'buy' ? book.asks : book.bids;
  for (const [price, size] of levels) {
    const capacity = baseQty !== undefined ? new D(size) : new D(size).times(price);
    const take = D.min(remaining, capacity);
    base = base.plus(baseQty !== undefined ? take : take.eq(capacity) ? size : take.div(price));
    quote = quote.plus(baseQty !== undefined ? take.times(price) : take);
    levelsConsumed++;
    remaining = remaining.minus(take);
    if (remaining.isZero()) break;
  }
  const vwap = levelsConsumed === 1 ? new D(levels[0]![0]) : base.gt(0) ? quote.div(base) : null;
  const adverse =
    vwap && mid
      ? vwap
          .minus(mid)
          .times(side === 'buy' ? 10000 : -10000)
          .div(mid)
      : null;
  return {
    market: book.market,
    symbol: book.symbol,
    side,
    mid: mid?.toFixed() ?? null,
    vwap: vwap?.toSignificantDigits(40).toFixed() ?? null,
    slippageBps: adverse?.toSignificantDigits(40).toFixed() ?? null,
    filledBase: base.toSignificantDigits(40).toFixed(),
    filledQuote: quote.toSignificantDigits(40).toFixed(),
    levelsConsumed,
    fullyFilled: remaining.isZero(),
    remaining: remaining.toFixed(),
    remainingUnit: baseQty ? 'base' : 'quote',
  };
}
