// Pretend backend for `npm run dev:mock`, screenshots and UI tests. Never used by the
// desktop app. Data is generated locally and is clearly fictional.
import { sha256 } from '@noble/hashes/sha2';
import { bytesToHex } from '@noble/hashes/utils';
import { encodeSegwit, hash160, encodeBase58Address } from './bsty/address';
import { PARAMS } from './bsty/params';
import type * as T from './types';
import { INSCRIPTION_IDS, mockContent } from './mockContent';
export { mockContent } from './mockContent';

const P = PARAMS.mainnet;
const h = (s: string) => sha256(new TextEncoder().encode(s));
const txid = (s: string) => bytesToHex(h('tx' + s));
const addr = (kind: 'legacy' | 'bech32' | 'bech32m', seed: string) => {
  const d = h(seed);
  if (kind === 'legacy') return encodeBase58Address(P.p2pkh, hash160(d));
  if (kind === 'bech32') return encodeSegwit(P.hrp, 0, hash160(d));
  return encodeSegwit(P.hrp, 1, d);
};
const COIN = 100_000_000;
const now = Math.floor(Date.now() / 1000);
const wait = (ms = 250) => new Promise((r) => setTimeout(r, ms));

const listeners = new Map<string, Set<(p: unknown) => void>>();
function emit(event: string, payload: unknown) {
  listeners.get(event)?.forEach((cb) => cb(payload));
}

export async function listen(event: string, cb: (p: unknown) => void) {
  if (!listeners.has(event)) listeners.set(event, new Set());
  listeners.get(event)!.add(cb);
  return () => listeners.get(event)?.delete(cb);
}

const BOOSTR_DEFAULTS: T.Settings['boostr'] = {
  enabled: true, confirm_before_open: true, in_app: true, server_url: 'https://boostr.globalboost.ai', tor_media: 'relay', display_name: '', camera_on: true, microphone_on: true,
};

let settings: T.Settings = {
  version: 1,
  // Open the pretend app with ?firstrun to see the first-launch welcome.
  first_run_done: typeof location === 'undefined' || !/[?&]firstrun\b/.test(location.search),
  node: { backend: 'bundled_node', network: 'mainnet', datadir: '', url: '', rpc_user: '', rpc_password: '', prune_mib: 2048, wallet: 'Everyday' },
  tor: { mode: 'builtin', external_proxy: '127.0.0.1:9050' },
  appearance: { theme: 'dark', font_scale: 1, ui_scale: 1, high_contrast: false, reduce_motion: false, advanced_mode: false, unit: 'BSTY' },
  ordinals: { enabled: true, server_url: 'https://ordpool.globalboost.ai', protect_inscriptions: true, broadcast_tor_only: false, default_postage: 10_000 },
  ai: { scope: 'this_computer', default_endpoint: 'http://localhost:11434/v1', default_model: 'globalboost-1', web_search: false, searxng_url: '' },
  miner: { threads: 4, pool_url: '', pool_user: '', pool_password: 'x', cpu_priority: 0, placement: 'physical', cpu_list: '', hugepages: true, sweep_step_secs: 15, last_sweep: null },
  boostr: { ...BOOSTR_DEFAULTS },
  privacy: { broadcast_tor_only: false, payjoin: true, payjoin_fallback: true },
};

/** Boostr links the pretend backend was asked to open (the mock never opens a browser). */
export const boostrOpened: string[] = [];
/** Rooms the pretend backend was asked to open inside the wallet (it opens no window). */
export const roomsOpened: T.OpenRoomRequest[] = [];
/** The pretend room window: which room is open, and why rooms cannot open in the wallet (if so). */
const mockRooms: { session: T.RoomSession | null; blocked: T.AppError | null; bundled: boolean } = { session: null, blocked: null, bundled: true };
/** Test helper: Boostr settings back to their defaults and no rooms opened. */
export function resetMockBoostr() {
  settings.boostr = { ...BOOSTR_DEFAULTS };
  boostrOpened.length = 0;
  roomsOpened.length = 0;
  mockInvites.clear();
  mockInviteNotes.clear();
  mockInviteReceived.clear();
  mockRooms.session = null;
  mockRooms.blocked = null;
  mockRooms.bundled = true;
}
/** The room invitation type (bsty_rooms::invite::CONTENT_TYPE). */
export const ROOM_INVITE_TYPE = 'application/x-globalboost-room-invite+json';
/** Invitations the pretend wallet has opened, and the pretend chain's private notes that are invitations. */
const mockInvites = new Map<string, T.RoomInvite & { password: string }>();
const mockInviteNotes = new Map<string, string>();
interface MockInviteBody { room: string; server: string; password: string; host_key: string; host_name: string; note: string; created: number; expires: number; for: string; pay?: T.RoomPay | null }
/** Test helper: what the pretend chain shows at the addresses of this room's invitations (boosts by address). */
export const mockInviteReceived = new Map<string, { received: number; confirmed: number }>();
/** Test helper: the room window asks the wallet to show something (see room_bridge_request). */
export function mockRoomRequest(request: T.RoomRequest) {
  emit('room-request', request);
}
/**
 * Test helper: an invitation as another wallet would send it. `to` is the messaging key it
 * is sealed for (this wallet's by default). The pretend seal is plain base64.
 */
export function mockSealedInvite(patch: Partial<MockInviteBody> = {}): string {
  const now = Math.floor(Date.now() / 1000);
  const body: MockInviteBody = {
    room: 'gb-k3v9q2m7xatpw4n8c2hs5d', server: settings.boostr.server_url, password: 'k3v9q2m7xatpw4n8c2hs',
    host_key: 'gbmsg1q' + 'h'.repeat(58), host_name: 'Dana', note: '', created: now, expires: now + 86_400, for: MOCK_MESSAGING_KEY, ...patch,
  };
  return 'gbinvite:' + btoa(JSON.stringify(body));
}
// The pretend app (npm run build:mock) lets the accessibility audit and the screenshot
// tour reach the room states that only another wallet or the room window can cause.
if (typeof window !== 'undefined') {
  Object.assign(window, { __gbwMock: { roomRequest: mockRoomRequest, sealedInvite: mockSealedInvite } });
}

/**
 * Test helper: make the private note this wallet holds (see privateNoteCard) a room
 * invitation, as if someone had sent one as a private note on the chain. Returns its id.
 */
export function mockInviteNote(patch: Partial<MockInviteBody> = {}): string {
  const id = txid('private-note') + 'i0';
  mockInviteNotes.set(id, mockSealedInvite(patch));
  return id;
}
function mockOpenInvite(text: string, inscription: string | null): T.RoomInvite {
  // As in the wallet: text that is not an invitation is refused before the wallet is asked for its key.
  const clean = text.trim();
  let body: MockInviteBody;
  try {
    if (!clean.startsWith('gbinvite:')) throw new Error('prefix');
    body = JSON.parse(atob(clean.slice('gbinvite:'.length)));
  } catch {
    throw { code: 'rooms_not_invite', message: 'This is not a sealed invitation.' };
  }
  if (locked) throw { code: 'rpc_-13', message: 'Your wallet is locked. Enter your wallet password to continue.' };
  if (body.for !== MOCK_MESSAGING_KEY) throw { code: 'rooms_invite_not_for_you', message: 'This invitation was sealed for another wallet. Open the wallet it was sent to.' };
  const id = bytesToHex(h('invite' + body.room + body.created)).slice(0, 16);
  const view: T.RoomInvite = {
    id, room: body.room, server: body.server, server_is_yours: body.server === settings.boostr.server_url,
    host_key: body.host_key, host_name: body.host_name, note: body.note, created: body.created, expires: body.expires,
    expired: body.expires !== 0 && body.expires <= Math.floor(Date.now() / 1000), has_password: !!body.password,
    link: `${body.server}/join/${body.room}`, pay: body.pay ?? null, inscription,
  };
  mockInvites.set(id, { ...view, password: body.password });
  return view;
}

/** Test helper: make rooms unavailable inside the wallet (as on a system without WebRTC), or available again. */
export function setMockRoomsBlocked(blocked: T.AppError | null) {
  mockRooms.blocked = blocked;
}
/** Test helper: what the room window would report. */
export function mockRoomEvent(kind: T.RoomEvent['kind'], patch: Partial<T.RoomSession> = {}) {
  if (kind === 'closed') mockRooms.session = null;
  else if (mockRooms.session) mockRooms.session = { ...mockRooms.session, ...patch };
  emit('room-event', { kind, session: mockRooms.session ?? undefined });
}

// Same decision as bsty_rooms::policy::plan for a system whose web view takes a proxy.
function mockRoomPlan(): T.RoomPlan {
  if (settings.tor.mode === 'off') return { proxy_window: false, ice_policy: 'all', confine_webrtc: false, notes: ['server_sees_ip', 'peers_see_ip'] };
  if (settings.boostr.tor_media === 'direct') return { proxy_window: true, ice_policy: 'all', confine_webrtc: false, notes: ['signaling_over_tor', 'peers_see_ip'] };
  return { proxy_window: true, ice_policy: 'relay', confine_webrtc: false, notes: ['signaling_over_tor', 'peers_do_not_see_ip', 'relay_may_see_ip', 'needs_tcp_relay'] };
}
const ROOM_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
const mockRandom = (n: number) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => ROOM_ALPHABET[b % ROOM_ALPHABET.length]).join('');


