// Types shared with the Rust backend (src-tauri/src/commands). Amounts are integer boosts.

export type Boosts = number;
export type Network = 'mainnet' | 'testnet' | 'signet' | 'regtest';
export type Backend = 'local_node' | 'remote_node' | 'bundled_node';
export type TorMode = 'off' | 'builtin' | 'external';

export interface AppError {
  code: string;
  message: string;
  detail?: string | null;
}

export interface AppInfo {
  version: string;
  tor_embedded: boolean;
  platform: string;
  cpus: number;
  miner_bundled: boolean;
  node_bundled: boolean;
}

export interface Settings {
  version: number;
  first_run_done: boolean;
  node: {
    backend: Backend;
    network: Network;
    datadir: string;
    url: string;
    rpc_user: string;
    rpc_password: string;
    prune_mib: number;
    wallet: string;
  };
  tor: { mode: TorMode; external_proxy: string };
  appearance: {
    theme: 'dark' | 'light';
    font_scale: number;
    ui_scale: number;
    high_contrast: boolean;
    reduce_motion: boolean;
    advanced_mode: boolean;
    unit: 'BSTY' | 'boosts';
  };
  ordinals: { enabled: boolean; server_url: string; protect_inscriptions: boolean; broadcast_tor_only: boolean; default_postage: number };
  ai: { scope: 'this_computer' | 'local_network'; default_endpoint: string; default_model: string; web_search: boolean; searxng_url: string };
  miner: {
    threads: number; pool_url: string; pool_user: string; pool_password: string; cpu_priority: number;
    placement: Placement; cpu_list: string; hugepages: boolean; sweep_step_secs: number; last_sweep: SweepResult | null;
  };
  boostr: {
    enabled: boolean;
    confirm_before_open: boolean;
    /** Open rooms inside the wallet when this system and the room server allow it. */
    in_app: boolean;
    /** The room server (signaling), `https://host`. */
    server_url: string;
    /** Audio and video while Tor is on: relays only, or direct. */
    tor_media: 'relay' | 'direct';
    display_name: string;
    camera_on: boolean;
    microphone_on: boolean;
  };
  /** Privacy choices for every transaction. */
  privacy: { broadcast_tor_only: boolean; payjoin: boolean; payjoin_fallback: boolean };
}

/** Facts about how a room connects (bsty_rooms::policy::Note). The wording is in modules/boostr. */
export type RoomNote =
  | 'server_sees_ip' | 'signaling_over_tor' | 'server_is_local'
  | 'peers_see_ip' | 'peers_do_not_see_ip'
  | 'relay_over_tor' | 'relay_may_see_ip' | 'needs_tcp_relay';

export interface RoomPlan {
  proxy_window: boolean;
  ice_policy: 'all' | 'relay';
  confine_webrtc: boolean;
  notes: RoomNote[];
}

/** The room open in the wallet's room window. */
export interface RoomSession {
  room: string;
  /** Origin of the room server. */
  server: string;
  /** Link for people who join from a web browser. */
  link: string;
  name: string;
  host: boolean;
  /** Only for a room this wallet hosts. */
  password: string | null;
  joined: boolean;
  presenter: boolean;
  participants: number;
  plan: RoomPlan;
  /** Joined with an invitation: who it says it is from (a private note does not prove its sender). */
  invited_by: { key: string; name: string } | null;
  /** Hosting: the people invited to this room from this wallet. */
  invitations: RoomIssuedInvite[];
  /** Joined with an invitation that has an address to pay the host. The room window never gets it. */
  pay: RoomPay | null;
}

/** An address of the host's wallet made for one invitation, and what the host asks for joining. */
export interface RoomPay {
  address: string;
  /** Boosts asked for joining; 0 means nothing is asked and the address is for tips. */
  amount: number;
}

/** What the room window asked the wallet to show. It supplies no address and no amount. */
export type RoomRequest =
  | { kind: 'tip'; name: string; address: string; amount: number }
  | { kind: 'pin'; text: string; from: string };

