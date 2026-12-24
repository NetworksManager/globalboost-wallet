import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, on, toAppError } from './api';
import { cleanRoomName } from './boostr';
import type * as T from './types';
import type { Unit } from './format';

export type Route =
  | 'dashboard' | 'send' | 'receive' | 'coins' | 'history' | 'editor' | 'multisig' | 'wallets'
  | 'ordinals' | 'paper' | 'studio' | 'miner' | 'meet' | 'node' | 'settings' | 'help';

/** A video room waiting for the user to confirm (see modules/boostr). */
export interface MeetTarget {
  room: string;
  /** The room name is a BSTY address. */
  address: boolean;
  /** This wallet starts the room as a private room: password and lobby (inside the wallet only). */
  host: boolean;
  /** Room password from an invitation. */
  password?: string | null;
  /** Join with an invitation this wallet opened (its id): room, room server and password come from it. */
  invite?: string | null;
}

/**
 * Content another screen hands to Ordinals > Inscribe, where the user reviews, pays for and
 * signs it like any inscription. Nothing is inscribed by the screen that hands it over.
 */
export interface InscribeHandoff {
  /** Why the form is filled in, in a few words ("Room invitation for Alice"). */
  title: string;
  /** Text content, or a small file given as base64. */
  text?: string;
  file?: { name: string; contentType: string; b64: string; size: number };
  /** Seal it as a private note for these messaging keys (none: only this wallet can open it). */
  recipients: string[];
  /** Keep the inscription in this wallet instead of sending it to someone. */
  keep?: boolean;
}

/** A payment another screen hands to Send, where the user fills in the rest, reviews and signs. */
export interface SendHandoff {
  /** Why the form is filled in ("Private tip to Bruce"). */
  title: string;
  address: string;
  /** Boosts; left for the user to type when absent or 0. */
  amount?: number;
  /** Label kept in this wallet for the payment. */
  label?: string;
}

/** Opens Ordinals > List for sale or > Buy, with what is already known filled in. */
export interface MarketHandoff {
  side: 'sell' | 'buy';
  /** The inscription to sell. */
  inscriptionId?: string;
  /** The marketplace's PSBT or command, as pasted elsewhere. */
  text?: string;
}

/** Where a room opens: in the wallet's own room window, or in the system web browser. */
export type MeetWhere = 'wallet' | 'browser';

/** Whether a room can open inside the wallet right now (otherwise: the browser). */
export function canOpenInWallet(rooms: T.RoomsOverview | null): boolean {
  return !!rooms && rooms.bundled && rooms.in_app && !rooms.blocked;
}

export interface Toast {
  id: number;
  kind: 'success' | 'error' | 'info';
  message: string;
}

