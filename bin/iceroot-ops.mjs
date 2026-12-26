#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { validateSeedbedCsv } from '../src/csv.mjs';
import {
  analyzeValidators,
  fetchAccount,
  fetchAssets,
  fetchBounties,
  fetchNetworkStatus,
  fetchValidators,
} from '../src/api.mjs';

function usage() {
  console.log(`iceroot-ops — IceRoot Testnet & Validator Operations CLI

Usage:
  iceroot-ops status [--json]
  iceroot-ops validators [name_or_address] [--json]
  iceroot-ops account <tice1_address> [--json]
  iceroot-ops assets [--json]
  iceroot-ops bounties [--json]
  iceroot-ops validate-csv <path> [--decimals 18] [--prefix tice] [--json]
`);
}

function getFlag(args, name, fallback = null) {
  const idx = args.indexOf(name);
  if (idx === -1 || idx + 1 >= args.length) return fallback;
  return args[idx + 1];
}

async function main() {
  const args = process.argv.slice(2);
  const cmd = args[0];
  const asJson = args.includes('--json');

  if (!cmd || cmd === '--help' || cmd === '-h') {
    usage();
    process.exit(0);
  }

  if (cmd === 'status') {
    const status = await fetchNetworkStatus();
    if (asJson) return console.log(JSON.stringify(status, null, 2));
    console.log(`IceRoot ${status.network} (chain_id ${status.chainId}) | ${status.release}`);
    console.log(`Height: #${status.height} | Finalized: #${status.finalizedHeight} (lag: ${status.finalityLag} blocks)`);
    console.log(`Round: ${status.round} | Seated validators: ${status.seats} | Synced: ${status.synced}`);
    return;
  }

  if (cmd === 'validators') {
    const query = args[1] && !args[1].startsWith('--') ? args[1] : null;
    const list = await fetchValidators();
    const report = analyzeValidators(list, query);
    if (asJson) return console.log(JSON.stringify(report, null, 2));
    console.log(`Registered: ${report.totalRegistered} | Seated: ${report.seatedCount} | Offline seated: ${report.offlineSeatedCount}`);
    if (report.cutoffRank53) {
      console.log(`Cutoff #${report.cutoffRank53.rank}: ${report.cutoffRank53.name} (${report.cutoffRank53.voteWeightRoot} tROOT, ${report.cutoffRank53.voters} voters)`);
    }
    if (report.runnerUpRank54) {
      console.log(`Next #${report.runnerUpRank54.rank}: ${report.runnerUpRank54.name} (${report.runnerUpRank54.voteWeightRoot} tROOT, ${report.runnerUpRank54.voters} voters)`);
    }
    if (report.matches.length) {
      console.log('\nMatches:');
      for (const m of report.matches) {
        console.log(`  #${m.rank} [${m.seated ? 'SEATED' : 'OUT'}] ${m.name} — ${m.voteWeightRoot} tROOT (${m.voters} voters, share ${m.sharePct ?? 'n/a'}%)`);
      }
    }
    return;
  }

  if (cmd === 'bounties') {
    const report = await fetchBounties();
    if (asJson) return console.log(JSON.stringify(report, null, 2));
    console.log(`Community Rewards (updated ${report.updatedAt})`);
    console.log(`Pool remaining: ${report.remainingRoot} / ${report.budgetRoot} ROOT`);
    console.log(`Weekly allowance: ${report.weeklyRemainingRoot} / ${report.weeklyLimitRoot} ROOT`);
    console.log('\nRecent cases:');
    for (const c of report.recentCases) {
      console.log(`  #${c.id} [${c.category}] +${c.amountRoot} ROOT -> ${c.name}: ${c.title}`);
    }
    return;
  }

  if (cmd === 'account') {
    const address = args[1];
    if (!address || address.startsWith('--')) {
      console.error('Error: provide an IceRoot address (e.g. tice1...)');
      process.exit(1);
    }
    const acct = await fetchAccount(address);
    if (asJson) return console.log(JSON.stringify(acct, null, 2));
    console.log(`Account: ${acct.address}`);
    console.log(`Exists: ${acct.exists} | Auth: ${acct.authState} | Nonce: ${acct.nonce} (mempool: ${acct.mempoolNonce})`);
    console.log('Balances:');
    if (!acct.balances.length) {
      console.log('  (none)');
    } else {
      for (const b of acct.balances) {
        console.log(`  ${b.symbol}: ${b.formatted}`);
      }
    }
    return;
  }

  if (cmd === 'assets') {
    const list = await fetchAssets();
    if (asJson) return console.log(JSON.stringify(list, null, 2));
    console.log(`Native Assets (${list.length}):`);
    for (const a of list) {
      console.log(`  ${a.symbol} (${a.name}) | decimals=${a.decimals} | id=${a.assetId}`);
    }
    return;
  }

  if (cmd === 'validate-csv') {
    const filePath = args[1];
    if (!filePath || filePath.startsWith('--')) {
      console.error('Error: provide a CSV file path');
      process.exit(1);
    }
    const decimals = Number(getFlag(args, '--decimals', '18'));
    const expectedPrefix = getFlag(args, '--prefix', 'tice');
    const content = await readFile(filePath, 'utf8');
    const result = validateSeedbedCsv(content, { decimals, expectedPrefix });
    if (asJson) return console.log(JSON.stringify(result, null, 2));
    console.log(`Valid: ${result.valid} | Recipients: ${result.recipientCount}/256 | Total: ${result.totalFormatted}`);
    for (const w of result.warnings) console.log(`WARN: ${w}`);
    for (const e of result.errors) console.error(`ERR:  ${e}`);
    if (!result.valid) process.exit(1);
    return;
  }

  console.error(`Unknown command: ${cmd}`);
  usage();
  process.exit(1);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
