import { FuturesClient, SpotClient } from '@siebly/htx-api';
import { parse } from 'lossless-json';
import { check } from './decimal.js';

const network = {
  timeout: 12000,
  maxRedirects: 0,
  maxContentLength: 16 * 1024 * 1024,
  proxy: false as const,
  transformResponse: [
    (body: string) =>
      parse(body, null, (token) =>
        /^-?\d+$/.test(token) && Number.isSafeInteger(Number(token)) ? Number(token) : token,
      ),
  ],
};

function options() {
  check(!process.env.HTXTRACE, 'Disable HTXTRACE before starting the server.');
  const url = process.env.HTX_FIXTURE_URL;
  if (url === undefined) return {};
  check(
    process.env.NODE_ENV === 'test' && /^http:\/\/127\.0\.0\.1:\d+$/.test(url),
    'Fixture mode requires a local test endpoint.',
  );
  return { baseUrl: url };
}

function credentials() {
  const { HTX_API_KEY: apiKey, HTX_API_SECRET: apiSecret } = process.env;
  check(apiKey && apiSecret, 'Set HTX_API_KEY and HTX_API_SECRET for private operations.');
  return { apiKey, apiSecret };
}

export function exchangeId(value: unknown) {
  check(
    (typeof value === 'string' || typeof value === 'number') && /^[1-9]\d{0,39}$/.test(String(value)),
    'Expected a positive decimal exchange ID.',
  );
  return String(value);
}

export class Clients {
  readonly spot = new SpotClient(options(), network);
  readonly swap = new FuturesClient(options(), network);
  private privateSpot?: SpotClient;
  private privateSwap?: FuturesClient;

  spotAccount() {
    return (this.privateSpot ??= new SpotClient({ ...options(), ...credentials() }, network));
  }
  swapAccount() {
    return (this.privateSwap ??= new FuturesClient({ ...options(), ...credentials() }, network));
  }

  async spotId(required: boolean) {
    if (process.env.HTX_ACCOUNT_ID !== undefined) return exchangeId(process.env.HTX_ACCOUNT_ID);
    if (!required && !process.env.HTX_API_KEY && !process.env.HTX_API_SECRET) return null;
    const accounts = (await this.spotAccount().getAccounts()).data.filter(
      (row) => row.type === 'spot' && row.state === 'working',
    );
    check(accounts.length === 1, 'Set HTX_ACCOUNT_ID to select a working Spot account.');
    return exchangeId(accounts[0]!.id);
  }
}
