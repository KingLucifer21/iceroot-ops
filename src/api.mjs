import { formatUnits } from './csv.mjs';

const DEFAULT_RELAY = 'https://api-testnet.iceroot.com/api';
const DEFAULT_SITE = 'https://iceroot.com';

async function postJson(url, body, fetchImpl = fetch) {
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from ${url}`);
  }
  return res.json();
}

async function getJson(url, fetchImpl = fetch) {
  const res = await fetchImpl(url, {
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from ${url}`);
  }
  return res.json();
}

export async function fetchNetworkStatus({ relay = DEFAULT_RELAY, network = 'testnet' } = {}, fetchImpl = fetch) {
  const data = await postJson(
    `${relay}/network/status`,
    { network_identifier: { blockchain: 'iceroot', network } },
    fetchImpl
  );
  const height = data.current_block_identifier?.index ?? null;
  const finalized = data.metadata?.finalized_height ?? null;
  return {
    network,
    chainId: data.metadata?.chain_id ?? null,
    release: data.metadata?.release ?? null,
    softwareVersion: data.metadata?.software_version ?? null,
    round: data.metadata?.round ?? null,
    seats: data.metadata?.seats ?? null,
    height,
    finalizedHeight: finalized,
    finalityLag: height !== null && finalized !== null ? height - finalized : null,
    synced: Boolean(data.sync_status?.synced),
    timestamp: data.current_block_timestamp ?? null,
  };
}

export function analyzeValidators(validators, query = null) {
  const sorted = [...validators].sort((a, b) => (a.ranking?.rank ?? 99999) - (b.ranking?.rank ?? 99999));
  const seated = sorted.filter((v) => v.ranking?.seated);
  const cutoffValidator = seated.at(-1) ?? null;
  const firstUnseated = sorted.find((v) => !v.ranking?.seated) ?? null;
  const offlineSeated = seated.filter((v) => v.vote_offline);

  const toSummary = (v) => ({
    rank: v.ranking?.rank ?? null,
    seated: Boolean(v.ranking?.seated),
    name: v.name ?? '(unnamed)',
    address: v.address,
    voteWeightRoot: v.ranking?.vote_weight ? Number((BigInt(v.ranking.vote_weight) / 10n ** 16n)) / 100 : 0,
    voters: v.ranking?.voters ?? 0,
    sharePct: v.terms?.share_basis_points != null ? v.terms.share_basis_points / 100 : null,
    release: v.attestation?.release ?? null,
    offline: Boolean(v.vote_offline),
  });

  let matches = [];
  if (query) {
    const q = query.toLowerCase();
    matches = sorted
      .filter((v) => (v.name ?? '').toLowerCase().includes(q) || (v.address ?? '').toLowerCase() === q)
      .map(toSummary);
  }

  return {
    totalRegistered: sorted.length,
    seatedCount: seated.length,
    cutoffRank53: cutoffValidator ? toSummary(cutoffValidator) : null,
    runnerUpRank54: firstUnseated ? toSummary(firstUnseated) : null,
    offlineSeatedCount: offlineSeated.length,
    offlineSeated: offlineSeated.map(toSummary),
    matches,
  };
}

export async function fetchValidators({ relay = DEFAULT_RELAY, network = 'testnet' } = {}, fetchImpl = fetch) {
  const data = await postJson(
    `${relay}/validator/list`,
    { network_identifier: { blockchain: 'iceroot', network } },
    fetchImpl
  );
  return data.validators ?? [];
}

export async function fetchBounties({ site = DEFAULT_SITE } = {}, fetchImpl = fetch) {
  const [bounties, updates] = await Promise.all([
    getJson(`${site}/discord-bounties.json`, fetchImpl),
    getJson(`${site}/node-updates.json`, fetchImpl).catch(() => null),
  ]);
  return {
    updatedAt: bounties.updated_at,
    budgetRoot: bounties.budget_root,
    remainingRoot: bounties.remaining_root,
    weeklyLimitRoot: bounties.weekly_limit_root,
    weeklyRemainingRoot: bounties.weekly_remaining_root,
    totalCases: (bounties.cases ?? []).length,
    recentCases: (bounties.cases ?? []).slice(0, 5).map((c) => ({
      id: c.id,
      amountRoot: c.amount_root,
      bonusRoot: c.bonus_root,
      category: c.category,
      name: c.name,
      title: c.title,
    })),
    latestNodeUpdate: updates?.updates?.[0] ?? updates?.latest ?? null,
  };
}

export async function fetchAccount(address, { relay = DEFAULT_RELAY, network = 'testnet' } = {}, fetchImpl = fetch) {
  const data = await postJson(
    `${relay}/account/details`,
    {
      network_identifier: { blockchain: 'iceroot', network },
      account_identifier: { address },
      include_keys: true,
    },
    fetchImpl
  );
  const balances = (data.balances ?? []).map((b) => {
    const decimals = b.currency?.decimals ?? 18;
    const raw = b.value ?? '0';
    return {
      symbol: b.currency?.symbol ?? 'UNKNOWN',
      assetId: b.currency?.metadata?.asset_id ?? null,
      decimals,
      raw,
      formatted: formatUnits(BigInt(raw), decimals),
    };
  });
  return {
    address: data.address ?? address,
    exists: Boolean(data.exists),
    nonce: data.nonce ?? '0',
    mempoolNonce: data.mempool_nonce ?? data.nonce ?? '0',
    authState: data.authentication?.state ?? 'none',
    balances,
  };
}

export async function fetchAssets({ relay = DEFAULT_RELAY, network = 'testnet', limit = 100, offset = 0 } = {}, fetchImpl = fetch) {
  const data = await postJson(
    `${relay}/asset/list`,
    { network_identifier: { blockchain: 'iceroot', network }, limit, offset },
    fetchImpl
  );
  return (data.assets ?? []).map((a) => {
    const decimals = a.currency?.decimals ?? 0;
    const rawSupply = a.supply ?? a.currency?.metadata?.supply ?? '0';
    return {
      symbol: a.currency?.symbol ?? '?',
      name: a.name ?? a.currency?.metadata?.name ?? '(unnamed)',
      assetId: a.currency?.metadata?.asset_id ?? null,
      decimals,
      supply: rawSupply !== '0' ? formatUnits(BigInt(rawSupply), decimals) : '0',
    };
  });
}