let utxos: T.Utxo[] = [
  { label: 'Salary, November', amount: 4_250 * COIN, conf: 312, kind: 'bech32', seed: 'u1' },
  { label: 'Mining payout', amount: 3_470_000_000 + 12_345_678, conf: 1450, kind: 'bech32', seed: 'u2' },
  { label: 'From Emme', amount: 1_500 * COIN, conf: 52, kind: 'bech32m', seed: 'u3' },
  { label: null, amount: 2_712.55 * COIN, conf: 6, kind: 'legacy', seed: 'u4' },
  { label: 'Change', amount: 873.1289 * COIN, conf: 2, kind: 'bech32', seed: 'u5' },
  { label: 'Inscription #2041', amount: 10_000, conf: 880, kind: 'bech32m', seed: 'u6', insc: [INSCRIPTION_IDS[0]] },
  { label: 'Inscription #2188', amount: 10_000, conf: 701, kind: 'bech32m', seed: 'u7', insc: [INSCRIPTION_IDS[3]] },
  { label: 'Paper wallet (2019)', amount: 125 * COIN, conf: 9800, kind: 'legacy', seed: 'u8' },
  { label: null, amount: 0.5 * COIN, conf: 0, kind: 'bech32', seed: 'u9' },
].map((u, i) => {
  const id = txid(u.seed);
  const a = addr(u.kind as 'legacy', u.seed);
  return {
    outpoint: `${id}:${i % 3}`,
    txid: id,
    vout: i % 3,
    address: a,
    address_kind: u.kind === 'legacy' ? 'Legacy (P2PKH)' : u.kind === 'bech32' ? 'Native SegWit (P2WPKH)' : 'Taproot (P2TR)',
    address_label: null,
    label: u.label,
    amount: Math.round(u.amount),
    confirmations: u.conf,
    frozen: !!u.insc,
    spendable: true,
    safe: u.conf > 0,
    inscriptions: u.insc ?? [],
  };
});

let txs: T.Tx[] = [
  { cat: 'receive', amt: 1500 * COIN, label: 'From Emme', days: 0.4, conf: 52 },
  { cat: 'send', amt: -250 * COIN, label: 'Blockchain Week venue deposit', days: 1.2, conf: 140 },
  { cat: 'receive', amt: 4250 * COIN, label: 'Salary, November', days: 2.1, conf: 312 },
  { cat: 'generate', amt: 50 * COIN, label: 'Solo mining reward', days: 6, conf: 860 },
  { cat: 'send', amt: -12.5 * COIN, label: 'Coffee with the team', days: 8, conf: 1150 },
  { cat: 'receive', amt: 34.7 * COIN, label: 'Mining pool payout', days: 10, conf: 1450 },
  { cat: 'self', amt: 0, label: 'Consolidation', days: 21, conf: 3000 },
].map((t, i) => ({
  txid: txid('h' + i),
  amount: Math.round(t.amt),
  fee: t.cat === 'send' || t.cat === 'self' ? -2240 : null,
  confirmations: t.conf,
  time: now - Math.round(t.days * 86400),
  height: 470_000 - t.conf,
  category: t.cat,
  address: addr('bech32', 'h' + i),
  label: t.label,
  replaceable: false,
  abandoned: false,
}));

let locked = true;
let pool: T.PoolSnapshot = {
  running: false, started_at: null, exit_code: null, threads: 4,
  stats: { connected: false, pool_url: null, user: null, code_path: null, sha256: null, hashrate: 0, hashrate_15m: null, accepted: 0, submitted: 0, stale: 0, efficiency: null, block_candidates: 0, last_error: null, height: null },
  log_tail: [],
};
const noSweep = (): T.SweepSnapshot => ({ running: false, started_at: null, finished_at: null, options: null, steps: [], result: null, error: null, cancelled: false, stats: structuredClone(pool.stats), log_tail: [] });
let sweep: T.SweepSnapshot = noSweep();
let sweepTimer: ReturnType<typeof setTimeout> | null = null;
/** A bench sweep on the mock's 8-thread CPU (4 cores with SMT, 8 MB L3): 4 threads win. */
const SWEEP_PLAN: [string, number, string, number][] = [
  ['1 core', 1, '0', 1080], ['2 cores', 2, '0-1', 2150], ['4 cores (one thread per core)', 4, '0-3', 4260],
  ['4 cores + 2 SMT', 6, '0-5', 4180], ['4 cores + 4 SMT (all logical CPUs)', 8, '0-7', 3790],
];
let solo: T.InternalMiner = {
  generate: false, genproclimit: 0, hashespersec: 0, state: 'stopped', address: '', blocksfound: 1, blocksstale: 0,
  lastblockheight: 469_140, lastblocktime: now - 6 * 86400, totalhashes: 0, codepath: 'avx2', sha256: 'SHA-NI', uptime: 0,
};
let soloTimer: ReturnType<typeof setInterval> | null = null;
const soloLog: string[] = [
  '2026-12-03T22:04:11Z started 4 threads (avx2 code path, SHA-256 SHA-NI), paying to ' + addr('bech32', 'mine'),
  '2026-12-03T22:04:19Z found block 469140 00000a51c3d8e2b4f6a7c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0',
  '2026-12-04T07:15:02Z stopped',
];

// The built-in node, as the pretend backend runs it.
let bundled: { state: T.NodeDetails['state']; message: string | null; since: number } = { state: 'running', message: null, since: Date.now() - 3 * 3600_000 };
function setBundled(state: T.NodeDetails['state'], message: string | null = null) {
  bundled = { state, message, since: Date.now() };
}
/** Test helper: the built-in node back to running, and the default settings it uses. */
export function resetMockNode() {
  setBundled('running');
  settings.node.backend = 'bundled_node';
  settings.node.prune_mib = 2048;
}
let tor: T.TorStatus = { mode: 'builtin', state: 'ready', proxy_url: 'socks5h://127.0.0.1:49152' };

function overview(): T.WalletOverview {
  const conf = utxos.filter((u) => u.confirmations > 0 && !u.frozen);
  return {
    name: settings.node.wallet || 'Everyday',
    spendable: conf.reduce((a, u) => a + u.amount, 0),
    pending: utxos.filter((u) => u.confirmations === 0).reduce((a, u) => a + u.amount, 0),
    immature: 50 * COIN,
    watch_only_total: null,
    encrypted: true,
    locked,
    unlocked_until: locked ? 0 : now + 300,
    watch_only: false,
    external_signer: false,
    descriptors: true,
    tx_count: txs.length,
    frozen_count: utxos.filter((u) => u.frozen && u.safe).length,
    frozen_value: utxos.filter((u) => u.frozen && u.safe).reduce((a, u) => a + u.amount, 0),
    inscription_count: 2,
  };
}

const inscriptionCards = (): T.InscriptionCard[] =>
  INSCRIPTION_IDS.map((id, i) => ({
    id,
    number: [2041, 2112, 2150, 2188, 2203][i],
    contentType: ['image/svg+xml', 'text/plain;charset=utf-8', 'text/html;charset=utf-8', 'image/svg+xml', 'application/json'][i],
    kind: (['svg', 'text', 'html', 'svg', 'json'] as const)[i],
    contentLength: [1840, 212, 2400, 1320, 180][i],
    genesisHeight: 452_100 + i * 1500,
    genesisTime: now - (40 - i * 6) * 86400,
    location: `${txid('loc' + i)}:0:0`,
    outputValue: 10_000,
    address: i === 0 || i === 3 ? utxos[i === 0 ? 5 : 6].address : addr('bech32m', 'other' + i),
  }));

/** A private note this wallet holds that the Ordinals server has not indexed yet. */
const privateNoteCard = (): T.InscriptionCard => ({
  id: txid('private-note') + 'i0', number: 0, contentType: 'application/x-bsty-sealed', kind: 'other', contentLength: 476,
  genesisHeight: 470_311, genesisTime: now - 600, location: `${txid('private-note')}:0:0`, outputValue: 546, address: utxos[5].address, local: true,
});

