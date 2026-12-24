// The only bridge between the UI and the Rust backend. In the desktop app every call
// is a Tauri command (IPC); the page itself cannot reach the network (see the CSP in
// src-tauri/tauri.conf.json). In `--mode mock` a pretend backend is used instead.
import type * as T from './types';

declare const __MOCK__: boolean;

type Invoke = <R>(cmd: string, args?: Record<string, unknown>) => Promise<R>;
type Listen = <P>(event: string, cb: (payload: P) => void) => Promise<() => void>;

let invokeImpl: Invoke | null = null;
let listenImpl: Listen | null = null;

export const isTauri = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
export const isMock = () => __MOCK__ && !isTauri();

async function backend(): Promise<{ invoke: Invoke; listen: Listen }> {
  if (invokeImpl && listenImpl) return { invoke: invokeImpl, listen: listenImpl };
  if (isTauri()) {
    const core = await import('@tauri-apps/api/core');
    const ev = await import('@tauri-apps/api/event');
    invokeImpl = core.invoke as Invoke;
    listenImpl = (async (event, cb) => ev.listen(event, (e) => cb(e.payload as never))) as Listen;
  } else if (__MOCK__) {
    const mock = await import('./mock');
    invokeImpl = mock.invoke as Invoke;
    listenImpl = mock.listen as Listen;
  } else {
    throw { code: 'no_backend', message: 'Open GlobalBoost Wallet from the desktop app.' } satisfies T.AppError;
  }
  return { invoke: invokeImpl!, listen: listenImpl! };
}

export function toAppError(e: unknown): T.AppError {
  if (e && typeof e === 'object' && 'message' in e) {
    const o = e as { code?: string; message: string; detail?: string };
    return { code: o.code ?? 'error', message: String(o.message), detail: o.detail ?? null };
  }
  return { code: 'error', message: String(e) };
}

async function call<R>(cmd: string, args?: Record<string, unknown>): Promise<R> {
  try {
    const { invoke } = await backend();
    return await invoke<R>(cmd, args);
  } catch (e) {
    throw toAppError(e);
  }
}

export async function on<P>(event: string, cb: (payload: P) => void): Promise<() => void> {
  const { listen } = await backend();
  return listen<P>(event, cb);
}

/** URL for a custom scheme served by the backend (Windows uses http://<scheme>.localhost). */
export function schemeUrl(scheme: string, path: string): string {
  const windows = typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent);
  return windows ? `http://${scheme}.localhost${path}` : `${scheme}://localhost${path}`;
}

