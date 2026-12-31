import { mkdir, readFile, writeFile, appendFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const STATE_PATH = join(ROOT, '.watcher-state.json');
const STATUS_PATH = join(ROOT, 'watcher-status.json');
const EVENTS_PATH = join(ROOT, 'watcher-events.jsonl');

const INTERVAL_MS = 60_000;
const ORG_EVENTS_EVERY_N_TICKS = 5; // 12 req/hr max (safe under 60/hr unauth cap)
const MY_ITEMS_EVERY_N_TICKS = 10; // 6 req/hr max
const PROGRAMS_EVERY_N_TICKS = 30; // 2 req/hr max
const ERROR_ALERT_STREAK = 3;
const TRACKED_HANDLES_RE = /kinglucifer21|ucokgaming_21|rakasiwi2109|196783728/i;

async function loadJson(path, fallback) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return fallback;
  }
}

export async function fetchWithEtag(url, etag, fetchImpl = fetch) {
  const headers = { 'User-Agent': 'iceroot-ops-watcher/2.0' };
  if (etag) headers['If-None-Match'] = etag;
  const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(10_000) });
  if (res.status === 304) return { notModified: true, etag, data: null };
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
  return {
    notModified: false,
    etag: res.headers.get('etag') ?? etag ?? null,
    data: await res.json(),
  };
}

async function postJson(url, body, fetchImpl = fetch) {
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
  return res.json();
}

export function matchDiscordCases(cases = []) {
  return cases.filter((c) => {
    const hay = `${c.name ?? ''} ${c.title ?? ''} ${c.notes ?? ''} ${c.handle ?? ''}`;
    return TRACKED_HANDLES_RE.test(hay);
  });
}

async function recordTransientError(state, events, logFn, key, eventType, errMsg) {
  state.errorStreaks ??= {};
  const next = (state.errorStreaks[key] ?? 0) + 1;
  state.errorStreaks[key] = next;
  if (next === ERROR_ALERT_STREAK || (next > ERROR_ALERT_STREAK && next % 15 === 0)) {
    events.push(await logFn(eventType, `${errMsg} (streak=${next})`));
  }
}

async function clearTransientError(state, events, logFn, key, recoverType) {
  state.errorStreaks ??= {};
  const prev = state.errorStreaks[key] ?? 0;
  if (prev >= ERROR_ALERT_STREAK) {
    events.push(await logFn(recoverType, `${key} recovered after ${prev} failed ticks`));
  }
  state.errorStreaks[key] = 0;
}

