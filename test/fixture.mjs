import http from 'node:http';
import { once } from 'node:events';

export const ids = { spot: '9007199254740993123', swap: '9007199254740993124' };
export const submitPaths = { spot: '/v1/order/orders/place', swap: '/linear-swap-api/v1/swap_cross_order' };

export async function fixture() {
  const spot = {
    symbol: 'btcusdt',
    bc: 'btc',
    qc: 'usdt',
    state: 'online',
    pp: 2,
    ap: 4,
    lominoa: 0.0002,
    minov: 1,
    lomaxoa: 20,
  };
  const swap = {
    symbol: 'BTC',
    contract_code: 'BTC-USDT',
    business_type: 'swap',
    contract_status: 1,
    price_tick: 0.25,
    contract_size: 0.01,
  };
  const state = { spot, swap, requests: [], open: { spot: [], swap: [] }, overrides: new Map() };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;
    const query = Object.fromEntries(url.searchParams);
    let text = '';
    for await (const chunk of req) text += chunk;
    const body = text ? JSON.parse(text) : {};
    state.requests.push({ method: req.method, path, headers: req.headers, query, body });
    function answer(value) {
      res
        .writeHead(200, { 'content-type': 'application/json' })
        .end(typeof value === 'string' ? value : JSON.stringify(value));
    }
    const data = (data) => answer({ status: 'ok', data });
    const tick = (tick) => answer({ status: 'ok', tick });
    if (state.overrides.has(path)) return answer(state.overrides.get(path));
    switch (path) {
      case '/v1/settings/common/market-symbols':
        return data(query.symbols === spot.symbol ? [spot] : []);
      case '/linear-swap-api/v1/swap_contract_info':
        return data(
          query.contract_code === swap.contract_code && query.business_type === 'swap' ? [swap] : [],
        );
      case '/market/detail/merged':
      case '/linear-swap-ex/market/detail/merged':
        if (
          (query.symbol ?? query.contract_code) !==
          (path.startsWith('/market') ? spot.symbol : swap.contract_code)
        )
          break;
        return tick({ close: 100, ask: [101, 1], bid: [99, 1] });
      case '/market/depth':
      case '/linear-swap-ex/market/depth': {
        if (query.type !== 'step0') break;
        const size = path.startsWith('/market') ? 1 : 100;
        return tick({
          asks: [
            [101, size],
            [102, size],
          ],
          bids: [
            [99, size],
            [98, size],
          ],
        });
      }
      case '/market/history/kline':
      case '/linear-swap-ex/market/history/kline':
        if (!['1min', '5min'].includes(query.period) || !query.size) break;
        return data([{ id: 1700000000, open: 100, close: 101, high: 102, low: 99, amount: 2, vol: 200 }]);
      case '/linear-swap-api/v1/swap_funding_rate':
        return data({
          contract_code: swap.contract_code,
          funding_rate: '-0.0000234',
          funding_time: '1700000000000',
        });
      case '/linear-swap-api/v1/swap_index':
        return data([{ contract_code: swap.contract_code, index_price: 100.25 }]);
      case '/index/market/history/linear_swap_mark_price_kline':
        return data([{ close: 100 }]);
      case '/v1/account/accounts':
        return data([{ id: 123, type: 'spot', state: 'working' }]);
      case '/v1/account/accounts/123/balance':
        return data({ list: [{ currency: 'usdt', type: 'trade', balance: '200' }] });
      case '/linear-swap-api/v1/swap_cross_account_info':
        return data([{ margin_asset: 'USDT', margin_balance: '200' }]);
      case '/linear-swap-api/v1/swap_cross_position_info':
        return data([
          { contract_code: swap.contract_code, volume: 0 },
          { contract_code: swap.contract_code, volume: 2 },
        ]);
      case '/v1/order/openOrders': {
        if (query['account-id'] !== '123') break;
        const rows = state.open.spot.filter((o) => !query.from || BigInt(o.id) <= BigInt(query.from));
        return data(rows.slice(0, Number(query.size)));
      }
      case '/linear-swap-api/v1/swap_cross_openorders': {
        const { page_index: page, page_size: size } = body;
        return data({
          current_page: page,
          total_size: state.open.swap.length,
          total_page: Math.ceil(state.open.swap.length / size),
          orders: state.open.swap.slice((page - 1) * size, page * size),
        });
      }
      case submitPaths.spot:
        state.open.spot.push({ id: ids.spot, symbol: spot.symbol, amount: body.amount });
        return data(ids.spot);
      case submitPaths.swap:
        state.open.swap.push({
          order_id_str: ids.swap,
          contract_code: swap.contract_code,
          volume: body.volume,
        });
        return data({ order_id_str: ids.swap });
      case '/v1/order/orders/' + ids.spot + '/submitcancel':
        state.open.spot = state.open.spot.filter((r) => r.id !== ids.spot);
        return data(ids.spot);
      case '/linear-swap-api/v1/swap_cross_cancel':
        if (body.order_id !== ids.swap || body.contract_code !== swap.contract_code) break;
        state.open.swap = state.open.swap.filter((r) => r.order_id_str !== body.order_id);
        return data({ successes: body.order_id, errors: [] });
    }
    res.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = 'http://127.0.0.1:' + server.address().port;
  return {
    state,
    baseUrl,
    env: {
      NODE_ENV: 'test',
      HTX_FIXTURE_URL: baseUrl,
      NODE_OPTIONS: '--import=' + new URL('./offline.mjs', import.meta.url).href,
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
