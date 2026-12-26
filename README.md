# iceroot-ops

Zero-dependency Node.js (>= 22) CLI for **IceRoot Public Testnet** operators, builders, and contributors.

## Features

- **`status`** — Live testnet height, finalized height, finality lag, round, active seats, and Heartwood Core release.
- **`validators [query]`** — Top-53 seated validator cutoff tracker, offline seated count, and validator search by name or `tice1...` address.
- **`account <address>`** — Live account balances (formatted with exact decimals), nonce, and authentication state.
- **`assets`** — List native assets registered on IceRoot Testnet.
- **`bounties`** — Live Community Rewards budget, weekly allowance remaining, and recent payouts from `iceroot.com/discord-bounties.json`.
- **`validate-csv <file>`** — Pre-flight validator for Seedbed batch distribution CSVs (enforces IceRoot's 256-recipient cap, Bech32m address format, uniqueness, and exact decimal precision).

## Usage

```bash
node bin/iceroot-ops.mjs status
node bin/iceroot-ops.mjs validators
node bin/iceroot-ops.mjs validators fnoufnou
node bin/iceroot-ops.mjs account tice1uuf03np9z063zn5tgtv0zqg0t73ajfxrhpnnhh6v0hgzm35kw0ushgrf86
node bin/iceroot-ops.mjs assets
node bin/iceroot-ops.mjs bounties
node bin/iceroot-ops.mjs validate-csv recipients.csv --decimals 6
```

Add `--json` to any command for machine-readable output.

## Tests

```bash
npm test
```

## License

Apache-2.0
