// GlobalBoost chain parameters (GlobalBoost-Y 25.x, src/kernel/chainparams.cpp).
// Mirrors crates/bsty-chain/src/params.rs; both are tested against the same vectors.

export type Network = 'mainnet' | 'testnet' | 'signet' | 'regtest';

export interface ChainParams {
  network: Network;
  p2pkh: number;
  p2sh: number;
  wif: number;
  /** WIF version bytes written by GlobalBoost-Y 0.16 / 0.17. Read, never written. */
  legacyWif: number[];
  hrp: string;
  rpcPort: number;
  ticker: string;
  uriScheme: string;
}

export const PARAMS: Record<Network, ChainParams> = {
  mainnet: { network: 'mainnet', p2pkh: 77, p2sh: 139, wif: 0x80, legacyWif: [0xd0, 0xcd], hrp: 'gb', rpcPort: 8225, ticker: 'BSTY', uriScheme: 'globalboost' },
  testnet: { network: 'testnet', p2pkh: 65, p2sh: 196, wif: 193, legacyWif: [], hrp: 'tb', rpcPort: 18225, ticker: 'tBSTY', uriScheme: 'globalboost' },
  signet: { network: 'signet', p2pkh: 111, p2sh: 196, wif: 239, legacyWif: [], hrp: 'tb', rpcPort: 38225, ticker: 'sBSTY', uriScheme: 'globalboost' },
  regtest: { network: 'regtest', p2pkh: 111, p2sh: 196, wif: 239, legacyWif: [], hrp: 'gbrt', rpcPort: 18443, ticker: 'rBSTY', uriScheme: 'globalboost' },
};

/** Bitcoin mainnet prefixes. Used only by tests to check encoders against published vectors. */
export const BITCOIN_FOR_TESTS: ChainParams = {
  network: 'mainnet', p2pkh: 0, p2sh: 5, wif: 0x80, legacyWif: [], hrp: 'bc', rpcPort: 8332, ticker: 'BTC', uriScheme: 'bitcoin',
};

export const BOOSTS_PER_COIN = 100_000_000n;