function demoPsbt(req: T.SendRequest | null, signed: boolean): T.PsbtView {
  const recipients = req?.recipients ?? [{ address: addr('bech32', 'r1'), amount_boosts: 100 * COIN, subtract_fee: false }];
  const inputs = (req && req.inputs.length ? utxos.filter((u) => req.inputs.includes(u.outpoint)) : [utxos[0]]).map((u) => ({
    outpoint: u.outpoint, amount: u.amount, address: u.address, mine: true, signed, label: u.label, inscriptions: u.inscriptions,
  }));
  const vsize = 11 + inputs.length * 68 + (recipients.length + 1) * 31;
  const rate = req?.fee_rate ?? 2;
  const fee = Math.ceil(vsize * rate);
  const totalIn = inputs.reduce((a, i) => a + (i.amount ?? 0), 0);
  const totalOut = recipients.reduce((a, r) => a + r.amount_boosts, 0);
  const outputs: T.PsbtOutput[] = recipients.map((r, k) => ({
    index: k, address: r.address, script_type: 'witness_v0_keyhash', amount: r.subtract_fee ? r.amount_boosts - fee : r.amount_boosts, mine: false, change: false, label: r.label ?? null,
  }));
  const change = totalIn - totalOut - (recipients.some((r) => r.subtract_fee) ? 0 : fee);
  if (change > 546) outputs.push({ index: outputs.length, address: addr('bech32', 'change'), script_type: 'witness_v0_keyhash', amount: change, mine: true, change: true, label: 'Change' });
  const warnings: T.Warning[] = [];
  if (change < 0) warnings.push({ level: 'danger', message: 'The selected coins do not cover the amount and fee.' });
  return {
    psbt: 'cHNidP8BAH0CAAAAAc' + bytesToHex(h(JSON.stringify(req) + signed)).slice(0, 40) + '==',
    txid: txid(JSON.stringify(req)), inputs, outputs, fee, vsize, fee_rate: rate, complete: signed,
    next: signed ? 'extractor' : 'signer', signed_inputs: signed ? inputs.length : 0, replaceable: true, locktime: 0,
    inscription_flows: [], new_inscriptions: [], warnings, sending_total: totalOut,
    payjoin: req?.payjoin && settings.privacy.payjoin && /^(https:|http:\/\/[^/]+\.onion)/i.test(req.payjoin.endpoint)
      ? { host: new URL(req.payjoin.endpoint).host, onion: new URL(req.payjoin.endpoint).host.endsWith('.onion'), address: recipients[req.payjoin.recipient]?.address ?? '' }
      : null,
  };
}

let lastPsbt: { req: T.SendRequest | null; view: T.PsbtView } | null = null;