/** What has arrived at the address of one invitation. */
export interface RoomInvitePayment {
  id: string;
  /** Boosts at the address now, unconfirmed included. */
  received: number;
  confirmed: number;
}

/** An invitation this wallet sent for the room it hosts. */
export interface RoomIssuedInvite {
  id: string;
  /** What the host calls the invited person. */
  label: string;
  /** Their messaging key. */
  key: string;
  /** This wallet's address made for the invitation, and what was asked for joining. */
  pay: RoomPay | null;
}

/** A room invitation opened by this wallet. It never carries the token or the password. */
export interface RoomInvite {
  /** Pass it to rooms_open as `invite`. */
  id: string;
  room: string;
  /** Origin of the room server the invitation names. */
  server: string;
  /** It is the room server from Settings. */
  server_is_yours: boolean;
  host_key: string;
  host_name: string;
  note: string;
  created: number;
  /** Unix time; 0 means no end. */
  expires: number;
  expired: boolean;
  has_password: boolean;
  /** The room's link, for joining from a web browser instead. */
  link: string;
  /** Where to pay the host, and what the host asks for joining (0: tips only). */
  pay: RoomPay | null;
  /** The inscription it came from, when it came as a private note on the chain. */
  inscription: string | null;
}

export interface CreateRoomInviteRequest {
  /** The invited person's messaging key (gbmsg1...). */
  key: string;
  label?: string;
  note?: string;
  /** Hours until the wallet stops offering to join; 0 for no end. Default 24. */
  hours?: number | null;
  /** Add a fresh receive address of this wallet, so the invited person can send a tip. */
  tip?: boolean;
  /** Ask for this many boosts for joining (adds the address too). */
  ask_boosts?: number | null;
}

export interface RoomInviteCreated {
  id: string;
  label: string;
  /** Sealed for the invited wallet (and this one): text to send over any channel. */
  sealed_text: string;
  /** For sending it as a private note on the chain: the inscribe flow seals it itself. */
  content_type: string;
  body_base64: string;
  recipient: string;
}

export interface RoomsOverview {
  /** The room client is part of this build. */
  bundled: boolean;
  enabled: boolean;
  in_app: boolean;
  server: string;
  plan: RoomPlan | null;
  /** Why a room cannot open inside the wallet right now (the browser still works). */
  blocked: AppError | null;
  session: RoomSession | null;
}

export interface RoomServerInfo {
  fork: string;
  fork_version: number;
  upstream_version: string;
  recording: boolean;
  capture: boolean;
  analytics: boolean;
  lobby_default: boolean;
}

export interface RoomEvent {
  kind: 'joined' | 'participants' | 'left' | 'no_relay' | 'closed' | 'unsupported';
  session?: RoomSession;
  message?: string;
}

export interface OpenRoomRequest {
  /** Empty when hosting: the wallet makes a name that is hard to guess. */
  room?: string | null;
  host?: boolean;
  /** From an invitation when joining. A hosted private room gets a generated one. */
  password?: string | null;
  /** Lock a hosted room with a password (default). */
  private?: boolean;
  name?: string | null;
  audio?: boolean;
  video?: boolean;
  /** Join with an opened invitation: room, room server and password come from it. */
  invite?: string | null;
}

export interface NodeStatus {
  connected: boolean;
  backend: Backend | null;
  network: string;
  blocks: number;
  headers: number;
  progress: number;
  syncing: boolean;
  peers: number;
  version: string;
  onion_peers: boolean;
  pruned: boolean;
  via_tor: boolean;
  warnings: string[];
  error: AppError | null;
  wallet: string | null;
  /** The built-in node is starting: what it is doing now. The wallet connects when it is ready. */
  starting: string | null;
}

/** Everything the Node screen shows about the built-in node. */
export interface NodeDetails {
  included: boolean;
  in_use: boolean;
  state: 'stopped' | 'starting' | 'running' | 'stopping' | 'failed';
  message: string | null;
  network: string;
  datadir: string;
  rpc_port: number;
  /** MiB of old blocks kept; 0 keeps every block. */
  prune_mib: number;
  disk_bytes: number;
  blocks_bytes: number;
  pruned: boolean;
  prune_height: number | null;
  blocks: number;
  headers: number;
  progress: number;
  syncing: boolean;
  peers: number;
  peers_out: number;
  tor: boolean;
  version: string;
  uptime_secs: number;
  adopted: boolean;
  log_tail: string[];
}