interface Ctx {
  info: T.AppInfo | null;
  settings: T.Settings | null;
  saveSettings: (s: T.Settings) => Promise<void>;
  setAppearance: (patch: Partial<T.Settings['appearance']>) => Promise<void>;
  node: T.NodeStatus | null;
  refreshNode: () => Promise<void>;
  /**
   * Connect to the node the settings describe (starting the built-in node if that is
   * the choice). Errors go to the caller. While the built-in node is still starting,
   * keeps checking in the background and opens the wallet once it is ready.
   */
  reconnect: () => Promise<T.NodeStatus>;
  wallet: T.WalletOverview | null;
  refreshWallet: () => Promise<void>;
  tor: T.TorStatus | null;
  setTor: (t: T.TorStatus) => void;
  route: Route;
  navigate: (r: Route, opts?: { helpTopic?: string }) => void;
  helpTopic: string | null;
  toasts: Toast[];
  toast: (kind: Toast['kind'], message: string) => void;
  dismissToast: (id: number) => void;
  unit: Unit;
  /** Ask for the wallet password when needed. Resolves true once unlocked. */
  requestUnlock: () => Promise<boolean>;
  unlockPrompt: { resolve: (ok: boolean) => void } | null;
  /** Open the transaction editor with a PSBT. */
  editorPsbt: T.PsbtView | null;
  openEditor: (v: T.PsbtView | null) => void;
  dataVersion: number;
  bumpData: () => void;
  /**
   * Open a video room for a name, an address or a link. Shows the explanation dialog
   * first unless the user turned that off. Never needs the wallet to be unlocked.
   */
  requestMeet: (input: string, opts?: { host?: boolean; password?: string | null }) => void;
  meetTarget: MeetTarget | null;
  closeMeet: () => void;
  /** Open the (clean) room now, without asking: in the wallet's room window or in the browser. */
  launchMeet: (target: MeetTarget, where: MeetWhere) => Promise<void>;
  /** What is possible for rooms inside the wallet right now, and which room is open. */
  rooms: T.RoomsOverview | null;
  refreshRooms: () => Promise<void>;
  /** Leave the room that is open in the wallet (closes the room window). */
  closeRoom: () => Promise<void>;
  /** Room invitations this wallet opened since it started (memory only). */
  roomInvites: T.RoomInvite[];
  /** Add opened invitations (newest first, one entry per invitation). */
  addRoomInvites: (found: T.RoomInvite[]) => void;
  removeRoomInvite: (id: string) => void;
  /** Go to Ordinals > Inscribe with the form filled in; the user takes it from there. */
  handToInscribe: (handoff: InscribeHandoff) => void;
  /** The pending handoff, handed out once. */
  takeInscribeHandoff: () => InscribeHandoff | null;
  inscribeHandoffPending: boolean;
  /** Go to Send with the recipient filled in; nothing is sent until the user reviews and confirms there. */
  handToSend: (handoff: SendHandoff) => void;
  takeSendHandoff: () => SendHandoff | null;
  sendHandoffPending: boolean;
  /** Go to the marketplace flow of Ordinals; the user reviews and signs there. */
  openMarket: (handoff: MarketHandoff) => void;
  takeMarketHandoff: () => MarketHandoff | null;
  marketHandoffPending: boolean;
  /** What the room window asked the wallet to show (a tip, a chat message to keep), until the user answers. */
  roomRequest: T.RoomRequest | null;
  dismissRoomRequest: () => void;
}

const AppContext = createContext<Ctx | null>(null);

export function useApp(): Ctx {
  const c = useContext(AppContext);
  if (!c) throw new Error('useApp outside provider');
  return c;
}