// ---- Inscribing (pretend). Same checks and wording as src-tauri/src/commands/inscribe.rs.
const SEALED = 'application/x-bsty-sealed';
export const MOCK_MESSAGING_KEY = 'gbmsg1qtwn5n5xkf3nh47ftx0crv5meuwp09hjnk2cgu938cnugdccg3x7jztu5uc';
type MockDraft = { id: string; req: T.InscribeRequest; signed: boolean; created: number; items: T.InscribeItemView[]; previews: { type: string; body: string }[]; commit: T.PsbtView; reveals: T.PsbtView[] };
const mockDrafts = new Map<string, MockDraft>();
let inscribeRecords: T.InscribeRecord[] = [];
const unsealed = new Map<string, { type: string; body: string }>();
/** Test helper: no drafts, no records, wallet locked. */
export function resetMockInscribe() {
  mockDrafts.clear();
  inscribeRecords = [];
  unsealed.clear();
  locked = true;
  settings.ordinals.broadcast_tor_only = false;
  settings.privacy = { broadcast_tor_only: false, payjoin: true, payjoin_fallback: true };
}
const b64len = (b: string) => Math.floor((b.length * 3) / 4) - (b.endsWith('==') ? 2 : b.endsWith('=') ? 1 : 0);
const decodeB64 = (b: string) => { try { return atob(b); } catch { return ''; } };
const mockPrivacy = (forTx = false, txChoice = false): T.BroadcastPrivacy => {
  const priv = settings.tor.mode !== 'off';
  const tor_only = settings.privacy.broadcast_tor_only || (forTx ? txChoice : settings.ordinals.broadcast_tor_only);
  return {
    tor_on: priv, node_relays_privately: priv, tor_only, can_broadcast: !tor_only || priv,
    message: priv
      ? 'Your node reaches its peers only through Tor, so the network does not see your IP address when it announces these transactions.'
      : tor_only
        ? 'Your node connects to peers directly. "Only broadcast over Tor" is on, so broadcasting is blocked until the node uses Tor (turn on Tor and use the built-in node, or set -proxy for your own node).'
        : 'Your node connects to peers directly, so peers can link these transactions to your IP address. Turn on Tor with the built-in node to hide it.',
  };
};
function mockPrepare(req: T.InscribeRequest): MockDraft {
  if (!req.items.length) throw { code: 'no_items', message: 'Add something to inscribe.' };
  const postage = req.postage ?? settings.ordinals.default_postage;
  if (postage < 546) throw { code: 'postage', message: 'Postage must be at least 546 boosts.' };
  if (!(req.fee_rate > 0)) throw { code: 'inscribe', message: 'the fee rate must be above zero and below 10,000 boost/vB' };
  const items: T.InscribeItemView[] = [];
  const previews: { type: string; body: string }[] = [];
  req.items.forEach((it, n) => {
    const label = (m: string) => `Item ${n + 1}: ${m}`;
    const size = it.body_base64 ? b64len(it.body_base64) : 0;
    if (!size && !it.delegate) throw { code: 'empty', message: label('add content or a delegate') };
    if (size && !it.content_type) throw { code: 'content_type', message: label('choose a content type') };
    if (it.delegate && !/^[0-9a-f]{64}i\d+$/.test(it.delegate.trim())) throw { code: 'delegate', message: label('an inscription id looks like <64 hex characters>i<number>') };
    if (it.metadata_json) { try { JSON.parse(it.metadata_json); } catch (e) { throw { code: 'metadata', message: `The metadata is not valid JSON: ${(e as Error).message}` }; } }
    if (it.private) {
      if (!it.private.passphrase && !it.private.include_self && !it.private.recipients.some((r) => r.trim())) throw { code: 'recipient', message: label('add a recipient\'s messaging key, include yourself, or use a passphrase') };
      if (it.private.passphrase && it.private.passphrase.length < 12) throw { code: 'private', message: label('the passphrase must be at least 12 characters') };
      if (!it.private.passphrase && it.private.include_self && locked) throw { code: 'rpc_-13', message: 'Your wallet is locked. Enter your wallet password to continue.' };
      for (const r of it.private.recipients.filter((x) => x.trim())) if (!/^gbmsg1[02-9ac-hj-np-z]{50,}$/.test(r.trim())) throw { code: 'recipient', message: label('not a messaging key; it starts with gbmsg1') };
    }
    const priv = !!it.private;
    const recipients = priv ? (it.private!.passphrase ? 0 : it.private!.recipients.filter((x) => x.trim()).length + (it.private!.include_self ? 1 : 0)) : 0;
    const padded = priv ? Math.max(256, 2 ** Math.ceil(Math.log2(size + 40))) + 72 * recipients + 70 : size;
    const dest = it.destination?.trim() || addr('bech32m', 'insc-dest' + n + Date.now());
    const meta: T.InscribeItemMeta = {
      content_type: priv ? SEALED : it.content_type ?? null, size: padded, destination: dest, destination_mine: !it.destination?.trim(), private: priv,
      inner_content_type: priv ? it.content_type ?? null : null, recipients, metaprotocol: it.metaprotocol || null, has_metadata: !priv && !!it.metadata_json,
      parent: req.parent || null, delegate: it.delegate?.trim() || null, reinscribes: req.reinscribe || null, inscription_id: null,
    };
    const pub = priv
      ? [`That a private note exists, and its padded size (${padded} bytes)`, recipients ? `That ${recipients} messaging key(s) can open it (not whose)` : 'That it is sealed with a passphrase']
      : [`The content${meta.content_type ? ` (${meta.content_type})` : ''}: anyone can view it, forever, and it cannot be deleted.`, ...(meta.has_metadata ? ['The metadata'] : [])];
    if (meta.parent) pub.push(`That it is a child of ${meta.parent.slice(0, 12)}`);
    if (meta.delegate) pub.push(`That it shows the content of ${meta.delegate.slice(0, 12)}`);
    pub.push(`Who receives it: ${dest}${meta.destination_mine ? ' (this wallet)' : ''}`, 'Which of your coins paid for it, and your change address: this links your wallet to the inscription.');
    const vsize = 120 + Math.ceil(padded / 4) + (req.parent ? 115 : 0);
    items.push({ ...meta, preview_path: `/draft/x/${n}`, reveal_fee: Math.max(Math.ceil(vsize * req.fee_rate), req.parent ? 546 : 0), reveal_vsize: vsize, public: pub, hidden: priv ? ['The content, its real type and its metadata'] : [], curse_risks: (it.metadata_json?.length ?? 0) > 520 ? ['Metadata over 520 bytes is split into several pushes, which ord-globalboost counts as a duplicate field.'] : [] });
    previews.push({ type: it.content_type ?? 'text/plain', body: decodeB64(it.body_base64 ?? '') });
  });
  const id = bytesToHex(h('draft' + Date.now() + Math.random())).slice(0, 24);
  const funding = utxos.find((u) => !u.frozen && u.amount > 100_000)!;
  const commitOuts: T.PsbtOutput[] = items.map((it, k) => ({ index: k, address: addr('bech32m', 'commit' + id + k), script_type: 'witness_v1_taproot', amount: postage + (req.parent ? 0 : it.reveal_fee), mine: false, change: false, label: `Commit for inscription ${k + 1} (only the reveal or this wallet can spend it)` }));
  const commitVsize = 58 + 43 * (items.length + 1);
  const commitFee = Math.ceil(commitVsize * req.fee_rate);
  const committed = commitOuts.reduce((a, o) => a + o.amount, 0);
  commitOuts.push({ index: commitOuts.length, address: addr('bech32m', 'chg' + id), script_type: 'witness_v1_taproot', amount: funding.amount - committed - commitFee, mine: true, change: true, label: null });
  const commit: T.PsbtView = {
    psbt: 'cHNidP8BAI' + id + '==', txid: txid('commit' + id),
    inputs: [{ outpoint: funding.outpoint, amount: funding.amount, address: funding.address, mine: true, signed: false, label: funding.label, inscriptions: [] }],
    outputs: commitOuts, fee: commitFee, vsize: commitVsize, fee_rate: req.fee_rate, complete: false, next: 'signer', signed_inputs: 0, replaceable: true, locktime: 470_312,
    inscription_flows: [], new_inscriptions: [], warnings: [], sending_total: 0,
  };
  const reveals = items.map((it, k): T.PsbtView => ({
    psbt: 'cHNidP8BAF' + id + k + '==', txid: txid('reveal' + id + k),
    inputs: [{ outpoint: `${commit.txid}:${k}`, amount: commitOuts[k].amount, address: commitOuts[k].address, mine: false, signed: false, label: `Commit for inscription ${k + 1}`, inscriptions: [] }],
    outputs: [{ index: 0, address: it.destination, script_type: 'witness_v1_taproot', amount: postage, mine: it.destination_mine, change: false, label: null }],
    fee: it.reveal_fee, vsize: it.reveal_vsize, fee_rate: it.reveal_fee / it.reveal_vsize, complete: false, next: 'signer', signed_inputs: 0, replaceable: true, locktime: 0,
    inscription_flows: [], new_inscriptions: [{ input: 0, content_type: it.content_type, size: it.size, sealed: it.private, parents: it.parent ? [it.parent] : [], delegate: it.delegate ?? null, to: 'output', output_index: 0, to_own_wallet: it.destination_mine, revealed: false }],
    warnings: it.destination_mine ? [] : [{ level: 'caution', message: `This creates an inscription (${it.content_type ?? 'delegate'}) and sends it to output #0 (${it.destination}).` }],
    sending_total: it.destination_mine ? 0 : postage,
  }));
  items.forEach((it, k) => { it.preview_path = `/draft/${id}/${k}`; });
  const d: MockDraft = { id, req, signed: false, created: Date.now(), items, previews, commit, reveals };
  mockDrafts.set(id, d);
  return d;
}
function mockDraftView(d: MockDraft): T.InscribeDraft {
  const fees = d.commit.fee! + d.items.reduce((a, i) => a + i.reveal_fee, 0);
  const postage = d.reveals.reduce((a, r) => a + r.outputs[0].amount, 0);
  const away = d.reveals.filter((r) => !r.outputs[0].mine).reduce((a, r) => a + r.outputs[0].amount, 0);
  const warnings: T.Warning[] = [];
  if (d.items.some((i) => !i.private)) warnings.push({ level: 'info', message: 'Inscriptions are permanent and public. Nobody, including you, can edit or delete them later.' });
  if (d.items.some((i) => !i.destination_mine)) warnings.push({ level: 'caution', message: 'At least one inscription goes to an address outside this wallet. Check it carefully.' });
  const ids = d.signed ? d.reveals.map((r) => `${r.txid}i0`) : [];
  return {
    id: d.id, stage: d.signed ? 'signed' : 'prepared', commit: d.commit, reveals: d.reveals,
    items: d.items.map((i, k) => ({ ...i, inscription_id: ids[k] ?? null })),
    costs: { commit_fee: d.commit.fee!, reveal_fees: fees - d.commit.fee!, postage, fees, total_spent: fees + away },
    privacy: mockPrivacy(), warnings, expires_in_secs: d.signed ? 0 : Math.max(0, 1800 - Math.floor((Date.now() - d.created) / 1000)), inscription_ids: ids,
  };
}
function mockRecordOf(d: MockDraft): T.InscribeRecord {
  const v = mockDraftView(d);
  return {
    id: d.id, wallet: 'Everyday', network: 'mainnet', created_at: Math.floor(Date.now() / 1000), status: 'signed', broadcast_at: null, sent_at: null, error: null,
    items: v.items, signed: { commit_txid: d.commit.txid, reveal_txids: d.reveals.map((r) => r.txid), inscription_ids: v.inscription_ids, parent_location: null, commit_fee: d.commit.fee!, reveal_fees: d.items.map((i) => i.reveal_fee) },
    chain: { commit_confirmations: null, reveal_confirmations: d.reveals.map(() => null), recoverable: false }, total_fees: v.costs.fees,
  };
}
const inscribeHandlers: Record<string, (a: any) => unknown> = {
  ord_inscribe_prepare: (a) => mockDraftView(mockPrepare(a.req)),
  ord_inscribe_draft: (a) => { const d = mockDrafts.get(a.id); if (!d) throw { code: 'draft_gone', message: 'This draft expired. Prepare the inscription again.' }; return mockDraftView(d); },
  ord_inscribe_sign: (a) => {
    const d = mockDrafts.get(a.id);
    if (!d) throw { code: 'draft_gone', message: 'This draft expired. Prepare the inscription again.' };
    if (locked) throw { code: 'rpc_-13', message: 'Your wallet is locked. Enter your wallet password to continue.' };
    d.signed = true;
    d.commit = { ...d.commit, complete: true, next: 'extractor', signed_inputs: d.commit.inputs.length, inputs: d.commit.inputs.map((i) => ({ ...i, signed: true })) };
    d.reveals = d.reveals.map((r) => ({ ...r, complete: true, next: 'extractor', signed_inputs: r.inputs.length, inputs: r.inputs.map((i) => ({ ...i, signed: true })), new_inscriptions: r.new_inscriptions.map((n) => ({ ...n, revealed: true })) }));
    inscribeRecords = [mockRecordOf(d), ...inscribeRecords.filter((r) => r.id !== d.id)];
    return mockDraftView(d);
  },
  ord_inscribe_discard: (a) => {
    const r = inscribeRecords.find((x) => x.id === a.id);
    if (r && (r.status === 'broadcast' || r.status === 'recovered')) throw { code: 'already_sent', message: 'This inscription was already broadcast; it can no longer be discarded.' };
    mockDrafts.delete(a.id);
    inscribeRecords = inscribeRecords.filter((x) => x.id !== a.id);
  },
  ord_inscribe_broadcast: (a) => {
    const r = inscribeRecords.find((x) => x.id === a.id);
    if (!r) throw { code: 'not_found', message: 'That inscription record was not found.' };
    const p = mockPrivacy();
    if (!p.can_broadcast) throw { code: 'tor_only', message: p.message };
    if (a.delayMinutes) {
      Object.assign(r, { status: 'scheduled', broadcast_at: Math.floor(Date.now() / 1000) + a.delayMinutes * 60 });
    } else {
      Object.assign(r, { status: 'broadcast', sent_at: Math.floor(Date.now() / 1000), error: null, chain: { commit_confirmations: 0, reveal_confirmations: r.signed.reveal_txids.map(() => 0), recoverable: false } });
      mockDrafts.delete(a.id);
    }
    return r;
  },
  ord_inscribe_cancel: (a) => { const r = inscribeRecords.find((x) => x.id === a.id)!; if (r.status === 'scheduled') Object.assign(r, { status: 'signed', broadcast_at: null }); return r; },
  ord_inscribe_records: () => inscribeRecords,
  ord_inscribe_recover: () => ({ ...demoPsbt(null, false), warnings: [{ level: 'info', message: 'This sends the funds locked for the inscription back to your wallet. The inscription will not be created.' }] }),
  ord_inscribe_export: () => JSON.stringify({ version: 1, records: inscribeRecords }, null, 2),
  ord_inscribe_import: (a) => { const f = JSON.parse(a.text); const add = (f.records ?? []).filter((r: T.InscribeRecord) => !inscribeRecords.some((x) => x.id === r.id)); inscribeRecords = [...inscribeRecords, ...add]; return add.length; },
  ord_broadcast_privacy: () => mockPrivacy(),
  ord_messaging_key: () => { if (locked) throw { code: 'rpc_-13', message: 'Your wallet is locked. Enter your wallet password to continue.' }; return { key: MOCK_MESSAGING_KEY }; },
  ord_unseal: (a) => {
    if (!a.passphrase && locked) throw { code: 'rpc_-13', message: 'Your wallet is locked. Enter your wallet password to continue.' };
    if (a.passphrase && a.passphrase !== 'correct horse battery staple') throw { code: 'unseal', message: 'wrong passphrase' };
    const token = bytesToHex(h('u' + a.id)).slice(0, 16);
    // A private note that is a room invitation (see mockInviteNote).
    if (mockInviteNotes.has(a.id)) return { content_type: ROOM_INVITE_TYPE, kind: 'other', path: `/unsealed/${token}`, size: 400, text: null, metadata: null };
    const body = 'Meet at the usual place at noon. Bring the paper wallet.';
    unsealed.set(token, { type: 'text/plain;charset=utf-8', body });
    return { content_type: 'text/plain;charset=utf-8', kind: 'text', path: `/unsealed/${token}`, size: body.length, text: body, metadata: null };
  },
  ord_unseal_close: () => { unsealed.clear(); },
  ord_content: (a) => {
    const [, root, one, two] = (a.path as string).split('/');
    const found = root === 'content' ? mockContent(one) : root === 'draft' ? mockDrafts.get(one)?.previews[Number(two)] : unsealed.get(one);
    if (!found) throw { code: 'not_found', message: 'That content is not available any more.' };
    const bytes = new TextEncoder().encode(found.body);
    return { content_type: found.type, body_base64: btoa(String.fromCharCode(...bytes)), size: bytes.length };
  },
  ord_save_content: () => undefined,
  market_review_offer: (a) => mockSellOffer(a.text),
  market_sign_offer: (a) => {
    const offer = mockSellOffer(a.expected);
    if (!offer.payout_mine && !a.allowExternalPayout) throw { code: 'sell_offer', message: 'The payment goes to an address outside this wallet. Confirm that this is what you want.' };
    if (locked) throw { code: 'rpc_-13', message: 'Your wallet is locked. Enter your wallet password to continue.' };
    return { psbt: MOCK_SIGNED_OFFER };
  },
  market_review_purchase: (a) => mockPurchase(a.text),
  market_sign_purchase: (a) => {
    const p = mockPurchase(a.expected);
    if (!p.receive_mine && !a.allowExternalReceive) throw { code: 'purchase', message: 'The inscription goes to an address outside this wallet. Confirm that this is what you want.' };
    if (locked) throw { code: 'rpc_-13', message: 'Your wallet is locked. Enter your wallet password to continue.' };
    return { psbt: MOCK_SIGNED_PURCHASE };
  },
};