export interface WalletAddress {
  address: string;
  label: string;
  received: Boosts;
}

export interface LocalNodeProbe {
  datadir: string | null;
  datadir_exists: boolean;
  cookie_found: boolean;
  conf_found: boolean;
  rpc_port: number;
}

export interface TorStatus {
  mode: TorMode;
  state: 'off' | 'starting' | 'ready' | 'error';
  progress?: number;
  message?: string;
  proxy_url: string | null;
}

export interface WalletList {
  loaded: string[];
  on_disk: string[];
  current: string | null;
}

export interface WalletOverview {
  name: string;
  spendable: Boosts;
  pending: Boosts;
  immature: Boosts;
  watch_only_total: Boosts | null;
  encrypted: boolean;
  locked: boolean;
  unlocked_until: number | null;
  watch_only: boolean;
  external_signer: boolean;
  descriptors: boolean;
  tx_count: number;
  /** Frozen or inscription-holding coins left out of `spendable`, and their value. */
  frozen_count: number;
  frozen_value: Boosts;
  inscription_count: number;
}

export interface Utxo {
  outpoint: string;
  txid: string;
  vout: number;
  address: string | null;
  address_kind: string | null;
  address_label: string | null;
  label: string | null;
  amount: Boosts;
  confirmations: number;
  frozen: boolean;
  spendable: boolean;
  safe: boolean;
  inscriptions: string[];
}

export interface Tx {
  txid: string;
  amount: Boosts;
  fee: Boosts | null;
  confirmations: number;
  time: number;
  height: number | null;
  category: 'receive' | 'send' | 'self' | 'generate' | 'immature' | 'orphan' | string;
  address: string | null;
  label: string | null;
  replaceable: boolean;
  abandoned: boolean;
}

export interface NewAddress {
  address: string;
  uri: string;
  kind: string;
}

export interface AddressCheck {
  valid: boolean;
  kind: string | null;
  mine: boolean;
  message: string | null;
}

export interface PsbtInput {
  outpoint: string;
  amount: Boosts | null;
  address: string | null;
  mine: boolean;
  signed: boolean;
  label: string | null;
  inscriptions: string[];
}

export interface PsbtOutput {
  index: number;
  address: string | null;
  script_type: string;
  amount: Boosts;
  mine: boolean;
  change: boolean;
  label: string | null;
}

export interface InscriptionFlow {
  inscription_id: string;
  from_input: number;
  to: 'output' | 'fee';
  output_index: number | null;
  to_own_wallet: boolean;
}

export interface Warning {
  level: 'danger' | 'caution' | 'info';
  message: string;
}

/** An inscription a transaction creates, and where it lands. */
export interface NewInscription {
  input: number;
  content_type: string | null;
  size: number;
  sealed: boolean;
  parents: string[];
  delegate: string | null;
  to: 'output' | 'fee' | 'unknown';
  output_index: number | null;
  to_own_wallet: boolean;
  /** Signed: the content is already in the witness. */
  revealed: boolean;
}

export interface PsbtView {
  psbt: string;
  txid: string;
  inputs: PsbtInput[];
  outputs: PsbtOutput[];
  fee: Boosts | null;
  vsize: number | null;
  fee_rate: number | null;
  complete: boolean;
  next: string;
  signed_inputs: number;
  replaceable: boolean;
  locktime: number;
  inscription_flows: InscriptionFlow[];
  new_inscriptions: NewInscription[];
  warnings: Warning[];
  sending_total: Boosts;
  /** The receiver offered PayJoin for this payment. */
  payjoin?: { host: string; onion: boolean; address: string } | null;
  /** A marketplace sale waiting for this side. */
  market?: 'sell' | 'buy' | null;
}