/** Apply appearance settings to <html>: theme, contrast, motion, font size and zoom. */
export function applyAppearance(a: T.Settings['appearance']) {
  const root = document.documentElement;
  root.dataset.theme = a.theme;
  root.dataset.contrast = a.high_contrast ? 'high' : 'normal';
  root.dataset.motion = a.reduce_motion ? 'reduce' : 'full';
  root.style.setProperty('--font-scale', String(a.font_scale));
  (root.style as CSSStyleDeclaration & { zoom?: string }).zoom = a.ui_scale === 1 ? '' : String(a.ui_scale);
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [info, setInfo] = useState<T.AppInfo | null>(null);
  const [settings, setSettingsState] = useState<T.Settings | null>(null);
  // Latest settings, readable synchronously (avoids stale closures on quick repeated clicks).
  const settingsRef = useRef<T.Settings | null>(null);
  const setSettings = useCallback((s: T.Settings) => {
    settingsRef.current = s;
    setSettingsState(s);
  }, []);
  const [node, setNode] = useState<T.NodeStatus | null>(null);
  const [wallet, setWallet] = useState<T.WalletOverview | null>(null);
  const [tor, setTor] = useState<T.TorStatus | null>(null);
  const [route, setRoute] = useState<Route>('dashboard');
  const [helpTopic, setHelpTopic] = useState<string | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [unlockPrompt, setUnlockPrompt] = useState<Ctx['unlockPrompt']>(null);
  const [editorPsbt, setEditorPsbt] = useState<T.PsbtView | null>(null);
  const [dataVersion, setDataVersion] = useState(0);
  const [meetTarget, setMeetTarget] = useState<MeetTarget | null>(null);
  const [roomInvites, setRoomInvites] = useState<T.RoomInvite[]>([]);
  const inscribeHandoff = useRef<InscribeHandoff | null>(null);
  const [inscribeHandoffPending, setInscribeHandoffPending] = useState(false);
  const sendHandoff = useRef<SendHandoff | null>(null);
  const [sendHandoffPending, setSendHandoffPending] = useState(false);
  const marketHandoff = useRef<MarketHandoff | null>(null);
  const [marketHandoffPending, setMarketHandoffPending] = useState(false);
  const [roomRequest, setRoomRequest] = useState<T.RoomRequest | null>(null);
  const [rooms, setRoomsState] = useState<T.RoomsOverview | null>(null);
  const roomsRef = useRef<T.RoomsOverview | null>(null);
  // Answers about rooms, and the timers that take toasts away, can come due after the app
  // is gone (closing the window while one is on its way): they are dropped then.
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  const setRooms = useCallback((next: T.RoomsOverview | null | ((r: T.RoomsOverview | null) => T.RoomsOverview | null)) => {
    if (!alive.current) return;
    roomsRef.current = typeof next === 'function' ? next(roomsRef.current) : next;
    setRoomsState(roomsRef.current);
  }, []);
  const toastId = useRef(1);
  const connectGen = useRef(0);

  const toast = useCallback((kind: Toast['kind'], message: string) => {
    if (!alive.current) return;
    const id = toastId.current++;
    setToasts((t) => [...t.slice(-3), { id, kind, message }]);
    // Errors stay until dismissed; others go away after a while (long enough to read).
    if (kind !== 'error') setTimeout(() => alive.current && setToasts((t) => t.filter((x) => x.id !== id)), 9000);
  }, []);
  const dismissToast = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);

  const refreshNode = useCallback(async () => {
    try {
      setNode(await api.nodeStatus());
    } catch (e) {
      setNode(null);
      void e;
    }
  }, []);

  const refreshWallet = useCallback(async () => {
    try {
      setWallet(await api.walletOverview());
    } catch {
      setWallet(null);
    }
  }, []);

  const keepConnecting = useCallback(async (gen: number) => {
    while (gen === connectGen.current) {
      await new Promise((r) => setTimeout(r, 2000));
      if (gen !== connectGen.current) return;
      try {
        const st = await api.connectNode();
        if (gen !== connectGen.current) return;
        setNode(st);
        if (!st.starting) {
          refreshWallet();
          setDataVersion((v) => v + 1);
          return;
        }
      } catch {
        if (gen === connectGen.current) setNode(await api.nodeStatus().catch(() => null));
        return;
      }
    }
  }, [refreshWallet]);

  const reconnect = useCallback(async () => {
    const gen = ++connectGen.current;
    const st = await api.connectNode();
    setNode(st);
    if (st.starting) void keepConnecting(gen);
    else refreshWallet();
    return st;
  }, [keepConnecting, refreshWallet]);

  const refreshRooms = useCallback(async () => {
    setRooms(await api.roomsOverview().catch(() => null));
  }, [setRooms]);

  const saveSettings = useCallback(async (s: T.Settings) => {
    const saved = await api.saveSettings(s);
    setSettings(saved);
    applyAppearance(saved.appearance);
    // The room server, Tor and "inside the wallet" are settings: what is possible may have changed.
    void refreshRooms();
  }, [setSettings, refreshRooms]);

  const setAppearance = useCallback(
    async (patch: Partial<T.Settings['appearance']>) => {
      const cur = settingsRef.current;
      if (!cur) return;
      const next = { ...cur, appearance: { ...cur.appearance, ...patch } };
      applyAppearance(next.appearance);
      setSettings(next);
      await api.saveSettings(next).catch(() => undefined);
    },
    [setSettings],
  );

  const navigate = useCallback((r: Route, opts?: { helpTopic?: string }) => {
    setRoute(r);
    setHelpTopic(opts?.helpTopic ?? null);
    // Move focus to the page heading so screen readers announce the new page.
    requestAnimationFrame(() => document.getElementById('page-title')?.focus());
  }, []);

  const requestUnlock = useCallback(() => new Promise<boolean>((resolve) => setUnlockPrompt({ resolve: (ok) => { setUnlockPrompt(null); resolve(ok); } })), []);

  const launchMeet = useCallback(async (target: MeetTarget, where: MeetWhere) => {
    if (where === 'wallet') {
      const s = settingsRef.current?.boostr;
      try {
        const session = await api.roomsOpen({
          room: target.room,
          host: target.host,
          // A room named after an address is a public meeting place: no password.
          private: target.host && !target.address,
          password: target.password ?? null,
          invite: target.invite ?? null,
          name: s?.display_name || null,
          audio: s?.microphone_on ?? true,
          video: s?.camera_on ?? true,
        });
        setRooms((r) => (r ? { ...r, session } : r));
        toast('success', 'The room is open in its own wallet window.');
      } catch (e) {
        // Never fall back to the browser by itself: the browser does not use the wallet's
        // Tor. Say why, and let the user choose the browser knowingly.
        const err = toAppError(e);
        toast('error', err.code.startsWith('rooms_') || err.code === 'tor_not_ready'
          ? `${err.message} Nothing was opened. You can open the room in your web browser instead.`
          : err.message);
        void refreshRooms();
      }
      return;
    }
    try {
      const url = await api.openBoostrRoom(target.room);
      toast('success', `Boostr room opened in your browser: ${url.replace(/^https?:\/\//, '')}`);
    } catch (e) {
      toast('error', toAppError(e).message);
    }
  }, [toast, setRooms, refreshRooms]);

  const requestMeet = useCallback((input: string, opts?: { host?: boolean; password?: string | null }) => {
    const r = cleanRoomName(input, settingsRef.current?.boostr.server_url);
    if (!r.ok) {
      toast('error', r.error);
      return;
    }
    const target: MeetTarget = { room: r.room, address: r.address, host: !!opts?.host, password: opts?.password ?? null };
    if (settingsRef.current?.boostr.confirm_before_open === false) void launchMeet(target, canOpenInWallet(roomsRef.current) ? 'wallet' : 'browser');
    else setMeetTarget(target);
  }, [toast, launchMeet]);

  const closeMeet = useCallback(() => setMeetTarget(null), []);

  const addRoomInvites = useCallback((found: T.RoomInvite[]) => {
    if (!found.length) return;
    setRoomInvites((known) => {
      const ids = new Set(found.map((i) => i.id));
      return [...found, ...known.filter((i) => !ids.has(i.id))].sort((a, b) => b.created - a.created).slice(0, 64);
    });
  }, []);
  const removeRoomInvite = useCallback((id: string) => setRoomInvites((known) => known.filter((i) => i.id !== id)), []);

  const handToInscribe = useCallback((handoff: InscribeHandoff) => {
    inscribeHandoff.current = handoff;
    setInscribeHandoffPending(true);
    navigate('ordinals');
  }, [navigate]);
  const takeInscribeHandoff = useCallback(() => {
    const handoff = inscribeHandoff.current;
    inscribeHandoff.current = null;
    if (handoff) setInscribeHandoffPending(false);
    return handoff;
  }, []);

  const openMarket = useCallback((handoff: MarketHandoff) => {
    marketHandoff.current = handoff;
    setMarketHandoffPending(true);
    navigate('ordinals');
  }, [navigate]);
  const takeMarketHandoff = useCallback(() => {
    const h = marketHandoff.current;
    marketHandoff.current = null;
    setMarketHandoffPending(false);
    return h;
  }, []);
  const handToSend = useCallback((handoff: SendHandoff) => {
    sendHandoff.current = handoff;
    setSendHandoffPending(true);
    navigate('send');
  }, [navigate]);
  const takeSendHandoff = useCallback(() => {
    const handoff = sendHandoff.current;
    sendHandoff.current = null;
    if (handoff) setSendHandoffPending(false);
    return handoff;
  }, []);
  const dismissRoomRequest = useCallback(() => setRoomRequest(null), []);

  const closeRoom = useCallback(async () => {
    try {
      await api.roomsClose();
    } catch (e) {
      toast('error', toAppError(e).message);
    }
    void refreshRooms();
  }, [toast, refreshRooms]);

  const openEditor = useCallback((v: T.PsbtView | null) => {
    setEditorPsbt(v);
    navigate('editor');
  }, [navigate]);

  // Start-up: settings, appearance, node connection, Tor.
  useEffect(() => {
    let stop = false;
    (async () => {
      try {
        const [i, s] = await Promise.all([api.appInfo(), api.getSettings()]);
        if (stop) return;
        setInfo(i);
        setSettings(s);
        applyAppearance(s.appearance);
        setTor(await api.torStatus());
        void refreshRooms();
        if (s.tor.mode !== 'off') {
          api.torApply().then(setTor).catch((e) => toast('error', e.message));
        }
        await reconnect().catch(async () => setNode(await api.nodeStatus().catch(() => null)));
      } catch (e) {
        toast('error', (e as T.AppError).message ?? String(e));
      }
    })();
    const unsub = on<T.TorStatus>('tor-status', (t) => setTor(t));
    // What the room window reports (through the backend, which accepts only a few plain facts).
    const unsubRoom = on<T.RoomEvent>('room-event', (e) => {
      if (e.kind === 'closed') {
        setRooms((r) => (r ? { ...r, session: null } : r));
      } else if (e.kind === 'unsupported') {
        toast('error', `${e.message ?? 'This system cannot run calls inside the wallet.'} Open the room in your web browser instead.`);
        void refreshRooms();
      } else {
        if (e.kind === 'no_relay') {
          toast('error', 'Tor is on, so this room uses relays only, and the room server offers no relay over TCP. Nobody can be connected. Ask whoever runs the room server for a TURN relay over TCP, or choose direct calls in Settings > Video rooms.');
        }
        if (e.session) setRooms((r) => (r ? { ...r, session: e.session ?? null } : r));
      }
    });
    // What the room window asks the wallet to show. It is shown as a question; nothing happens by itself.
    const unsubRequest = on<T.RoomRequest>('room-request', (request) => setRoomRequest(request));
    return () => {
      stop = true;
      unsub.then((u) => u());
      unsubRoom.then((u) => u());
      unsubRequest.then((u) => u());
    };
  }, [refreshWallet, reconnect, toast, setSettings, setRooms, refreshRooms]);

  // Keep node and wallet status fresh without blocking the UI.
  useEffect(() => {
    const t = setInterval(() => {
      refreshNode();
      refreshWallet();
    }, 15_000);
    return () => clearInterval(t);
  }, [refreshNode, refreshWallet]);

  const value = useMemo<Ctx>(
    () => ({
      info, settings, saveSettings, setAppearance, node, refreshNode, reconnect, wallet, refreshWallet, tor, setTor,
      route, navigate, helpTopic, toasts, toast, dismissToast, unit: settings?.appearance.unit ?? 'BSTY',
      requestUnlock, unlockPrompt, editorPsbt, openEditor, dataVersion, bumpData: () => setDataVersion((v) => v + 1),
      requestMeet, meetTarget, closeMeet, launchMeet, rooms, refreshRooms, closeRoom,
      roomInvites, addRoomInvites, removeRoomInvite, handToInscribe, takeInscribeHandoff, inscribeHandoffPending,
      handToSend, takeSendHandoff, sendHandoffPending, openMarket, takeMarketHandoff, marketHandoffPending, roomRequest, dismissRoomRequest,
    }),
    [info, settings, saveSettings, setAppearance, node, refreshNode, reconnect, wallet, refreshWallet, tor, route, navigate, helpTopic, toasts, toast, dismissToast, requestUnlock, unlockPrompt, editorPsbt, openEditor, dataVersion, requestMeet, meetTarget, closeMeet, launchMeet, rooms, refreshRooms, closeRoom, roomInvites, addRoomInvites, removeRoomInvite, handToInscribe, takeInscribeHandoff, inscribeHandoffPending, handToSend, takeSendHandoff, sendHandoffPending, openMarket, takeMarketHandoff, marketHandoffPending, roomRequest, dismissRoomRequest],
  );
  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

/** Run a backend call that may need the wallet unlocked; asks for the password and retries once. */
export async function withUnlock<R>(ctx: Pick<Ctx, 'requestUnlock'>, fn: () => Promise<R>): Promise<R> {
  try {
    return await fn();
  } catch (e) {
    const err = e as T.AppError;
    if (err.code === 'rpc_-13') {
      const ok = await ctx.requestUnlock();
      if (ok) return fn();
    }
    throw e;
  }
}
