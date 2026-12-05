// Solana for memberships: wallet addresses, signed messages, a wallet's
// $FRUNK and the token's price. Reads only; nothing here can move anything.
//
// SOLANA_RPC_URL is the node to ask (without it, Solana's public one). The
// local dev server (FRUNK_DEV=1) without it uses made-up balances and a
// made-up price, set with members.js's op=dev-wallet, so tests need no tokens.

import { createPublicKey, verify } from 'node:crypto';
import { redis } from './_lib.js';
import { HOLD } from '../_shared/plans.js';

export const DEV = process.env.FRUNK_DEV === '1' && !process.env.SOLANA_RPC_URL;
const RPC = process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com';
const UA = 'frunk.store membership (https://frunk.store; frunkstore@protonmail.com)';

const PRICE_FRESH = 60;           // seconds a price is reused
const PRICE_KEPT = 24 * 3600;     // seconds the last price stands in while DexScreener is down
const MIN_LIQUIDITY = 1000;       // USD; a pool with less says nothing about the price
const BALANCE_FRESH = 60;

// ---------- addresses and signatures ----------

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

// A base58 string's bytes, or null
function base58(s) {
  if (typeof s !== 'string' || !s || s.length > 64) return null;
  let n = 0n;
  for (const c of s) {
    const d = ALPHABET.indexOf(c);
    if (d < 0) return null;
    n = n * 58n + BigInt(d);
  }
  const bytes = [];
  for (; n > 0n; n >>= 8n) bytes.unshift(Number(n & 0xffn));
  for (const c of s) { if (c !== '1') break; bytes.unshift(0); }
  return Buffer.from(bytes);
}

// A wallet address is a 32-byte ed25519 public key
export const isAddress = a => base58(a)?.length === 32;

export function signedBy(address, message, signature) {
  const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: base58(address).toString('base64url') }, format: 'jwk' });
  return signature.length === 64 && verify(null, Buffer.from(message), key, signature);
}

// The Sign In With Solana message for this site; wallets show it as a sign-in
export function signInMessage({ host, address, nonce, now, ttl, statement, path }) {
  return `${host} wants you to sign in with your Solana account:\n${address}\n\n` +
    `${statement} This only proves you own this wallet: it costs nothing and sends no transaction.\n\n` +
    `URI: https://${host}${path}\nVersion: 1\nChain ID: mainnet\nNonce: ${nonce}\n` +
    `Issued At: ${new Date(now).toISOString()}\nExpiration Time: ${new Date(now + ttl * 1000).toISOString()}`;
}

// ---------- balance and price ----------

// The wallet's $FRUNK, across all its token accounts
export async function balance(address) {
  if (DEV) return +((await redis(['GET', `dev:tokens:${address}`]))[0] || 0);
  const key = `mem:b:${address}`;
  const [kept] = await redis(['GET', key]);
  if (kept !== null && kept !== undefined) return +kept;
  const res = await fetch(RPC, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getTokenAccountsByOwner', params: [address, { mint: HOLD.mint }, { encoding: 'jsonParsed', commitment: 'confirmed' }] }),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`rpc HTTP ${res.status}`);
  const { result, error } = await res.json();
  if (error) throw new Error(`rpc ${error.code}`);
  const tokens = result.value.reduce((sum, a) => sum + (+a.account.data.parsed.info.tokenAmount.uiAmountString || 0), 0);
  await redis(['SET', key, tokens, 'EX', BALANCE_FRESH]);
  return tokens;
}

// What one $FRUNK costs in USD, in its deepest pool. The last good price
// stands in for a day when DexScreener can't be reached.
export async function price() {
  if (DEV) return +((await redis(['GET', 'dev:price']))[0] || 0.0005);
  const [kept] = await redis(['GET', 'mem:price']);
  const last = kept ? JSON.parse(kept) : null;
  if (last && Date.now() - last.at < PRICE_FRESH * 1000) return last.usd;
  try {
    const res = await fetch(`https://api.dexscreener.com/latest/dex/tokens/${HOLD.mint}`, {
      headers: { Accept: 'application/json', 'User-Agent': UA }, signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`dexscreener HTTP ${res.status}`);
    const { pairs } = await res.json();
    const pool = (pairs || []).filter(p => p.chainId === 'solana' && p.baseToken?.address === HOLD.mint && (p.liquidity?.usd || 0) >= MIN_LIQUIDITY)
      .sort((a, b) => b.liquidity.usd - a.liquidity.usd)[0];
    const usd = +pool?.priceUsd;
    if (!(usd > 0)) throw new Error('no pool to price $FRUNK by');
    await redis(['SET', 'mem:price', JSON.stringify({ usd, at: Date.now() }), 'EX', PRICE_KEPT]);
    return usd;
  } catch (e) {
    if (!last) throw e;
    console.error('members price:', e.message);
    return last.usd;
  }
}