export interface PayjoinOutcome {
  txid: string;
  payjoined: boolean;
  receiver_inputs: number;
  fallback_reason: string | null;
}

export interface FeeEstimates {
  fast: number;
  normal: number;
  slow: number;
  source: string;
}

export interface SendRequest {
  recipients: { address: string; amount_boosts: Boosts; subtract_fee: boolean; label?: string }[];
  inputs: string[];
  fee_rate: number | null;
  conf_target: number | null;
  allow_inscribed_inputs: boolean;
  replaceable: boolean;
  /** The receiver's PayJoin endpoint from its payment link (pj=). */
  payjoin?: { endpoint: string; recipient: number } | null;
}

export interface Cosigner {
  label: string;
  fingerprint: string;
  path: string;
  xpub: string;
}

export interface MultisigSpec {
  name: string;
  threshold: number;
  script: 'wsh' | 'sh_wsh' | 'tr';
  cosigners: Cosigner[];
}

export interface MultisigPreview {
  receive_descriptor: string;
  change_descriptor: string;
  first_addresses: string[];
  config_file: string;
}

export interface InternalMiner {
  generate: boolean;
  genproclimit: number;
  hashespersec: number;
  state: string;
  address: string;
  blocksfound: number;
  blocksstale: number;
  lastblockheight: number | null;
  lastblocktime: number | null;
  totalhashes: number;
  codepath: string;
  sha256: string;
  uptime: number;
}

export interface PoolStats {
  connected: boolean;
  pool_url: string | null;
  user: string | null;
  code_path: string | null;
  sha256: string | null;
  hashrate: number;
  hashrate_15m: number | null;
  accepted: number;
  submitted: number;
  stale: number;
  efficiency: number | null;
  block_candidates: number;
  last_error: string | null;
  height: number | null;
  /** bsty-miner's CPU line: cores, L3 domains, cache sizes. */
  cpu_summary?: string | null;
  /** Scratchpad memory against the L3 cache. */
  memory?: string | null;
  over_l3?: boolean;
  l3_suggested_threads?: number | null;
  hugepages?: HugePageStatus | null;
  hugepages_text?: string | null;
  hugepages_why?: string | null;
  /** One-line fix, for example "sudo sysctl -w vm.nr_hugepages=8". */
  hugepages_fix?: string | null;
}

export type HugePageStatus = 'all' | 'partial' | 'none' | 'off';
/** How bsty-miner pins threads: physical cores first (default), SMT siblings first, or no pinning. */
export type Placement = 'physical' | 'smt' | 'os';

export interface SweepOptions {
  step_secs: number;
  placement: Placement;
  cpu_list: string | null;
  hugepages: boolean;
}

export interface SweepStep {
  step: number | null;
  steps: number | null;
  check: boolean;
  label: string;
  hashrate: number;
  per_thread: number;
  cpus: string;
}

export interface SweepResult {
  threads: number;
  hashrate: number;
  cpu_list: string | null;
  not_pinned: boolean;
  no_hugepages: boolean;
  impl_name: string | null;
  code_path: string | null;
  placement_label: string | null;
  pinning_gain_pct: number | null;
  hugepages_gain_pct: number | null;
  scratchpad_note: string | null;
  fewer_threads_note: string | null;
  notes: string[];
  launch_command: string;
  table: string[];
  measured_at: number | null;
}

export interface SweepSnapshot {
  running: boolean;
  started_at: number | null;
  finished_at: number | null;
  options: SweepOptions | null;
  steps: SweepStep[];
  result: SweepResult | null;
  error: string | null;
  cancelled: boolean;
  stats: PoolStats;
  log_tail: string[];
}

export interface MinerTuning {
  threads: number;
  placement: Placement;
  cpu_list: string;
  hugepages: boolean;
}

export interface HugePageSetup {
  output: string;
  test_huge: number | null;
  test_total: number | null;
  /** bsty-miner changed a system setting (the wallet had root or administrator rights). */
  changed: boolean;
  exit_code: number | null;
}

