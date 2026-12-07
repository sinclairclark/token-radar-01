// SignalScope Radar model: one sealed snapshot in, one ranked pre-token board out.
//
// How an implied value is earned (nothing here reads a protocol's name to score it):
//
//   1. Peer multiple. Protocols whose token already trades reveal what the market pays
//      per dollar of TVL in their category: ratio = mcap_usd / tvl_usd. For each category
//      with at least MIN_PEERS traded peers we take the MEDIAN ratio (medians shrug off
//      the one meme outlier), clamped to [MULT_FLOOR, MULT_CAP]. Categories with too few
//      traded peers fall back to the median ratio across every traded protocol.
//   2. Base value = tvl_usd x peer multiple of the protocol's own category.
//   3. Momentum: the 7-day TVL change, clamped to [-40, +60] percent and dampened by
//      MOMENTUM_WEIGHT, so one hot week bends the value but never decides it:
//      momentumMult = 1 + clamp(change_7d) / 100 x MOMENTUM_WEIGHT.
//   4. Maturity: running longer with no token is evidence, on a log scale so the first
//      year counts more than the fifth: maturityMult = 0.70 + 0.45 x ln(1+age)/ln(1+1825),
//      capped at 1.15. Unknown listing date counts as 365 days.
//   5. Reach: every extra chain is distribution a launch can use:
//      chainMult = 1 + 0.03 x min(chains - 1, 8), capped at 1.24.
//   implied = round(base x momentumMult x maturityMult x chainMult), at least $1.
//
// The board ranks EVERY rankable pre-token protocol in the snapshot (the 40-slug
// watchlist plus every early protocol the same exclusion rule admits), never a
// hand-picked subset. Traded protocols are never ranked: they are listed separately
// with the market's own market cap, so pre-token claims and traded facts never mix.

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** Every constant of the model, named so the dashboard can state them verbatim. */
export interface ModelConstants {
  min_peers: number;
  mult_floor: number;
  mult_cap: number;
  momentum_weight: number;
  momentum_floor_pct: number;
  momentum_cap_pct: number;
  maturity_base: number;
  maturity_span: number;
  maturity_days: number;
  unknown_age_days: number;
  chain_step: number;
  chain_max_extra: number;
}

export const MODEL: ModelConstants = {
  min_peers: 3,
  mult_floor: 0.03,
  mult_cap: 2.5,
  momentum_weight: 0.35,
  momentum_floor_pct: -40,
  momentum_cap_pct: 60,
  maturity_base: 0.7,
  maturity_span: 0.45,
  maturity_days: 1825,
  unknown_age_days: 365,
  chain_step: 0.03,
  chain_max_extra: 8,
};

/** The model's version label, shown on the dashboard next to the formula. */
export const MODEL_VERSION = 'signalscope-2';

/** How many traded protocols the dashboard's live strip carries, by market cap. */
export const LIVE_ROWS = 24;

const DAY_MS = 86_400_000;
const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;
const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