export const MOCK_SIGNED_PURCHASE = 'cHNidP8BAHSignedPurchaseMock==';
/** A pretend purchase of an inscription from someone else. "external" sends it to another wallet. */
function mockPurchase(text: string): T.Purchase {
  const psbt = /cHNidP8[A-Za-z0-9+/=]*/.exec(text)?.[0];
  if (!psbt) throw { code: 'bad_psbt', message: 'That is not a PSBT. A PSBT in text form starts with cHNidP8.' };
  if (text.includes('ANYONECANPAY')) throw { code: 'purchase', message: "This is a seller's offer, not a purchase. If you are selling, use the List for sale tab." };
  const external = text.includes('external');
  const price = 25 * COIN;
  const seller = addr('bech32', 'seller');
  const view = demoPsbt({ recipients: [{ address: seller, amount_boosts: price, subtract_fee: false }], inputs: [], fee_rate: 2 } as unknown as T.SendRequest, false);
  const fee = view.fee ?? 0;
  const amount = view.inputs.reduce((a, i) => a + (i.amount ?? 0), 0);
  return {
    psbt: external ? `${psbt} external` : psbt,
    inscriptions: inscriptionCards().slice(2, 3), price, seller_address: seller,
    paid_from: [{ address: view.inputs[0].address ?? '', amount, coins: 3 }],
    receive_address: external ? addr('bech32m', 'elsewhere') : addr('bech32m', 'receive'), receive_mine: !external, receive_taproot: true,
    fee, total: price + fee, returned: amount - price - fee, own_listing: false, view: { ...view, market: 'buy' },
  };
}

export const MOCK_SIGNED_OFFER = 'cHNidP8BAHSigned0fferMock==';
/** A pretend marketplace offer. Add "external" to the pasted text to pay another wallet. */
function mockSellOffer(text: string): T.SellOffer {
  const psbt = /cHNidP8[A-Za-z0-9+/=]*/.exec(text)?.[0];
  if (!psbt) throw { code: 'bad_psbt', message: 'That is not a PSBT. A PSBT in text form starts with cHNidP8.' };
  const external = text.includes('external');
  return {
    psbt: text.includes('external') ? `${psbt} external` : psbt,
    outpoint: 'ab'.repeat(32) + ':0', coin_value: 10_000, price: 2_500_000_000,
    payout_address: external ? 'gb1qsomeoneelse0000000000000000000000000' : 'gb1qyourownaddress00000000000000000000000',
    payout_mine: !external,
    inscriptions: inscriptionCards().slice(0, 1),
  };
}