export interface PoolSnapshot {
  running: boolean;
  started_at: number | null;
  exit_code: number | null;
  threads: number;
  stats: PoolStats;
  log_tail: string[];
}

export interface MinerStatus {
  cpus: number;
  solo_supported: boolean;
  solo: InternalMiner | null;
  network_hashrate: number | null;
  difficulty: number | null;
  height: number | null;
  expected_block_secs: number | null;
  solo_state_text: string;
  /** New coins in the next block, in BSTY (before fees). */
  block_reward: number | null;
  /** Average BSTY per day at the current hashrate. */
  solo_bsty_per_day: number | null;
  /** Same for pool mining, before the pool's fee. */
  pool_bsty_per_day: number | null;
  node_syncing: boolean;
  solo_log: string[];
  pool: PoolSnapshot;
  pool_binary_found: boolean;
  /** A bench sweep is measuring; mining waits. */
  sweep_running?: boolean;
}

export interface PoolConfig {
  url: string;
  user: string;
  password: string;
  threads: number;
  cpu_priority: number;
  tls_verify: boolean;
  placement?: Placement;
  cpu_list?: string | null;
  hugepages?: boolean;
}

export type InscriptionKind = 'image' | 'text' | 'html' | 'svg' | 'json' | 'audio' | 'video' | 'model' | 'pdf' | 'other';

export interface InscriptionCard {
  id: string;
  number: number;
  contentType: string | null;
  kind: InscriptionKind;
  contentLength: number | null;
  genesisHeight: number | null;
  genesisTime: number | null;
  location: string | null;
  outputValue: number | null;
  address?: string | null;
  brc20?: unknown;
  /** Found by the wallet in its own transactions; not on the Ordinals server yet (number unknown). */
  local?: boolean;
}

export interface InscriptionDetail {
  id: string;
  number: number;
  contentType: string | null;
  contentLength: number | null;
  kind: InscriptionKind;
  contentAvailable: boolean;
  genesis: { txid: string; height: number | null; time: number | null; fee: number | null };
  location: { txid: string; vout: number; offset: number; satpoint: string } | null;
  lost: boolean;
  address: string | null;
  outputValue: number | null;
  boost: number | string | null;
  satInfo: { rarity?: string; name?: string; [k: string]: unknown } | null;
  metaprotocol: string | null;
  parents: { id: string; number: number | null }[];
  children: { id: string; number: number | null }[];
  delegate?: string | null;
  transferCount: number | null;
  confirmations: number | null;
  previous: string | null;
  next: string | null;
}

export interface InscriptionTransfer {
  kind: 'genesis' | 'transfer';
  txid: string;
  height: number | null;
  time: number | null;
  satpoint: string | null;
  address: string | null;
  value: number | null;
  lost: boolean;
}

export interface InscriptionsPage {
  total: number;
  page: number;
  limit: number;
  inscriptions: InscriptionCard[];
}

export interface WalletInscriptions {
  inscriptions: InscriptionCard[];
  protected_now: number;
  addresses_checked: number;
  server_error?: string | null;
  found_locally?: number;
}

export interface ContentBytes {
  content_type: string;
  body_base64: string;
  size: number;
}

// ---- Marketplace ----

/** A checked, unsigned sell offer (see src-tauri/src/commands/market.rs). */
export interface SellOffer {
  psbt: string;
  outpoint: string;
  coin_value: Boosts;
  price: Boosts;
  payout_address: string;
  payout_mine: boolean;
  inscriptions: InscriptionCard[];
}

/** A checked purchase, waiting for this wallet's signature (see src-tauri/src/commands/market.rs). */
export interface Purchase {
  psbt: string;
  inscriptions: InscriptionCard[];
  price: Boosts;
  seller_address: string;
  paid_from: { address: string; amount: Boosts; coins: number }[];
  receive_address: string;
  receive_mine: boolean;
  receive_taproot: boolean;
  fee: Boosts;
  /** What leaves this wallet for good: the price and the fee. */
  total: Boosts;
  returned: Boosts;
  own_listing: boolean;
  view: PsbtView;
}

// ---- Inscribing ----