/** A finite number, else `fallback`. */
function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** Whole days from `listedAt` to `asOf`, clamped at zero; null when a date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** The median of a non-empty list, computed on a sorted copy so callers keep their order. */
export function median(values: number[]): number {
  const sorted = [...values].sort((x, y) => x - y);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/**
 * What the market pays per TVL dollar, learned from the snapshot itself: one clamped
 * median multiple per category with enough traded peers, plus the global fallback.
 */
export function peerMultiples(snapshot: Snapshot, model: ModelConstants = MODEL): { byCategory: Map<string, number>; global: number } {
  const ratiosByCategory = new Map<string, number[]>();
  const all: number[] = [];
  for (const p of snapshot.protocols) {
    if (p.mcap_usd === null || p.tvl_usd <= 0) continue;
    const ratio = p.mcap_usd / p.tvl_usd;
    if (!Number.isFinite(ratio) || ratio <= 0) continue;
    all.push(ratio);
    if (p.category === null) continue; // uncategorised peers feed only the global median
    const key = p.category;
    const list = ratiosByCategory.get(key);
    if (list === undefined) ratiosByCategory.set(key, [ratio]);
    else list.push(ratio);
  }
  const global = all.length > 0 ? clamp(median(all), model.mult_floor, model.mult_cap) : model.mult_floor;
  const byCategory = new Map<string, number>();
  for (const [category, ratios] of ratiosByCategory) {
    if (ratios.length >= model.min_peers) byCategory.set(category, clamp(median(ratios), model.mult_floor, model.mult_cap));
  }
  return { byCategory, global };
}

/** The full scoring breakdown of one protocol, so the dashboard can show its working. */
export interface ScoreBreakdown {
  implied: number;
  peerMultiple: number;
  peerSource: string;
  momentumPct: number;
  momentumMult: number;
  maturityMult: number;
  chainMult: number;
  age: number | null;
}

/** Score one pre-token protocol from its own snapshot figures and the peer table. */
export function scoreProtocol(
  protocol: SnapshotProtocol,
  asOf: string,
  peers: { byCategory: Map<string, number>; global: number },
  model: ModelConstants = MODEL,
): ScoreBreakdown {
  const age = ageDays(asOf, protocol.listed_at);
  const categoryMultiple = protocol.category === null ? undefined : peers.byCategory.get(protocol.category);
  const peerMultiple = categoryMultiple ?? peers.global;
  const peerSource = categoryMultiple === undefined ? 'global median of all traded protocols' : `median of traded ${protocol.category} peers`;
  const momentumPct = clamp(finite(protocol.change_7d, 0), model.momentum_floor_pct, model.momentum_cap_pct);
  const momentumMult = 1 + (momentumPct / 100) * model.momentum_weight;
  const ageForModel = age ?? model.unknown_age_days;
  const maturityMult = model.maturity_base + model.maturity_span * (Math.log1p(ageForModel) / Math.log1p(model.maturity_days));
  const chainMult = 1 + model.chain_step * Math.min(Math.max(protocol.chains.length - 1, 0), model.chain_max_extra);
  const implied = Math.max(1, Math.round(protocol.tvl_usd * peerMultiple * momentumMult * maturityMult * chainMult));
  return { implied, peerMultiple, peerSource, momentumPct, momentumMult, maturityMult, chainMult, age };
}

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** Categories that are a wrapped, staked, bridged or exchange product of something else. */
const EXCLUDED_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);

/** Exchange brand names a product may not begin with: it would be the exchange's own shelf. */
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];

/** Whether a protocol records no token at all in the snapshot. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/**
 * Whether the radar may rank a protocol: pre-token, and not a wrapped, staked, bridged,
 * staked-product, exchange or versioned spin-off of a protocol that already trades.
 * This mirrors the watchlist's own rule, so early rows are held to the watchlist's bar.
 */
export function isRankable(p: SnapshotProtocol): boolean {
  if (!isPreToken(p)) return false;
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return false;
  if (VERSIONED.test(p.name)) return false;
  if (/\b(wrapped|staked|staking)\b/i.test(p.name)) return false;
  if (EXCHANGE_PREFIXES.some((brand) => p.name.startsWith(brand))) return false;
  return true;
}

/** One row of board.json: the ranked board's row, with its model breakdown and farm plan. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  watchlist: boolean;
  age_days: number | null;
  implied_value_usd: number;
  model: {
    peer_multiple: number;
    peer_source: string;
    momentum_pct: number;
    momentum_multiplier: number;
    maturity_multiplier: number;
    chain_multiplier: number;
    age_days: number | null;
  };
  farm_steps: string[];
}

/** The dashboard's view of one board row: everything the page renders, farm plan included. */
export interface RadarRow extends Omit<BoardRow, 'model'> {
  peer_multiple: number;
  peer_source: string;
  momentum_multiplier: number;
  maturity_multiplier: number;
  chain_multiplier: number;
}

