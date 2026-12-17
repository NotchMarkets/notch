// Everything that differs between a laptop, a test and production, read once.
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), CLIENT = path.join(ROOT, 'client');
const env = process.env;
const readJson = (f) => { try { return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : {}; } catch (e) { console.error(`cannot read ${f}: ${e.message}`); return {}; } };
export const isAddr = (a) => typeof a === 'string' && /^0x[0-9a-fA-F]{40}$/.test(a);

export const NAME = 'NOTCH', TICKER = '$NOTCH';
export const PORT = +(env.PORT || 8394);

// Elysium, an Arbitrum chain that settles to HyperEVM, with HYPE as gas
export const CHAIN_ID = +(env.CHAIN_ID || 99901), MAINNET = CHAIN_ID === 99901;
export const NETWORK = env.NETWORK || (MAINNET ? 'Elysium' : 'Local chain');
/** One or more RPC addresses, comma separated: when one refuses, the next is asked. The default is public and needs no key. */
export const RPC_URLS = (env.RPC_URL || 'https://rpc.elysium.kinetiq.xyz').split(',').map((s) => s.trim()).filter(Boolean);
/** The address browsers and wallets are given. Keep provider keys out of it. */
export const PUBLIC_RPC = env.PUBLIC_RPC_URL || (MAINNET ? 'https://rpc.elysium.kinetiq.xyz' : RPC_URLS[0]);
export const EXPLORER = (env.EXPLORER ?? (MAINNET ? 'https://elysium.kinetiq.xyz/explorer' : '')).replace(/\/$/, '');

// contract addresses: written by scripts/deploy.mjs, or given as environment variables
const dep = readJson(path.join(ROOT, 'deployments', CHAIN_ID + '.json'));
const pick = (name, key) => (isAddr(env[name]) ? env[name] : isAddr(dep[key]) ? dep[key] : '');
export const BOOK = pick('BOOK_ADDR', 'book'), ORACLE = pick('ORACLE_ADDR', 'oracle'), QFACTORY = pick('QFACTORY_ADDR', 'qfactory');
export const START_BLOCK = +(env.START_BLOCK || dep.block || 0);

// project.json is the one place for what only the owner can fill in: domain, X account, repository, token address
const own = readJson(path.join(ROOT, 'project.json'));
const matching = (v, re) => (re.test(v || '') ? v : '');
export const SITE = matching((env.SITE_URL || own.site || '').replace(/\/$/, ''), /^https?:\/\/[A-Za-z0-9.-]+(:\d+)?$/);
export const X_URL = matching(env.X_URL || own.x, /^https:\/\/(x|twitter)\.com\/[A-Za-z0-9_]{1,15}$/);
export const GH_URL = matching(env.GH_URL || own.repo, /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/);
export const TOKEN = isAddr(env.NOTCH_TOKEN) ? env.NOTCH_TOKEN : isAddr(own.token) ? own.token : '';

/** Optional file that remembers the titles of settled markets between restarts. */
export const DATA_PATH = env.DATA_PATH || '';
export const num = (name, fallback) => { const v = env[name]; return v === undefined || v === '' || !Number.isFinite(+v) ? fallback : +v; };
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