export const SEALED_CONTENT_TYPE = 'application/x-bsty-sealed';

export interface PrivateRequest {
  recipients: string[];
  include_self: boolean;
  passphrase?: string | null;
  pad: boolean;
}

export interface InscribeItemRequest {
  content_type?: string | null;
  body_base64?: string | null;
  destination?: string | null;
  metadata_json?: string | null;
  metaprotocol?: string | null;
  delegate?: string | null;
  private?: PrivateRequest | null;
}

export interface InscribeRequest {
  items: InscribeItemRequest[];
  parent?: string | null;
  reinscribe?: string | null;
  fee_rate: number;
  postage?: number | null;
  inputs?: string[];
}

export interface InscribeItemMeta {
  content_type: string | null;
  size: number;
  destination: string;
  destination_mine: boolean;
  private: boolean;
  inner_content_type?: string | null;
  recipients: number;
  metaprotocol?: string | null;
  has_metadata: boolean;
  parent?: string | null;
  delegate?: string | null;
  reinscribes?: string | null;
  inscription_id?: string | null;
}

export interface InscribeItemView extends InscribeItemMeta {
  preview_path: string | null;
  reveal_fee: number;
  reveal_vsize: number;
  public: string[];
  hidden: string[];
  curse_risks: string[];
}

export interface BroadcastPrivacy {
  tor_on: boolean;
  node_relays_privately: boolean | null;
  tor_only: boolean;
  can_broadcast: boolean;
  message: string;
}

export interface InscribeDraft {
  id: string;
  stage: 'prepared' | 'signed';
  commit: PsbtView;
  reveals: PsbtView[];
  items: InscribeItemView[];
  costs: { commit_fee: number; reveal_fees: number; postage: number; fees: number; total_spent: number };
  privacy: BroadcastPrivacy;
  warnings: Warning[];
  expires_in_secs: number;
  inscription_ids: string[];
}

export type InscribeStatus = 'signed' | 'scheduled' | 'broadcast' | 'failed' | 'recovered';

export interface InscribeRecord {
  id: string;
  wallet: string;
  network: string;
  created_at: number;
  status: InscribeStatus;
  broadcast_at?: number | null;
  sent_at?: number | null;
  error?: string | null;
  items: InscribeItemMeta[];
  signed: { commit_txid: string; reveal_txids: string[]; inscription_ids: string[]; parent_location?: string | null; commit_fee: number; reveal_fees: number[] };
  chain: { commit_confirmations: number | null; reveal_confirmations: (number | null)[]; recoverable: boolean };
  total_fees: number;
}

export interface Unsealed {
  content_type: string;
  kind: InscriptionKind;
  /** Path on ordcontent:// for the sealed viewer. */
  path: string;
  size: number;
  text: string | null;
  metadata: unknown;
}

export interface MempoolView {
  summary: {
    count: number;
    vsize: number;
    totalFees: number;
    minFeeRate: number;
    projectedBlocks: { index: number; txCount: number; vsize: number; totalFees: number; medianFee: number; feeRange: number[] }[];
    recommended: { fastestFee: number; halfHourFee: number; hourFee: number; economyFee: number; minimumFee: number };
    updatedAt: number;
  };
  recent: { txid: string; vsize: number; fee: number; feeRate: number; time: number; value: number; inscriptions: number }[];
  server: string;
}

export interface TransferPlan {
  inputs: { txid: string; vout: number; value: number; kind: string; inscribed: boolean }[];
  outputs: { address: string; value: number; role: 'padding' | 'recipient' | 'change' }[];
  fee: number;
  vsize: number;
  recipient_index: number;
  /** Other inscriptions on the same coin; they go to the recipient too. */
  also_moves?: string[];
}

export interface AiEndpoint {
  name: string;
  base_url: string;
  models: string[];
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatResult {
  content: string;
  cancelled: boolean;
  elapsed_ms: number;
}

export interface ImportReport {
  imported: number;
  skipped: number;
}

export interface PaperImport {
  address: string;
  legacy_format: boolean;
  rescanning: boolean;
}
