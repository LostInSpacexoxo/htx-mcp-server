import type { FuturesOpenOrder, SpotV1OpenOrder } from '@siebly/htx-api';
import { Clients, exchangeId } from './client.js';
import { check } from './decimal.js';

export async function spotOrders(client: Clients, accountId: string) {
  const orders = new Map<string, SpotV1OpenOrder>();
  let from: string | undefined;
  while (true) {
    const { status, data } = await client.spotAccount().getOpenOrders({
      'account-id': accountId,
      direct: 'next',
      size: 500,
      from,
    });
    check(status === 'ok' && Array.isArray(data), 'Invalid Spot open orders response.');
    for (const row of data) orders.set(exchangeId(row.id), row);
    if (data.length < 500) return Array.from(orders.values());
    const next = exchangeId(data.at(-1)?.id);
    check(!from || BigInt(next) < BigInt(from), 'Spot open orders cursor did not advance.');
    from = next;
  }
}

export async function swapOrders(client: Clients) {
  const orders = new Map<string, FuturesOpenOrder>();
  for (let page = 1; ; page++) {
    const { status, data } = await client
      .swapAccount()
      .getLinearSwapCrossOpenOrders({ page_index: page, page_size: 50 });
    check(
      status === 'ok' &&
        data.current_page === page &&
        Number.isSafeInteger(data.total_page) &&
        data.total_page >= 0 &&
        Array.isArray(data.orders),
      'Invalid swap open orders page.',
    );
    for (const row of data.orders) orders.set(exchangeId(row.order_id_str ?? row.order_id), row);
    if (page >= data.total_page) {
      check(orders.size === data.total_size, 'Swap open orders changed during pagination. Try again.');
      return Array.from(orders.values());
    }
    check(data.orders.length > 0, 'Incomplete swap open orders page.');
  }
}