export const api = {
  // app
  appInfo: () => call<T.AppInfo>('app_info'),
  getSettings: () => call<T.Settings>('get_settings'),
  saveSettings: (settings: T.Settings) => call<T.Settings>('save_settings', { settings }),
  readTextFile: (path: string) => call<string>('read_text_file', { path }),
  writeTextFile: (path: string, contents: string, binaryBase64 = false) => call<void>('write_text_file', { path, contents, binaryBase64 }),
  openStudioWindow: () => call<void>('open_studio_window'),
  logTail: (lines = 200) => call<string>('log_tail', { lines }),
  /** Opens <room server>/join/<room> in the system browser; returns that link. */
  openBoostrRoom: (room: string) => call<string>('open_boostr_room', { room }),
  // video rooms inside the wallet
  /** What is possible right now: is the room client included, how would a room connect, which room is open. */
  roomsOverview: () => call<T.RoomsOverview>('rooms_overview'),
  /** Ask the room server from Settings whether it is the no-recording build. */
  roomsCheckServer: () => call<T.RoomServerInfo>('rooms_check_server'),
  /** Open a room in the wallet's room window. Errors whose code starts with rooms_ mean: use the browser. */
  roomsOpen: (req: T.OpenRoomRequest) => call<T.RoomSession>('rooms_open', { req }),
  roomsClose: () => call<void>('rooms_close'),
  /** Host: an invitation to the open room, sealed for one messaging key. Needs the wallet unlocked. */
  roomsInviteCreate: (req: T.CreateRoomInviteRequest) => call<T.RoomInviteCreated>('rooms_invite_create', { req }),
  /** Open a sealed invitation that arrived as text (gbinvite:...). Needs the wallet unlocked. */
  roomsInviteOpen: (text: string) => call<T.RoomInvite>('rooms_invite_open', { text }),
  /** Open an invitation that arrived as a private note on the chain. */
  roomsInviteOpenNote: (id: string) => call<T.RoomInvite>('rooms_invite_open_note', { id }),
  /** Look through the private notes on this wallet's coins for invitations. */
  roomsInvitesScan: () => call<T.RoomInvite[]>('rooms_invites_scan'),
  /** Host: what has been paid to the addresses of this room's invitations. */
  roomsInvitePayments: () => call<T.RoomInvitePayment[]>('rooms_invite_payments'),
  /** Join an invitation's room in the system browser instead; returns the link and the password to type there. */
  roomsInviteBrowser: (id: string) => call<{ url: string; password: string | null }>('rooms_invite_browser', { id }),
  // node
  connectNode: () => call<T.NodeStatus>('connect_node'),
  nodeStatus: () => call<T.NodeStatus>('node_status'),
  detectLocalNode: () => call<T.LocalNodeProbe>('detect_local_node'),
  /** Start the built-in node and use it for the wallet. */
  startBundledNode: () => call<T.NodeStatus>('start_bundled_node'),
  stopBundledNode: () => call<void>('stop_bundled_node'),
  /** Restart with the current settings; `rebuild` re-checks every block and downloads old ones again. */
  restartBundledNode: (rebuild = false) => call<T.NodeStatus>('restart_bundled_node', { rebuild }),
  nodeDetails: () => call<T.NodeDetails>('node_details'),
  /** MiB of old blocks the built-in node keeps; 0 keeps every block. */
  setNodeStorage: (pruneMib: number) => call<void>('set_node_storage', { pruneMib }),
  // wallet
  listWallets: () => call<T.WalletList>('list_wallets'),
  openWallet: (name: string) => call<T.WalletOverview>('open_wallet', { name }),
  createWallet: (name: string, kind: 'standard' | 'watch_only' | 'hardware', passphrase?: string) =>
    call<T.WalletOverview>('create_wallet', { req: { name, kind, passphrase: passphrase ?? null } }),
  walletOverview: () => call<T.WalletOverview>('wallet_overview'),
  listUtxos: () => call<T.Utxo[]>('list_utxos'),
  setUtxoFrozen: (outpoints: string[], frozen: boolean) => call<void>('set_utxo_frozen', { outpoints, frozen }),
  listTransactions: (count = 200, skip = 0) => call<T.Tx[]>('list_transactions', { count, skip }),
  newAddress: (label: string, kind: string, amountBoosts?: number) => call<T.NewAddress>('new_address', { label, kind, amountBoosts: amountBoosts ?? null }),
  setAddressLabel: (address: string, label: string) => call<void>('set_address_label', { address, label }),
  checkAddress: (address: string) => call<T.AddressCheck>('check_address', { address }),
  listAddresses: () => call<T.WalletAddress[]>('list_addresses'),
  unlockWallet: (passphrase: string, seconds = 300) => call<void>('unlock_wallet', { passphrase, seconds }),
  lockWallet: () => call<void>('lock_wallet'),
  encryptWallet: (passphrase: string) => call<void>('encrypt_wallet', { passphrase }),
  backupWallet: (path: string) => call<void>('backup_wallet', { path }),
  importPaperWallet: (wifKey: string, rescan: boolean) => call<T.PaperImport>('import_paper_wallet', { wifKey, rescan }),
  // transactions
  estimateFees: () => call<T.FeeEstimates>('estimate_fees'),
  createPsbt: (req: T.SendRequest) => call<T.PsbtView>('create_psbt', { req }),
  analyzePsbt: (psbt: string) => call<T.PsbtView>('analyze_psbt', { psbt }),
  signPsbt: (psbt: string) => call<T.PsbtView>('sign_psbt', { psbt }),
  updatePsbt: (psbt: string) => call<T.PsbtView>('update_psbt', { psbt }),
  combinePsbts: (psbts: string[]) => call<T.PsbtView>('combine_psbts', { psbts }),
  broadcastPsbt: (psbt: string, label?: string, torOnly?: boolean) => call<{ txid: string }>('broadcast_psbt', { psbt, label: label ?? null, torOnly: torOnly ?? null }),
  broadcastPrivacy: (torOnly?: boolean) => call<T.BroadcastPrivacy>('broadcast_privacy', { torOnly: torOnly ?? null }),
  payjoinSend: (psbt: string, label?: string, torOnly?: boolean) => call<T.PayjoinOutcome>('payjoin_send', { psbt, label: label ?? null, torOnly: torOnly ?? null }),
  bumpFee: (txid: string, feeRate: number) => call<T.PsbtView>('bump_fee', { txid, feeRate }),
  // multisig
  multisigPreview: (spec: T.MultisigSpec) => call<T.MultisigPreview>('multisig_preview', { spec }),
  createMultisigWallet: (spec: T.MultisigSpec, rescan: boolean) => call<T.MultisigPreview>('create_multisig_wallet', { spec, rescan }),
  // labels
  setLabel: (kind: 'tx' | 'output' | 'addr' | 'input', reference: string, label: string) => call<void>('set_label', { kind, reference, label }),
  exportLabels: () => call<string>('export_labels'),
  importLabels: (text: string) => call<T.ImportReport>('import_labels', { text }),
  // tor
  torStatus: () => call<T.TorStatus>('tor_status'),
  torApply: () => call<T.TorStatus>('tor_apply'),
  // mining
  minerStatus: () => call<T.MinerStatus>('miner_status'),
  /** Returns the address the miner pays to. */
  soloStart: (threads: number, address?: string) => call<string>('solo_start', { threads, address: address ?? null }),
  soloStop: () => call<void>('solo_stop'),
  poolStart: (config: T.PoolConfig) => call<T.PoolSnapshot>('pool_start', { config }),
  poolStop: () => call<T.PoolSnapshot>('pool_stop'),
  minerSweepStart: (options: T.SweepOptions) => call<T.SweepSnapshot>('miner_sweep_start', { options }),
  minerSweepStatus: () => call<T.SweepSnapshot>('miner_sweep_status'),
  minerSweepCancel: () => call<T.SweepSnapshot>('miner_sweep_cancel'),
  minerUseSweep: () => call<T.MinerTuning>('miner_use_sweep'),
  minerTuningSave: (tuning: T.MinerTuning) => call<T.MinerTuning>('miner_tuning_save', { tuning }),
  minerHugepageSetup: (threads: number) => call<T.HugePageSetup>('miner_hugepage_setup', { threads }),
  // ordinals
  ordInscriptions: (page: number, kind?: string) => call<T.InscriptionsPage>('ord_inscriptions', { page, kind: kind ?? null }),
  ordInscription: (id: string) => call<T.InscriptionDetail>('ord_inscription', { id }),
  ordTransfers: (id: string) => call<T.InscriptionTransfer[]>('ord_transfers', { id }),
  ordMempool: () => call<T.MempoolView>('ord_mempool'),
  ordWalletInscriptions: () => call<T.WalletInscriptions>('ord_wallet_inscriptions'),
  ordPlanTransfer: (inscriptionId: string, recipient: string, feeRate: number, postage?: number) =>
    call<T.TransferPlan>('ord_plan_transfer', { inscriptionId, recipient, feeRate, postage: postage ?? null }),
  ordBuildTransfer: (plan: T.TransferPlan) => call<T.PsbtView>('ord_build_transfer', { plan }),
  // inscribing (commit/reveal; see bsty_ordinals::flow)
  ordInscribePrepare: (req: T.InscribeRequest) => call<T.InscribeDraft>('ord_inscribe_prepare', { req }),
  ordInscribeDraft: (id: string) => call<T.InscribeDraft>('ord_inscribe_draft', { id }),
  ordInscribeSign: (id: string) => call<T.InscribeDraft>('ord_inscribe_sign', { id }),
  ordInscribeDiscard: (id: string) => call<void>('ord_inscribe_discard', { id }),
  /** delayMinutes empty or 0: broadcast now. */
  ordInscribeBroadcast: (id: string, delayMinutes?: number) => call<T.InscribeRecord>('ord_inscribe_broadcast', { id, delayMinutes: delayMinutes ?? null }),
  ordInscribeCancel: (id: string) => call<T.InscribeRecord>('ord_inscribe_cancel', { id }),
  ordInscribeRecords: () => call<T.InscribeRecord[]>('ord_inscribe_records'),
  ordInscribeRecover: (id: string, feeRate: number) => call<T.PsbtView>('ord_inscribe_recover', { id, feeRate }),
  ordInscribeExport: () => call<string>('ord_inscribe_export'),
  ordInscribeImport: (text: string) => call<number>('ord_inscribe_import', { text }),
  ordBroadcastPrivacy: () => call<T.BroadcastPrivacy>('ord_broadcast_privacy'),
  ordMessagingKey: () => call<{ key: string }>('ord_messaging_key'),
  ordUnseal: (id: string, passphrase?: string) => call<T.Unsealed>('ord_unseal', { id, passphrase: passphrase ?? null }),
  ordUnsealClose: () => call<void>('ord_unseal_close'),
  /** Content bytes for what is not loaded straight from ordcontent:// (text, PDF, audio, video). */
  ordContent: (path: string) => call<T.ContentBytes>('ord_content', { path }),
  ordSaveContent: (path: string, destination: string) => call<void>('ord_save_content', { path, destination }),
  // marketplace
  marketReviewOffer: (text: string) => call<T.SellOffer>('market_review_offer', { text }),
  marketReviewPurchase: (text: string) => call<T.Purchase>('market_review_purchase', { text }),
  marketSignPurchase: (expected: string, allowExternalReceive: boolean) => call<{ psbt: string }>('market_sign_purchase', { expected, allowExternalReceive }),
  marketSignOffer: (expected: string, allowExternalPayout: boolean) => call<{ psbt: string }>('market_sign_offer', { expected, allowExternalPayout }),
  // AI
  aiDiscover: () => call<T.AiEndpoint[]>('ai_discover'),
  aiModels: (baseUrl: string) => call<string[]>('ai_models', { baseUrl }),
  aiChat: (jobId: string, baseUrl: string, model: string, messages: T.ChatMessage[], params?: { temperature?: number; top_p?: number; max_tokens?: number }) =>
    call<T.ChatResult>('ai_chat', { jobId, baseUrl, model, messages, params: params ?? null }),
  aiCancel: (jobId: string) => call<void>('ai_cancel', { jobId }),
};

/** Native file dialogs in the app; harmless no-ops in mock mode. */
export async function pickFile(filters: { name: string; extensions: string[] }[]): Promise<string | null> {
  if (!isTauri()) return null;
  const d = await import('@tauri-apps/plugin-dialog');
  const r = await d.open({ multiple: false, directory: false, filters });
  return typeof r === 'string' ? r : null;
}

export async function pickSavePath(defaultPath: string, filters: { name: string; extensions: string[] }[]): Promise<string | null> {
  if (!isTauri()) return null;
  const d = await import('@tauri-apps/plugin-dialog');
  return (await d.save({ defaultPath, filters })) ?? null;
}

/** Save text: native dialog in the app, browser download in mock mode. */
export async function saveText(defaultName: string, text: string, filters: { name: string; extensions: string[] }[]): Promise<boolean> {
  if (!isTauri()) {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = defaultName;
    a.click();
    URL.revokeObjectURL(url);
    return true;
  }
  const path = await pickSavePath(defaultName, filters);
  if (!path) return false;
  await api.writeTextFile(path, text);
  return true;
}