const handlers: Record<string, (a: any) => unknown> = {
  app_info: () => ({ version: '0.1.0', tor_embedded: true, platform: 'linux', cpus: 8, miner_bundled: true, node_bundled: true }),
  get_settings: () => structuredClone(settings),
  save_settings: (a) => (settings = structuredClone(a.settings)),
  log_tail: () => '2026-12-09T15:02:11Z INFO GlobalBoost Wallet 0.1.0 starting\n2026-12-09T15:02:12Z INFO Tor bootstrapped (100%)\n2026-12-09T15:02:13Z INFO connected to GlobalBoost Core 25.1.0',
  connect_node: () => handlers.node_status({}),
  node_status: () => {
    if (settings.node.backend === 'bundled_node' && bundled.state !== 'running') {
      return {
        connected: false, backend: 'bundled_node', network: 'mainnet', blocks: 0, headers: 0, progress: 0, syncing: false, peers: 0, version: '', onion_peers: false, pruned: false, via_tor: false, warnings: [],
        error: bundled.state === 'failed' ? { code: 'node_failed', message: bundled.message ?? 'The built-in node stopped.' } : bundled.state === 'stopped' ? { code: 'node_stopped', message: 'The built-in node is not running. Start it on the Node screen.' } : null,
        wallet: null, starting: bundled.state === 'starting' ? bundled.message ?? 'Starting the node' : null,
      };
    }
    return handlers.node_status_connected({});
  },
  node_status_connected: () => ({ starting: null, connected: true, backend: settings.node.backend, network: 'mainnet', blocks: 470_312, headers: 470_312, progress: 0.99999, syncing: false, peers: 9, version: 'GlobalBoostCore:25.1.0', onion_peers: true, pruned: false, via_tor: settings.tor.mode !== 'off', warnings: [], error: null, wallet: settings.node.wallet }),
  node_details: (): T.NodeDetails => {
    const running = bundled.state === 'running';
    return {
      included: true, in_use: settings.node.backend === 'bundled_node', state: bundled.state, message: bundled.message, network: 'mainnet',
      datadir: '/home/you/.local/share/ai.globalboost.wallet/node', rpc_port: 28225, prune_mib: settings.node.prune_mib,
      disk_bytes: running ? 1_284_000_000 : 1_280_000_000, blocks_bytes: running ? 902_000_000 : 0, pruned: settings.node.prune_mib > 0, prune_height: null,
      blocks: running ? 470_312 : 0, headers: running ? 470_312 : 0, progress: running ? 0.99999 : 0, syncing: false, peers: running ? 9 : 0, peers_out: running ? 9 : 0,
      tor: settings.tor.mode !== 'off', version: running ? 'GlobalBoostCore:25.1.0' : '', uptime_secs: running ? Math.round((Date.now() - bundled.since) / 1000) : 0, adopted: false,
      log_tail: [
        '2026-12-10T01:02:03Z GlobalBoost Core version v25.1.0 (release build)',
        '2026-12-10T01:02:04Z Using data directory /home/you/.local/share/ai.globalboost.wallet/node',
        '2026-12-10T01:02:09Z Loaded best chain: hashBestChain=00000c2f... height=470301',
        '2026-12-10T01:02:15Z New outbound peer connected: version: 70016, blocks=470312, peer=3 (outbound-full-relay)',
        '2026-12-10T01:03:40Z UpdateTip: new best=00000a8e... height=470312 version=0x20000000 log2_work=62.41 tx=1302114 date=2026-12-10T01:03:21Z progress=1.000000',
      ],
    };
  },
  start_bundled_node: async () => {
    settings.node.backend = 'bundled_node';
    if (bundled.state !== 'running') {
      setBundled('starting', 'Loading block index');
      setTimeout(() => setBundled('running'), 1500);
    }
    return handlers.node_status({});
  },
  stop_bundled_node: async () => { setBundled('stopping'); await wait(300); setBundled('stopped'); },
  restart_bundled_node: async () => { setBundled('starting', 'Starting the node'); setTimeout(() => setBundled('running'), 1500); return handlers.node_status({}); },
  set_node_storage: (a) => { settings.node.prune_mib = a.pruneMib; },
  list_addresses: (): T.WalletAddress[] => [
    { address: addr('bech32', 'mine'), label: 'Mining', received: 50 * COIN },
    ...utxos.filter((u) => u.address).map((u) => ({ address: u.address!, label: u.label ?? '', received: u.amount })),
  ],
  detect_local_node: () => ({ datadir: '/home/you/.globalboost', datadir_exists: true, cookie_found: true, conf_found: true, rpc_port: 8225 }),
  list_wallets: () => ({ loaded: ['Everyday'], on_disk: ['Everyday', 'Family vault (2 of 3)', 'Mining'], current: settings.node.wallet }),
  open_wallet: (a) => { settings.node.wallet = a.name; return overview(); },
  create_wallet: (a) => { settings.node.wallet = a.req.name; return overview(); },
  wallet_overview: () => overview(),
  list_utxos: () => structuredClone(utxos),
  set_utxo_frozen: (a) => { utxos = utxos.map((u) => (a.outpoints.includes(u.outpoint) ? { ...u, frozen: a.frozen } : u)); },
  list_transactions: () => structuredClone(txs),
  new_address: (a) => {
    const kind = a.kind as string;
    const address = addr(kind === 'legacy' ? 'legacy' : kind === 'bech32m' ? 'bech32m' : 'bech32', 'new' + Math.random());
    const isBech = address.startsWith('gb1');
    const q = new URLSearchParams();
    if (a.amountBoosts) q.set('amount', String(a.amountBoosts / COIN));
    if (a.label) q.set('label', a.label);
    const qs = q.toString();
    return { address, uri: `globalboost:${isBech ? address.toUpperCase() : address}${qs ? '?' + qs : ''}`, kind: kind === 'legacy' ? 'Legacy (P2PKH)' : kind === 'bech32m' ? 'Taproot (P2TR)' : 'Native SegWit (P2WPKH)' };
  },
  set_address_label: () => undefined,
  check_address: (a) => {
    try {
      // Validation runs in the UI with the same rules; mirror it here.
      return { valid: /^(Y|X|gb1|y)/.test(a.address.trim()), kind: a.address.startsWith('gb1p') ? 'Taproot (P2TR)' : a.address.startsWith('gb1') ? 'Native SegWit (P2WPKH)' : 'Legacy (P2PKH)', mine: utxos.some((u) => u.address === a.address.trim()), message: null };
    } catch {
      return { valid: false, kind: null, mine: false, message: 'Invalid address' };
    }
  },
  unlock_wallet: (a) => { if (a.passphrase.length < 4) throw { code: 'rpc_-14', message: 'That wallet password is not correct.' }; locked = false; },
  lock_wallet: () => { locked = true; },
  encrypt_wallet: () => undefined,
  backup_wallet: () => undefined,
  import_paper_wallet: () => ({ address: addr('legacy', 'paper'), legacy_format: false, rescanning: true }),
  estimate_fees: () => ({ fast: 4, normal: 2, slow: 1, source: 'Your node' }),
  create_psbt: (a) => { const view = demoPsbt(a.req, false); lastPsbt = { req: a.req, view }; return view; },
  analyze_psbt: (a) => {
    const text = String(a.psbt ?? '');
    if (text.includes('ANYONECANPAY')) return { ...demoPsbt(null, false), psbt: /cHNidP8[A-Za-z0-9+/=]*/.exec(text)?.[0] ?? '', market: 'sell' };
    return lastPsbt?.view ?? demoPsbt(null, false);
  },
  update_psbt: () => lastPsbt?.view ?? demoPsbt(null, false),
  sign_psbt: () => {
    if (locked) throw { code: 'rpc_-13', message: 'Your wallet is locked. Enter your wallet password to continue.' };
    const view = demoPsbt(lastPsbt?.req ?? null, true);
    lastPsbt = { req: lastPsbt?.req ?? null, view };
    return view;
  },
  combine_psbts: () => demoPsbt(null, true),
  broadcast_privacy: (a) => mockPrivacy(true, !!a.torOnly),
  payjoin_send: (a) => {
    const p = mockPrivacy(true, !!a.torOnly);
    if (!p.can_broadcast) throw { code: 'tor_only', message: p.message };
    const v = lastPsbt?.view;
    if (!v?.payjoin) throw { code: 'no_payjoin', message: 'This payment has no PayJoin offer. Broadcast it normally.' };
    const r = handlers.broadcast_psbt({ psbt: a.psbt, label: a.label }) as { txid: string };
    return { txid: r.txid, payjoined: true, receiver_inputs: 1, fallback_reason: null };
  },
  broadcast_psbt: (a) => {
    const p = mockPrivacy(true, !!a.torOnly);
    if (!p.can_broadcast) throw { code: 'tor_only', message: p.message };
    const v = lastPsbt?.view;
    const id = v?.txid ?? txid('b' + Date.now());
    txs = [{ txid: id, amount: -(v?.sending_total ?? 0) - (v?.fee ?? 0), fee: -(v?.fee ?? 0), confirmations: 0, time: Math.floor(Date.now() / 1000), height: null, category: 'send', address: v?.outputs[0]?.address ?? null, label: a.label ?? null, replaceable: true, abandoned: false }, ...txs];
    return { txid: id };
  },
  bump_fee: () => demoPsbt(null, false),
  multisig_preview: (a) => ({
    receive_descriptor: `wsh(sortedmulti(${a.spec.threshold},${a.spec.cosigners.map((c: T.Cosigner) => `[${c.fingerprint}/48h/0h/0h/2h]${c.xpub.slice(0, 16)}.../0/*`).join(',')}))#8f3kq2xw`,
    change_descriptor: `wsh(sortedmulti(${a.spec.threshold},...)/1/*)#tq4m9zcc`,
    first_addresses: [0, 1, 2, 3, 4].map((i) => encodeSegwit(P.hrp, 0, h('ms' + i))),
    config_file: `# GlobalBoost (BSTY) multisig set-up file\nName: ${a.spec.name}\nPolicy: ${a.spec.threshold} of ${a.spec.cosigners.length}\nFormat: P2WSH\n` + a.spec.cosigners.map((c: T.Cosigner) => `\nDerivation: m/48'/0'/0'/2'\n${c.fingerprint.toUpperCase()}: ${c.xpub}`).join('\n'),
  }),
  create_multisig_wallet: (a) => { settings.node.wallet = a.spec.name; return handlers.multisig_preview(a); },
  set_label: (a) => {
    if (a.kind === 'output') utxos = utxos.map((u) => (u.outpoint === a.reference ? { ...u, label: a.label || null } : u));
    if (a.kind === 'tx') txs = txs.map((t) => (t.txid === a.reference ? { ...t, label: a.label || null } : t));
  },
  export_labels: () => utxos.filter((u) => u.label).map((u) => JSON.stringify({ type: 'output', ref: u.outpoint, label: u.label })).join('\n') + '\n',
  import_labels: () => ({ imported: 12, skipped: 0 }),
  tor_status: () => tor,
  tor_apply: async () => {
    if (settings.tor.mode === 'off') { tor = { mode: 'off', state: 'off', proxy_url: null }; emit('tor-status', tor); return tor; }
    for (const p of [0.1, 0.45, 0.8]) { tor = { mode: settings.tor.mode, state: 'starting', progress: p, message: 'Loading Tor directory', proxy_url: null }; emit('tor-status', tor); await wait(300); }
    tor = { mode: settings.tor.mode, state: 'ready', proxy_url: 'socks5h://127.0.0.1:49152' }; emit('tor-status', tor); return tor;
  },
  miner_status: () => ({
    cpus: 8, solo_supported: true, solo: structuredClone(solo), network_hashrate: 184_000, difficulty: 0.0421, height: 470_312,
    expected_block_secs: solo.hashespersec > 0 ? (600 * 184_000) / solo.hashespersec : null, pool: structuredClone(pool), pool_binary_found: true, sweep_running: sweep.running,
    solo_state_text: solo.generate ? 'Mining' : 'Stopped', block_reward: 25,
    solo_bsty_per_day: solo.generate && solo.hashespersec > 0 ? (solo.hashespersec / 184_000) * 144 * 25 : null,
    pool_bsty_per_day: pool.running ? (pool.stats.hashrate / 184_000) * 144 * 25 : null,
    node_syncing: false, solo_log: soloLog.slice(-30),
  }),
  solo_start: (a) => {
    solo = { ...solo, generate: true, genproclimit: a.threads, state: 'mining', address: a.address ?? addr('bech32', 'mine'), uptime: 0, hashespersec: 1050 * a.threads };
    soloLog.push(`${new Date().toISOString().slice(0, 19)}Z started ${a.threads} threads (avx2 code path, SHA-256 SHA-NI), paying to ${solo.address}`);
    if (soloTimer) clearInterval(soloTimer);
    soloTimer = setInterval(() => { solo.uptime += 1; solo.hashespersec = 1050 * solo.genproclimit * (0.95 + Math.random() * 0.1); solo.totalhashes += Math.round(solo.hashespersec); }, 1000);
    return solo.address;
  },
  solo_stop: () => { if (soloTimer) clearInterval(soloTimer); solo = { ...solo, generate: false, genproclimit: 0, hashespersec: 0, state: 'stopped' }; },
  pool_start: (a) => {
    if (sweep.running) throw { code: 'sweep_running', message: 'A bench sweep is measuring. Wait for it to finish, or stop it, then start mining.' };
    settings.miner = { ...settings.miner, threads: a.config.threads, placement: a.config.placement ?? 'physical', cpu_list: a.config.cpu_list ?? '', hugepages: a.config.hugepages ?? true };
    const huge = a.config.hugepages !== false;
    pool = { ...pool, running: true, started_at: now, threads: a.config.threads, stats: { ...pool.stats, connected: true, pool_url: a.config.url, user: a.config.user, code_path: 'avx2', sha256: 'SHA-NI', hashrate: 1040 * a.config.threads, accepted: 0, submitted: 0,
      cpu_summary: '8 logical, 4 physical cores, 1 L3 domain, 8 MB L3, 512 KB L2 per core',
      memory: `${a.config.threads} x 2 MB = ${a.config.threads * 2} MB (${a.config.threads > 4 ? `${a.config.threads * 2} MB, L3 is only 8 MB` : `${a.config.threads * 2} MB of 8 MB L3`})`,
      over_l3: a.config.threads > 4, l3_suggested_threads: a.config.threads > 4 ? 4 : null,
      hugepages: huge ? 'all' : 'off', hugepages_text: huge ? `all ${a.config.threads} scratchpads on 2 MB pages (${a.config.threads} THP)` : `off (--no-hugepages), ${a.config.threads} scratchpads on 4 KB pages`, hugepages_why: null, hugepages_fix: null } };
    pool.log_tail = [`[${new Date().toLocaleTimeString()}] Hash code path: avx2, SHA-256: SHA-NI, self-test passed`, `[${new Date().toLocaleTimeString()}] Connected to ${a.config.url}`, `[${new Date().toLocaleTimeString()}] Authorized as ${a.config.user}`];
    return pool;
  },
  pool_stop: () => { pool = { ...pool, running: false, stats: { ...pool.stats, connected: false } }; return pool; },
  miner_sweep_start: (a) => {
    if (pool.running || solo.generate) throw { code: 'mining', message: 'Stop mining first: the bench sweep needs every CPU to measure fairly.' };
    const t = () => `[${new Date().toLocaleTimeString()}]`;
    sweep = { ...noSweep(), running: true, started_at: Math.floor(Date.now() / 1000), options: a.options,
      stats: { ...pool.stats, code_path: 'avx2', sha256: 'SHA-NI', cpu_summary: '8 logical, 4 physical cores, 1 L3 domain, 8 MB L3, 512 KB L2 per core', memory: '8 x 2 MB = 16 MB (16 MB, L3 is only 8 MB)', over_l3: true, l3_suggested_threads: 4, hugepages: 'all', hugepages_text: 'all 8 scratchpads on 2 MB pages (8 THP)' } };
    settings.miner.sweep_step_secs = a.options.step_secs;
    let i = 0;
    const tick = () => {
      if (!sweep.running) return;
      if (i < SWEEP_PLAN.length) {
        const [label, n, cpus, rate] = SWEEP_PLAN[i];
        sweep = { ...sweep, steps: [...sweep.steps, { step: i + 1, steps: SWEEP_PLAN.length, check: false, label, hashrate: rate, per_thread: rate / n, cpus }], log_tail: [...sweep.log_tail, `${t()}   [${i + 1}/${SWEEP_PLAN.length}] ${label}`] };
        i += 1;
        emit('miner-sweep', sweep);
        sweepTimer = setTimeout(tick, 120);
        return;
      }
      const result: T.SweepResult = {
        threads: 4, hashrate: 4260, cpu_list: '0-3', not_pinned: false, no_hugepages: false, impl_name: null, code_path: 'avx2',
        placement_label: '4 cores (one thread per core)', pinning_gain_pct: 3.1, hugepages_gain_pct: 6.4,
        scratchpad_note: '4 x 2 MB = 8 MB, 8 MB of 8 MB L3', fewer_threads_note: null, notes: [],
        launch_command: 'bsty-miner -o stratum+tcp://POOL_HOST:PORT -u YOUR_BSTY_ADDRESS.WORKER -p x -t 4 --cpu-list 0-3',
        table: ['Thread sweep results (avx2, 2 MB pages, 15 s per step):'], measured_at: Math.floor(Date.now() / 1000),
      };
      sweep = { ...sweep, running: false, finished_at: Math.floor(Date.now() / 1000), result };
      emit('miner-sweep', sweep);
    };
    sweepTimer = setTimeout(tick, 120);
    return sweep;
  },
  miner_sweep_status: () => sweep,
  miner_sweep_cancel: () => { if (sweepTimer) clearTimeout(sweepTimer); if (sweep.running) sweep = { ...sweep, running: false, cancelled: true, finished_at: Math.floor(Date.now() / 1000) }; emit('miner-sweep', sweep); return sweep; },
  miner_use_sweep: () => {
    const r = sweep.result;
    if (!r) throw { code: 'no_sweep', message: 'Run a bench sweep first.' };
    settings.miner = { ...settings.miner, threads: r.threads, cpu_list: r.cpu_list ?? '', placement: r.not_pinned ? 'os' : settings.miner.placement, hugepages: !r.no_hugepages, last_sweep: r };
    return { threads: r.threads, placement: settings.miner.placement, cpu_list: settings.miner.cpu_list, hugepages: settings.miner.hugepages };
  },
  miner_tuning_save: (a) => {
    if (a.tuning.cpu_list.trim() && !/^[0-9]+(-[0-9]+)?(,\s*[0-9]+(-[0-9]+)?)*$/.test(a.tuning.cpu_list.trim())) throw { code: 'miner', message: 'The CPU list should look like 0-7 or 0,2,4,6 (CPU numbers from 0 to 1023).' };
    settings.miner = { ...settings.miner, ...a.tuning, cpu_list: a.tuning.cpu_list.trim() };
    return a.tuning;
  },
  miner_hugepage_setup: (a) => ({
    output: `Huge pages for ${a.threads} mining threads: ${a.threads} x 2 MB = ${a.threads * 2} MB\n\nExplicit 2 MB huge pages (vm.nr_hugepages): 0 reserved, 0 free\nTransparent huge pages: madvise\n\nReserve ${a.threads} pages (needs root; lasts until reboot):\n  sudo sysctl -w vm.nr_hugepages=${a.threads}\n\nTest allocation: ${a.threads} of ${a.threads} scratchpads on 2 MB pages (${a.threads} THP)`,
    test_huge: a.threads, test_total: a.threads, changed: false, exit_code: 0,
  }),
  ord_inscriptions: (a) => ({ total: 5, page: a.page, limit: 48, inscriptions: inscriptionCards() }),
  ord_inscription: (a) => {
    const c = inscriptionCards().find((x) => x.id === a.id) ?? inscriptionCards()[0];
    return {
      id: c.id, number: c.number, contentType: c.contentType, contentLength: c.contentLength, kind: c.kind, contentAvailable: true,
      genesis: { txid: c.id.slice(0, 64), height: c.genesisHeight, time: c.genesisTime, fee: 4120 },
      location: { txid: c.location!.split(':')[0], vout: 0, offset: 0, satpoint: c.location! }, lost: false, address: c.address ?? null,
      outputValue: 10_000, boost: 23_512_000_000_000 + c.number, satInfo: { rarity: 'common', name: 'bstyxqzk' }, metaprotocol: null,
      parents: [], children: [], transferCount: 2, confirmations: 470_312 - (c.genesisHeight ?? 0), previous: null, next: null,
    };
  },
  ord_transfers: (a) => [
    { kind: 'genesis', txid: a.id.slice(0, 64), height: 452_100, time: now - 40 * 86400, satpoint: `${a.id.slice(0, 64)}:0:0`, address: addr('bech32m', 'creator'), value: 10_000, lost: false },
    { kind: 'transfer', txid: txid('t1'), height: 460_120, time: now - 20 * 86400, satpoint: `${txid('t1')}:0:0`, address: addr('bech32m', 'mid'), value: 10_000, lost: false },
  ],
  ord_mempool: () => ({
    summary: {
      count: 37, vsize: 18_402, totalFees: 61_200, minFeeRate: 1,
      projectedBlocks: [{ index: 0, txCount: 37, vsize: 18_402, totalFees: 61_200, medianFee: 2.1, feeRange: [1, 1.5, 2, 3, 6, 12] }],
      recommended: { fastestFee: 4, halfHourFee: 2, hourFee: 1, economyFee: 1, minimumFee: 1 }, updatedAt: Date.now(),
    },
    recent: Array.from({ length: 8 }, (_, i) => ({ txid: txid('m' + i + Math.floor(Date.now() / 5000)), vsize: 141 + i * 37, fee: 300 + i * 140, feeRate: 2 + (i % 3), time: Math.floor(Date.now() / 1000) - i * 7, value: (i + 1) * 12.5 * COIN, inscriptions: i === 2 ? 1 : 0 })),
    server: settings.ordinals.server_url,
  }),
  ord_wallet_inscriptions: () => ({ inscriptions: [...inscriptionCards().filter((_, i) => i === 0 || i === 3), privateNoteCard()], protected_now: 0, addresses_checked: 9, server_error: null, found_locally: 1 }),
  ...inscribeHandlers,
  ord_plan_transfer: (a) => ({
    inputs: [{ txid: utxos[5].txid, vout: utxos[5].vout, value: 10_000, kind: 'p2tr', inscribed: true }, { txid: utxos[4].txid, vout: utxos[4].vout, value: utxos[4].amount, kind: 'p2wpkh', inscribed: false }],
    outputs: [{ address: a.recipient, value: 10_000, role: 'recipient' }, { address: addr('bech32m', 'chg'), value: utxos[4].amount - Math.ceil(232 * a.feeRate), role: 'change' }],
    fee: Math.ceil(232 * a.feeRate), vsize: 232, recipient_index: 0,
  }),
  ord_build_transfer: (a) => ({
    ...demoPsbt(null, false),
    inputs: a.plan.inputs.map((i: T.TransferPlan['inputs'][0], k: number) => ({ outpoint: `${i.txid}:${i.vout}`, amount: i.value, address: utxos[5 - k].address, mine: true, signed: false, label: k === 0 ? 'Inscription #2041' : 'Change', inscriptions: k === 0 ? [INSCRIPTION_IDS[0]] : [] })),
    outputs: a.plan.outputs.map((o: T.TransferPlan['outputs'][0], k: number) => ({ index: k, address: o.address, script_type: 'witness_v1_taproot', amount: o.value, mine: o.role !== 'recipient', change: o.role === 'change', label: null })),
    fee: a.plan.fee, vsize: a.plan.vsize, fee_rate: a.plan.fee / a.plan.vsize,
    inscription_flows: [{ inscription_id: INSCRIPTION_IDS[0], from_input: 0, to: 'output', output_index: 0, to_own_wallet: false }],
    warnings: [{ level: 'caution', message: `Inscription ${INSCRIPTION_IDS[0].slice(0, 8)}... will be sent to output #0.` }],
  }),
  ai_discover: () => [{ name: 'Ollama', base_url: 'http://localhost:11434/v1', models: ['globalboost-1', 'llama3.2:3b', 'qwen2.5:7b'] }],
  ai_models: () => ['globalboost-1', 'llama3.2:3b', 'qwen2.5:7b'],
  ai_chat: async (a) => {
    const reply = `This is the demo backend, so no model ran. In the desktop app your message goes only to ${a.baseUrl} on this computer, and the reply streams in here word by word.`;
    let out = '';
    for (const w of reply.split(/(?<= )/)) {
      if (cancelled.has(a.jobId)) break;
      out += w;
      emit('ai-delta', { job_id: a.jobId, delta: w });
      await wait(35);
    }
    return { content: out, cancelled: cancelled.has(a.jobId), elapsed_ms: 900 };
  },
  ai_cancel: (a) => { cancelled.add(a.jobId); },
  open_studio_window: () => undefined,
  // Same rules as src-tauri/src/commands/boostr.rs.
  open_boostr_room: (a) => {
    if (!settings.boostr.enabled) throw { code: 'boostr_off', message: 'Video rooms are turned off. Turn them on in Settings > Video rooms.' };
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(a.room)) throw { code: 'bad_room', message: 'Room names can use letters A to Z, numbers, dashes and underscores, up to 80 characters.' };
    const url = `${settings.boostr.server_url}/join/${a.room}`;
    boostrOpened.push(url);
    return url;
  },
  // Same rules as src-tauri/src/commands/rooms.rs.
  rooms_overview: (): T.RoomsOverview => ({
    bundled: mockRooms.bundled,
    enabled: settings.boostr.enabled,
    in_app: settings.boostr.in_app,
    server: settings.boostr.server_url,
    plan: mockRooms.blocked ? null : mockRoomPlan(),
    blocked: mockRooms.blocked,
    session: mockRooms.session,
  }),
  rooms_check_server: (): T.RoomServerInfo => {
    if (settings.boostr.server_url.includes('stock')) throw { code: 'rooms_server_not_private', message: 'This is not a GlobalBoost private-rooms server (it may be a standard MiroTalk server, which can record). Rooms on it open in your web browser, not inside the wallet.' };
    return { fork: 'globalboost-private-rooms', fork_version: 1, upstream_version: '2.4.31', recording: false, capture: false, analytics: false, lobby_default: true };
  },
  rooms_open: (a): T.RoomSession => {
    const req = a.req as T.OpenRoomRequest;
    if (!settings.boostr.enabled) throw { code: 'boostr_off', message: 'Video rooms are turned off. Turn them on in Settings > Video rooms.' };
    if (!settings.boostr.in_app) throw { code: 'rooms_in_app_off', message: 'Opening rooms inside the wallet is turned off in Settings > Video rooms.' };
    if (mockRooms.blocked) throw mockRooms.blocked;
    if (settings.boostr.server_url.includes('stock')) throw { code: 'rooms_server_not_private', message: 'This is not a GlobalBoost private-rooms server (it may be a standard MiroTalk server, which can record). Rooms on it open in your web browser, not inside the wallet.' };
    const invited = req.invite ? mockInvites.get(req.invite) : null;
    if (req.invite && !invited) throw { code: 'rooms_invite_unknown', message: 'Open the invitation again, then join.' };
    if (invited?.expired) throw { code: 'rooms_invite_expired', message: 'This invitation has ended. Ask for a new one.' };
    const host = !!req.host && !invited;
    const room = invited?.room ?? (req.room?.trim() || (host ? `gb-${mockRandom(22)}` : ''));
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(room)) throw { code: 'bad_room', message: 'Room names can use letters A to Z, numbers, dashes and underscores, up to 80 characters.' };
    if (mockRooms.session && mockRooms.session.room !== room) throw { code: 'rooms_busy', message: 'You are in another room. Leave it first, then open this one.' };
    if (mockRooms.session) return mockRooms.session;
    roomsOpened.push({ ...req, room });
    const hostPassword = host && req.private !== false ? req.password || mockRandom(20) : null;
    const server = invited?.server ?? settings.boostr.server_url;
    mockRooms.session = {
      room,
      server,
      link: `${server}/join/${room}`,
      name: (req.name ?? settings.boostr.display_name).trim() || 'Guest',
      host,
      password: hostPassword,
      joined: false,
      presenter: false,
      participants: 0,
      plan: mockRoomPlan(),
      invited_by: invited ? { key: invited.host_key, name: invited.host_name } : null,
      invitations: [],
      pay: invited?.pay ?? null,
    };
    // The pretend room window joins a moment later, as its first participant.
    setTimeout(() => mockRooms.session && mockRoomEvent('joined', { joined: true, presenter: host, participants: 1 }), 30);
    return mockRooms.session;
  },
  // Same rules as the rooms_invite_* commands in src-tauri/src/commands/rooms.rs. The pretend
  // seal is base64; the real one is the wallet's private-note encryption.
  rooms_invite_create: (a): T.RoomInviteCreated => {
    const req = a.req as T.CreateRoomInviteRequest;
    const session = mockRooms.session;
    if (!session?.host) throw { code: 'rooms_not_hosting', message: 'Start a private room first. Invitations are for a room that is open in this wallet.' };
    if (!/^gbmsg1[02-9ac-hj-np-z]{50,}$/.test(req.key)) throw { code: 'recipient', message: 'Not a messaging key.' };
    if (locked) throw { code: 'rpc_-13', message: 'Your wallet is locked. Enter your wallet password to continue.' };
    if (req.key === MOCK_MESSAGING_KEY) throw { code: 'recipient', message: 'That is your own messaging key. Enter the key of the person you invite.' };
    const now = Math.floor(Date.now() / 1000);
    const hours = Math.min(req.hours ?? 24, 24 * 30);
    const id = bytesToHex(h('issued' + req.key + session.room)).slice(0, 16);
    const label = req.label?.trim() || `${req.key.slice(0, 10)}\u2026${req.key.slice(-6)}`;
    // One new address of this wallet per invitation, when a tip or a payment is wanted.
    const ask = req.ask_boosts && req.ask_boosts > 0 ? req.ask_boosts : 0;
    const pay: T.RoomPay | null = req.tip || ask ? { address: addr('bech32', 'room-invite-' + id), amount: ask } : null;
    const body = { room: session.room, server: session.server, password: session.password ?? '', host_key: MOCK_MESSAGING_KEY, host_name: session.name, note: (req.note ?? '').trim(), created: now, expires: hours ? now + hours * 3600 : 0, pay };
    mockRooms.session = { ...session, invitations: [...session.invitations, { id, label, key: req.key, pay }] };
    return { id, label, sealed_text: 'gbinvite:' + btoa(JSON.stringify({ ...body, for: req.key })), content_type: ROOM_INVITE_TYPE, body_base64: btoa(JSON.stringify(body)), recipient: req.key };
  },
  rooms_invite_open: (a): T.RoomInvite => mockOpenInvite(a.text, null),
  rooms_invite_open_note: (a): T.RoomInvite => {
    const note = mockInviteNotes.get(a.id);
    if (!note) throw { code: 'rooms_not_invite', message: 'This is not a sealed invitation.' };
    return mockOpenInvite(note, a.id);
  },
  rooms_invites_scan: (): T.RoomInvite[] => {
    if (mockInviteNotes.size === 0) return [];
    if (locked) throw { code: 'rpc_-13', message: 'Your wallet is locked. Enter your wallet password to continue.' };
    const found: T.RoomInvite[] = [];
    for (const [id, note] of mockInviteNotes) {
      try { found.push(mockOpenInvite(note, id)); } catch { /* another wallet's note, or not an invitation */ }
    }
    return found.sort((x, y) => y.created - x.created);
  },
  rooms_invite_payments: (): T.RoomInvitePayment[] =>
    (mockRooms.session?.host ? mockRooms.session.invitations : [])
      .filter((i) => i.pay)
      .map((i) => ({ id: i.id, ...(mockInviteReceived.get(i.pay!.address) ?? { received: 0, confirmed: 0 }) })),
  rooms_invite_browser: (a) => {
    const invite = mockInvites.get(a.id);
    if (!invite) throw { code: 'rooms_invite_unknown', message: 'Open the invitation again, then join.' };
    if (invite.expired) throw { code: 'rooms_invite_expired', message: 'This invitation has ended. Ask for a new one.' };
    boostrOpened.push(invite.link);
    return { url: invite.link, password: invite.password || null };
  },
  rooms_close: () => {
    if (mockRooms.session) mockRoomEvent('closed');
  },
  read_text_file: () => '',
  write_text_file: () => undefined,
};
const cancelled = new Set<string>();

export async function invoke(cmd: string, args: Record<string, unknown> = {}): Promise<unknown> {
  await wait(cmd.startsWith('ai_') ? 0 : 120);
  const fn = handlers[cmd];
  if (!fn) throw { code: 'mock', message: `Mock backend has no '${cmd}'.` };
  return fn(args);
}