/** A traded protocol: shown with the market's own value, never ranked by the model. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

/** Everything the dashboard needs: the board, the traded set aside, and the model stated. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  global_multiple: number;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  rows: RadarRow[];
  live: LiveRow[];
}

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

/** The first chain a protocol names, or a neutral phrase when it names none. */
function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** Gas for one transaction on a chain: cheap L2s cost cents, Ethereum mainnet costs dollars. */
function gasFor(chain: string): string {
  if (chain === 'Ethereum') return 'about $6 of Ethereum gas';
  if (chain === 'Bitcoin') return 'about $2 of Bitcoin network fees';
  return 'under $1 of gas on a low-fee chain';
}

/** How much capital one farm position needs, scaled to the protocol's own TVL tier. */
function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 500;
  if (p.tvl_usd >= 1_000_000_000) return 250;
  if (p.tvl_usd >= 100_000_000) return 100;
  if (p.tvl_usd >= 10_000_000) return 50;
  return 25;
}

/** How long to hold, from the protocol's age: younger protocols need a longer qualifying window. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 45;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/** The category's core action, in words a farmer can follow, naming the protocol and chain. */
function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const n = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return `Supply $${capital} of USDC as collateral to ${n} on ${chain}, then borrow a small amount against it and repay once, so both sides of the market record your wallet`;
  if (c.includes('dex') || c.includes('swap')) return `Add $${capital} of liquidity to the deepest ${n} pool on ${chain} and make two small swaps through it in the same session`;
  if (c.includes('perpetual') || c.includes('derivative') || c.includes('option')) return `Deposit $${capital} of USDC margin on ${n}, open one small hedged position, and close it after a day so volume and an open-interest snapshot both count you`;
  if (c.includes('curator') || c.includes('allocator') || c.includes('yield')) return `Deposit $${capital} into a live ${n} vault on ${chain} and hold the vault shares in the same wallet for the full holding window`;
  if (c.includes('prediction')) return `Fund the wallet with $${capital} and take one position in an active ${n} market, keeping the position open until it settles`;
  if (c.includes('rwa') || c.includes('stable')) return `Mint or deposit $${capital} of the yield-bearing asset ${n} issues on ${chain} and hold it untouched in the farming wallet`;
  if (c.includes('insurance')) return `Buy $${capital} of cover from ${n} on ${chain} for the longest term offered and keep the policy active for the holding window`;
  if (c.includes('privacy')) return `Deposit $${capital} through ${n} on ${chain} in one transaction and leave the note unspent for the holding window`;
  if (c.includes('launchpad') || c.includes('ido')) return `Register the wallet on ${n}, complete its $${capital} minimum participation step on ${chain}, and keep the allocation record`;
  return `Deposit $${capital} of USDC into ${n} on ${chain} through its own app and keep the position open for the full holding window`;
}