export async function runTick(state, opts = {}) {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const logFn =
    opts.logFn ??
    (async (type, message, data = {}) => {
      const entry = { ts: new Date().toISOString(), type, message, ...data };
      await appendFile(EVENTS_PATH, JSON.stringify(entry) + '\n', 'utf8');
      return entry;
    });

  const events = [];
  const tick = (state.tick ?? 0) + 1;
  state.tick = tick;
  state.etags ??= {};
  state.lastSeen ??= {};
  state.errorStreaks ??= {};

  // 1. IceRoot Testnet status (every 1 min)
  try {
    const net = await postJson(
      'https://api-testnet.iceroot.com/api/network/status',
      { network_identifier: { blockchain: 'iceroot', network: 'testnet' } },
      fetchImpl
    );
    await clearTransientError(state, events, logFn, 'testnetApi', 'RECOVERED_TESTNET_API');
    const height = net.current_block_identifier?.index ?? 0;
    const finalized = net.metadata?.finalized_height ?? 0;
    const release = net.metadata?.release ?? null;
    const lag = height - finalized;

    if (state.lastSeen.release && state.lastSeen.release !== release) {
      events.push(await logFn('RELEASE_CHANGE', `Testnet release changed: ${state.lastSeen.release} -> ${release}`));
    }
    if (lag > 200) {
      events.push(await logFn('HIGH_FINALITY_LAG', `Finality lag is ${lag} blocks (tip #${height}, finalized #${finalized})`));
    }
    if (state.lastSeen.height && height <= state.lastSeen.height) {
      events.push(await logFn('CHAIN_STALL', `Block height did not advance (#${height})`));
    }
    state.lastSeen.height = height;
    state.lastSeen.finalized = finalized;
    state.lastSeen.release = release;
    state.lastSeen.lag = lag;
  } catch (err) {
    await recordTransientError(state, events, logFn, 'testnetApi', 'ERROR_TESTNET_API', err.message);
  }

  // 2. Discord community bounties & user matches (every 1 min, ETag)
  try {
    const b = await fetchWithEtag('https://iceroot.com/discord-bounties.json', state.etags.bounties, fetchImpl);
    await clearTransientError(state, events, logFn, 'bountiesJson', 'RECOVERED_BOUNTIES_JSON');
    if (!b.notModified && b.data) {
      state.etags.bounties = b.etag;
      const cases = b.data.cases ?? [];
      const latest = cases[0] ?? null;
      const latestId = latest?.id ?? null;
      if (state.lastSeen.bountyCaseId && latestId && latestId !== state.lastSeen.bountyCaseId) {
        events.push(await logFn('NEW_BOUNTY_PAYOUT', `#${latest.id} +${latest.amount_root} ROOT -> ${latest.name}: ${latest.title}`));
      }
      const userMatches = matchDiscordCases(cases);
      const userTotal = userMatches.reduce((sum, c) => sum + Number(c.amount_root ?? 0), 0);
      if (
        state.lastSeen.userBountyCount !== undefined &&
        userMatches.length > state.lastSeen.userBountyCount
      ) {
        events.push(
          await logFn('USER_BOUNTY_PAYOUT', `Discord bounty payout matched! Total=${userTotal} ROOT`, {
            matches: userMatches.slice(0, 5),
          })
        );
      }
      state.lastSeen.bountyCaseId = latestId;
      state.lastSeen.bountyRemaining = b.data.remaining_root;
      state.lastSeen.weeklyRemaining = b.data.weekly_remaining_root;
      state.lastSeen.userBountyCount = userMatches.length;
      state.lastSeen.userBountyRoot = userTotal;
    }
  } catch (err) {
    await recordTransientError(state, events, logFn, 'bountiesJson', 'ERROR_BOUNTIES_JSON', err.message);
  }

  // 3. Node updates feed (every 1 min, ETag)
  try {
    const u = await fetchWithEtag('https://iceroot.com/node-updates.json', state.etags.nodeUpdates, fetchImpl);
    await clearTransientError(state, events, logFn, 'nodeUpdates', 'RECOVERED_NODE_UPDATES');
    if (!u.notModified && u.data) {
      state.etags.nodeUpdates = u.etag;
      const latestObj = u.data.latest?.testnet ?? u.data.entries?.[0] ?? null;
      const latest = JSON.stringify(latestObj);
      if (state.lastSeen.nodeUpdate && state.lastSeen.nodeUpdate !== latest) {
        events.push(await logFn('NODE_UPDATE', `New node-updates.json entry: ${latestObj?.tag ?? 'updated'}`, { latest: latestObj }));
      }
      state.lastSeen.nodeUpdate = latest;
    }
  } catch (err) {
    await recordTransientError(state, events, logFn, 'nodeUpdates', 'ERROR_NODE_UPDATES', err.message);
  }

  // 4. Org-wide GitHub activity feed across ALL repos (1 ETag request every 5 ticks)
  if (!state.lastSeen.lastOrgEventId || tick % ORG_EVENTS_EVERY_N_TICKS === 0) {
    try {
      const evRes = await fetchWithEtag(
        'https://api.github.com/orgs/iceroot-network/events?per_page=30',
        state.etags.orgEvents,
        fetchImpl
      );
      await clearTransientError(state, events, logFn, 'orgEvents', 'RECOVERED_GITHUB_ORG_EVENTS');
      if (!evRes.notModified && Array.isArray(evRes.data) && evRes.data.length > 0) {
        state.etags.orgEvents = evRes.etag;
        const prevId = state.lastSeen.lastOrgEventId;
        const newestId = evRes.data[0].id;
        if (prevId) {
          for (const ev of evRes.data) {
            if (ev.id === prevId) break;
            const repo = (ev.repo?.name ?? '').replace('iceroot-network/', '');
            if (ev.type === 'IssuesEvent' && ev.payload?.action === 'opened') {
              const iss = ev.payload.issue;
              events.push(await logFn('NEW_GITHUB_ISSUE', `[${repo}] #${iss.number}: ${iss.title}`, { url: iss.html_url }));
            } else if (ev.type === 'PullRequestEvent' && ['opened', 'closed'].includes(ev.payload?.action)) {
              const pr = ev.payload.pull_request;
              const act = pr.merged ? 'merged' : ev.payload.action;
              events.push(await logFn('ORG_PR_EVENT', `[${repo}] PR #${pr.number} ${act}: ${pr.title}`, { url: pr.html_url }));
            } else if (ev.type === 'ReleaseEvent' && ev.payload?.action === 'published') {
              events.push(await logFn('GITHUB_RELEASE', `[${repo}] Release ${ev.payload.release?.tag_name}`));
            }
          }
        }
        state.lastSeen.lastOrgEventId = newestId;
      }
    } catch (err) {
      await recordTransientError(state, events, logFn, 'orgEvents', 'ERROR_GITHUB_ORG_EVENTS', err.message);
    }
  }

  // 5. All PRs & Issues authored by KingLucifer21 across iceroot-network (every 10 ticks)
  if (!state.lastSeen.myItemsMap || tick % MY_ITEMS_EVERY_N_TICKS === 0) {
    try {
      const srch = await fetchWithEtag(
        'https://api.github.com/search/issues?q=org:iceroot-network+author:KingLucifer21&sort=updated&order=desc&per_page=30',
        state.etags.myItems,
        fetchImpl
      );
      await clearTransientError(state, events, logFn, 'myItems', 'RECOVERED_MY_ITEMS');
      if (!srch.notModified && Array.isArray(srch.data?.items)) {
        state.etags.myItems = srch.etag;
        const prevMap = state.lastSeen.myItemsMap ?? {};
        const nextMap = {};
        const summary = [];
        for (const item of srch.data.items) {
          const repo = item.repository_url.split('/').pop();
          const key = `${repo}#${item.number}`;
          const labels = (item.labels ?? []).map((l) => l.name).sort().join(',');
          const sig = `${item.state}:${Boolean(item.pull_request?.merged_at)}:${item.comments}:${labels}`;
          nextMap[key] = sig;
          if (prevMap[key] && prevMap[key] !== sig) {
            events.push(
              await logFn('MY_ITEM_UPDATED', `${key} changed: ${prevMap[key]} -> ${sig}`, {
                url: item.html_url,
                title: item.title,
              })
            );
          }
          summary.push({
            id: key,
            kind: item.pull_request ? 'PR' : 'ISSUE',
            state: item.pull_request?.merged_at ? 'merged' : item.state,
            comments: item.comments,
            labels,
            updatedAt: item.updated_at,
          });
        }
        state.lastSeen.myItemsMap = nextMap;
        state.lastSeen.myItemsSummary = summary;
      }
    } catch (err) {
      await recordTransientError(state, events, logFn, 'myItems', 'ERROR_MY_ITEMS', err.message);
    }
  }

  // 6. Programs repo formal entries directory check (every 30 ticks)
  if (!state.lastSeen.programEntries || tick % PROGRAMS_EVERY_N_TICKS === 0) {
    try {
      const ent = await fetchWithEtag(
        'https://api.github.com/repos/iceroot-network/programs/contents/entries',
        state.etags.programEntries,
        fetchImpl
      );
      await clearTransientError(state, events, logFn, 'programEntries', 'RECOVERED_PROGRAMS');
      if (!ent.notModified && Array.isArray(ent.data)) {
        state.etags.programEntries = ent.etag;
        const files = ent.data.filter((f) => f.type === 'file' && f.name.endsWith('.json')).map((f) => f.name).sort();
        const prev = state.lastSeen.programEntries ?? [];
        if (prev.length > 0) {
          const added = files.filter((f) => !prev.includes(f));
          if (added.length > 0) {
            events.push(await logFn('NEW_PROGRAM_ENTRIES', `New entries in iceroot-network/programs: ${added.join(', ')}`, { added }));
          }
        }
        state.lastSeen.programEntries = files;
      }
    } catch (err) {
      await recordTransientError(state, events, logFn, 'programEntries', 'ERROR_PROGRAMS', err.message);
    }
  }

  state.lastTickAt = new Date().toISOString();
  state.totalEvents = (state.totalEvents ?? 0) + events.length;

  if (!opts.dryRun) {
    await writeFile(STATE_PATH, JSON.stringify(state, null, 2), 'utf8');
    await writeFile(
      STATUS_PATH,
      JSON.stringify(
        {
          version: 2,
          updatedAt: state.lastTickAt,
          tick: state.tick,
          testnet: {
            height: state.lastSeen.height,
            finalized: state.lastSeen.finalized,
            lag: state.lastSeen.lag,
            release: state.lastSeen.release,
          },
          bounties: {
            remainingRoot: state.lastSeen.bountyRemaining,
            weeklyRemainingRoot: state.lastSeen.weeklyRemaining,
            latestCaseId: state.lastSeen.bountyCaseId,
            userMatches: state.lastSeen.userBountyCount ?? 0,
            userRoot: state.lastSeen.userBountyRoot ?? 0,
          },
          programEntriesCount: (state.lastSeen.programEntries ?? []).length,
          myItems: state.lastSeen.myItemsSummary ?? [],
          errorStreaks: state.errorStreaks,
          newEventsThisTick: events.length,
          totalEvents: state.totalEvents,
        },
        null,
        2
      ),
      'utf8'
    );
  }

  return { state, events };
}

async function main() {
  const once = process.argv.includes('--once');
  await mkdir(ROOT, { recursive: true });
  let state = await loadJson(STATE_PATH, {});
  await runTick(state);
  if (once) return;

  setInterval(async () => {
    try {
      const res = await runTick(state);
      state = res.state;
    } catch (err) {
      const entry = { ts: new Date().toISOString(), type: 'WATCHER_FATAL', message: err.message };
      await appendFile(EVENTS_PATH, JSON.stringify(entry) + '\n', 'utf8').catch(() => {});
    }
  }, INTERVAL_MS);
}

const isEntrypoint =
  process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isEntrypoint) {
  main();
}
