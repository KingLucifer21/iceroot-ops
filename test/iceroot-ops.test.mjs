import test from 'node:test';
import assert from 'node:assert/strict';
import { validateSeedbedCsv, parseAmountToUnits, formatUnits } from '../src/csv.mjs';
import { analyzeValidators, fetchAccount, fetchAssets } from '../src/api.mjs';
import { matchDiscordCases, runTick } from '../bin/iceroot-watcher.mjs';

test('parseAmountToUnits and formatUnits handle exact decimals', () => {
  assert.equal(parseAmountToUnits('12.34', 6), 12340000n);
  assert.equal(formatUnits(12340000n, 6), '12.34');
  assert.throws(() => parseAmountToUnits('1.234', 2), /exceeds 2 decimal places/);
  assert.throws(() => parseAmountToUnits('0', 2), /out of range/);
});

test('validateSeedbedCsv enforces 256 limit, uniqueness, and address format', () => {
  const addr1 = 'tice1uuf03np9z063zn5tgtv0zqg0t73ajfxrhpnnhh6v0hgzm35kw0ushgrf86';
  const addr2 = 'tice1rnyxn9k2kxa28fzrszd0qz65v3lvcw0csuf5rqk3w9w674ekutts2vna7c';
  const csv = `address,amount\n${addr1},100.5\n${addr2},25\n`;
  const ok = validateSeedbedCsv(csv, { decimals: 2 });
  assert.equal(ok.valid, true);
  assert.equal(ok.recipientCount, 2);
  assert.equal(ok.totalFormatted, '125.5');

  const dup = validateSeedbedCsv(`${addr1},10\n${addr1},20\n`, { decimals: 2 });
  assert.equal(dup.valid, false);
  assert.match(dup.errors[0], /duplicate recipient/);

  const tooMany = Array.from({ length: 257 }, (_, i) => {
    const suffix = String(i).padStart(4, '0');
    return `tice1${'a'.repeat(54)}${suffix},1`;
  }).join('\n');
  const overLimit = validateSeedbedCsv(tooMany, { decimals: 0 });
  assert.equal(overLimit.valid, false);
  assert.match(overLimit.errors[0], /exceeds IceRoot batch limit of 256/);
});

test('analyzeValidators identifies rank 53 cutoff and matches queries', () => {
  const mock = [
    { name: 'alpha', address: 'tice1' + 'a'.repeat(58), ranking: { rank: 53, seated: true, vote_weight: (350n * 10n ** 18n).toString(), voters: 12 }, terms: { share_basis_points: 5000 }, vote_offline: false },
    { name: 'beta', address: 'tice1' + 'b'.repeat(58), ranking: { rank: 54, seated: false, vote_weight: (310n * 10n ** 18n).toString(), voters: 5 }, terms: { share_basis_points: 2500 }, vote_offline: true },
  ];
  const report = analyzeValidators(mock, 'alpha');
  assert.equal(report.seatedCount, 1);
  assert.equal(report.cutoffRank53.name, 'alpha');
  assert.equal(report.cutoffRank53.voteWeightRoot, 350);
  assert.equal(report.runnerUpRank54.name, 'beta');
  assert.equal(report.matches.length, 1);
});

test('fetchAccount and fetchAssets format balances and native assets', async () => {
  const mockFetch = async (url) => ({
    ok: true,
    json: async () => {
      if (url.endsWith('/account/details')) {
        return {
          address: 'tice1' + 'a'.repeat(58),
          exists: true,
          nonce: '2',
          mempool_nonce: '2',
          authentication: { state: 'key' },
          balances: [
            {
              currency: { symbol: 'tROOT', decimals: 18, metadata: { asset_id: '0'.repeat(64) } },
              value: '50000000000000000000',
            },
          ],
        };
      }
      return {
        assets: [
          {
            name: 'Demo Token',
            currency: { symbol: 'DEMO', decimals: 2, metadata: { asset_id: '1'.repeat(64) } },
          },
        ],
      };
    },
  });

  const acct = await fetchAccount('tice1' + 'a'.repeat(58), {}, mockFetch);
  assert.equal(acct.exists, true);
  assert.equal(acct.balances[0].symbol, 'tROOT');
  assert.equal(acct.balances[0].formatted, '50');

  const assets = await fetchAssets({}, mockFetch);
  assert.equal(assets.length, 1);
  assert.equal(assets[0].symbol, 'DEMO');
  assert.equal(assets[0].decimals, 2);
});

test('matchDiscordCases detects handles case-insensitively and runTick suppresses single transient errors', async () => {
  const cases = [
    { id: 59, name: 'ucokgaming_21', amount_root: 150, title: 'Reports' },
    { id: 58, name: 'other', amount_root: 10, title: 'Other' },
  ];
  const matched = matchDiscordCases(cases);
  assert.equal(matched.length, 1);
  assert.equal(matched[0].id, 59);

  const logged = [];
  const logFn = async (type, message) => {
    const e = { type, message };
    logged.push(e);
    return e;
  };
  const failFetch = async () => {
    throw new Error('timeout');
  };
  const state = { tick: 0 };

  await runTick(state, { dryRun: true, fetchImpl: failFetch, logFn });
  assert.equal(logged.length, 0); // suppressed on 1st failure
  await runTick(state, { dryRun: true, fetchImpl: failFetch, logFn });
  assert.equal(logged.length, 0); // suppressed on 2nd failure
  await runTick(state, { dryRun: true, fetchImpl: failFetch, logFn });
  assert.ok(logged.some((e) => e.type === 'ERROR_TESTNET_API')); // fires on 3rd consecutive failure
});