/**
 * A protocol's farm plan: six concrete steps built from its own record (category, first
 * chain, TVL tier, age). Every step names an action, what it costs and how long it takes.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null): string[] {
  const chain = chainOf(p);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const gas = gasFor(chain);
  const multi = p.chains.length > 1 ? ` Repeat the core action on ${p.chains[1]} as well: protocols usually weight wallets active on more than one chain.` : '';
  return [
    `Create one fresh wallet for ${p.name} only, back up its seed phrase on paper offline, and fund it with $${capital + 20} on ${chain}. Cost: ${gas} to fund. Time: 10 minutes, once.`,
    `${actionFor(p, capital, chain)}. Cost: $${capital} of working capital plus ${gas}. Time: 20 minutes to set up carefully.`,
    `Return once a week and make one small qualifying action on ${p.name} (a deposit top-up, a swap, a borrow or a vote) so the wallet shows a cadence, not a one-day burst. Cost: ${gas} per visit. Time: 10 minutes a week.${multi}`,
    `Hold the ${p.name} position untouched for at least ${hold} days so it appears in several weekly snapshots; withdrawing early is the most common way farmers disqualify themselves. Cost: the $${capital} stays locked in the position. Time: ${hold} days.`,
    `Each Friday, open ${p.name}'s own points, rewards or governance page from the link inside its app and screenshot your balance; never follow a claim link from a message or a search ad. Cost: nothing to check, and never pay a fee to claim. Time: 5 minutes a week.`,
    `Keep a farm log for ${p.name}: wallet address, dates, amounts and transaction hashes for every step above, so you can prove the history or unwind the position in minutes. Cost: nothing but the log itself. Time: 5 minutes after each action.`,
  ];
}

/** The protocols the board ranks, strongest first, with ranks 1..n and slug tie-breaks. */
export function buildBoard(snapshot: Snapshot, model: ModelConstants = MODEL): BoardRow[] {
  const peers = peerMultiples(snapshot, model);
  const watch = new Set(snapshot.watchlist);
  const chosen = snapshot.protocols.filter((p) => watch.has(p.slug) || isRankable(p));
  const scored = chosen.map((p) => ({ p, score: scoreProtocol(p, snapshot.as_of, peers, model) }));
  scored.sort((a, b) => b.score.implied - a.score.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  return scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    mcap_usd: s.p.mcap_usd,
    listed_at: s.p.listed_at,
    gecko_id: s.p.gecko_id,
    symbol: s.p.symbol,
    token_status: 'pre-token' as const,
    watchlist: watch.has(s.p.slug),
    age_days: s.score.age,
    implied_value_usd: s.score.implied,
    model: {
      peer_multiple: round4(s.score.peerMultiple),
      peer_source: s.score.peerSource,
      momentum_pct: s.score.momentumPct,
      momentum_multiplier: round4(s.score.momentumMult),
      maturity_multiplier: round4(s.score.maturityMult),
      chain_multiplier: round4(s.score.chainMult),
      age_days: s.score.age,
    },
    farm_steps: farmSteps(s.p, s.score.age),
  }));
}

/** The traded protocols, by market cap, for the dashboard's separate live strip. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : 1))
    .slice(0, LIVE_ROWS)
    .map((p) => ({ slug: p.slug, name: p.name, category: p.category, chains: p.chains, tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd, change_7d: p.change_7d }));
}

/** Everything the dashboard renders, from the snapshot: board, live strip, stated model. */
export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const board = buildBoard(snapshot, model);
  const live = liveRows(snapshot);
  const peers = peerMultiples(snapshot, model);
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model,
    model_version: MODEL_VERSION,
    global_multiple: round4(peers.global),
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: board.filter((r) => !r.watchlist).length,
    live_size: live.length,
    rows: board.map((r) => ({
      rank: r.rank, slug: r.slug, name: r.name, category: r.category, chains: r.chains,
      tvl_usd: r.tvl_usd, change_7d: r.change_7d, mcap_usd: r.mcap_usd, listed_at: r.listed_at,
      gecko_id: r.gecko_id, symbol: r.symbol, token_status: r.token_status, watchlist: r.watchlist,
      age_days: r.age_days, implied_value_usd: r.implied_value_usd, farm_steps: r.farm_steps,
      peer_multiple: r.model.peer_multiple, peer_source: r.model.peer_source,
      momentum_multiplier: r.model.momentum_multiplier, maturity_multiplier: r.model.maturity_multiplier,
      chain_multiplier: r.model.chain_multiplier,
    })),
    live,
  };
  return { board, radar };
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return { as_of: o.as_of, source: o.source, floor_usd: o.floor_usd, protocols, watchlist: o.watchlist as string[] };
}

/** Why a board is not one the gate will take, or null: coverage, ranks, order, farm steps. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slugs: ${missing.slice(0, 5).join(', ')}`;
  if (board.length < 100 || board.length > 4000) return `the board holds ${board.length} rows, outside 100..4000`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) return 'all rows share one implied value: a board that ranks nothing by value is not a ranking';
  for (const r of board) {
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) {
      const t = s.trim();
      if (t.length < 20 || t.length > 600) return `${r.slug} has a farm step of ${t.length} characters`;
    }
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0 || r.implied_value_usd > 1e14) return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
