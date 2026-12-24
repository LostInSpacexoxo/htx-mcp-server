import { spotOrders, swapOrders } from './accounts.js';
import { Clients, exchangeId } from './client.js';
import { D, ToolError, amount, check } from './decimal.js';
import { rules, symbolOf } from './market.js';
export async function round(client, input) {
    check(input.market === 'swap' || !input.offset, 'Offset applies only to swaps.');
    const r = await rules(client, input);
    check(r.status === 'online', 'Instrument is unavailable for trading.');
    const price = amount(input.price, 'price').toNearest(r.tickSize, input.side === 'buy' ? D.ROUND_DOWN : D.ROUND_UP);
    const qty = amount(input.quantity, 'quantity').toNearest(r.qtyStep, D.ROUND_DOWN);
    const notional = price.times(qty);
    const maximum = input.side === 'buy' ? r.maxBuyQty : r.maxSellQty;
    check(price.gt(0) && qty.gte(r.minQty), 'Rounded price or quantity is below the minimum.');
    check(maximum === null || qty.lte(maximum), 'Above maximum limit order quantity.');
    check(r.minNotional === null || notional.gte(r.minNotional), 'Below minimum quote notional.');
    return {
        market: r.market,
        symbol: r.symbol,
        side: input.side,
        price: price.toFixed(),
        quantity: qty.toFixed(),
        notional: notional.toFixed(),
        quote: r.quote,
        contractSize: r.contractSize,
    };
}
export class Trading {
    cfg;
    publicClient = new Clients();
    tail = Promise.resolve();
    constructor(cfg) {
        this.cfg = cfg;
    }
    async balances(market) {
        const c = this.publicClient;
        const balances = market === 'spot'
            ? (await c.spotAccount().getAccountBalance({ accountId: (await c.spotId(true)) })).data.list
            : (await c.swapAccount().getLinearSwapCrossAccountInfo({ margin_account: 'USDT' })).data;
        check(Array.isArray(balances), 'Invalid balances response.');
        return { market, balances };
    }
    async positions() {
        const { data } = await this.publicClient.swapAccount().getLinearSwapCrossPositions();
        return {
            positions: data.filter((p) => p.contract_code.endsWith('-USDT') && amount(p.volume, 'volume', true).gt(0)),
        };
    }
    async openOrders(market) {
        const c = this.publicClient;
        const orders = market === 'spot' ? await spotOrders(c, (await c.spotId(true))) : await swapOrders(c);
        return { market, orders };
    }
    async prepare(input, live) {
        const r = await round(this.publicClient, input);
        check(['USD', 'USDT', 'USDC'].includes(r.quote), 'Order entry requires a USD, USDT or USDC quote.');
        check(new D(r.notional).lte(this.cfg.maxNotional), 'Rounded notional exceeds --max-notional-usd.');
        if (r.market === 'spot') {
            const type = r.side === 'buy' ? 'buy-limit' : 'sell-limit';
            return {
                ...r,
                market: 'spot',
                payload: {
                    'account-id': await this.publicClient.spotId(live),
                    symbol: r.symbol,
                    type,
                    price: r.price,
                    amount: r.quantity,
                },
            };
        }
        const volume = new D(r.quantity).div(r.contractSize).toNumber();
        check(Number.isSafeInteger(volume), 'Contract count exceeds SDK precision.');
        return {
            ...r,
            market: 'swap',
            payload: {
                contract_code: r.symbol,
                direction: r.side,
                offset: input.offset ?? 'open',
                lever_rate: 1,
                order_price_type: 'limit',
                price: r.price,
                volume,
            },
        };
    }
    async preview(input) {
        return { mode: 'dry-run', ...(await this.prepare(input, false)) };
    }
    place(input, signal) {
        if (!this.cfg.live)
            return this.preview(input);
        // Shared by every HTTP request in this process, including different markets.
        const task = this.tail.then(async () => {
            signal.throwIfAborted();
            const c = this.publicClient;
            const spot = c.spotAccount();
            const swap = c.swapAccount();
            const p = await this.prepare(input, true);
            const accountId = p.market === 'spot' ? p.payload['account-id'] : (await c.spotId(true));
            const [spotOpen, swapOpen] = await Promise.all([spotOrders(c, accountId), swapOrders(c)]);
            check(spotOpen.length + swapOpen.length < this.cfg.maxOpenOrders, 'Open order count reached --max-open-orders.');
            signal.throwIfAborted();
            let orderId;
            try {
                if (p.market === 'spot') {
                    const result = await spot.submitOrder({ ...p.payload, 'account-id': accountId });
                    orderId = exchangeId(result.data);
                }
                else {
                    const result = await swap.submitLinearSwapCrossOrder({ ...p.payload });
                    orderId = exchangeId(result.data.order_id_str ?? result.data.order_id);
                }
            }
            catch {
                throw new ToolError('Placement was not confirmed. Check order history before retrying.');
            }
            return { mode: 'live', ...p, orderId };
        });
        this.tail = task.then(() => { }, () => { });
        return task;
    }
    async cancel(market, orderId, symbol, signal) {
        exchangeId(orderId);
        check(symbol || market === 'spot', 'Swap cancellation requires a contract symbol.');
        const code = symbol ? symbolOf({ market, symbol }) : undefined;
        if (!this.cfg.live)
            return { mode: 'dry-run', market, orderId, symbol: code };
        signal.throwIfAborted();
        if (market === 'spot') {
            const result = await this.publicClient.spotAccount().cancelOrderById({ orderId, symbol: code });
            check(exchangeId(result.data) === orderId, 'Cancellation was not confirmed. Check order status.');
        }
        else {
            const result = await this.publicClient
                .swapAccount()
                .cancelLinearSwapCrossOrder({ contract_code: code, order_id: orderId });
            check(result.data.successes === orderId && !result.data.errors?.length, 'Cancellation was not confirmed. Check order status.');
        }
        return { mode: 'live', market, orderId, symbol: code, status: 'cancel-request-accepted' };
    }
}
