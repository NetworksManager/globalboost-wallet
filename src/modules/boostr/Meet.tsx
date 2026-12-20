import { useEffect, useRef, useState } from 'react';
import { Coins, DoorOpen, ExternalLink, KeyRound, LogIn, LogOut, MailPlus, MonitorPlay, RefreshCw, Search, Send, ShieldCheck, Trash2, UserCheck, Video } from 'lucide-react';
import { api, toAppError } from '../../lib/api';
import { canOpenInWallet, useApp, withUnlock } from '../../lib/appstate';
import { cleanRoomName, randomRoomName, roomUrl } from '../../lib/boostr';
import { dateTime, formatAmount, parseAmount, shortId } from '../../lib/format';
import type { RoomInvite, RoomInviteCreated, RoomInvitePayment, RoomSession } from '../../lib/types';
import { Button, Callout, CopyButton, Field, PageHead, Pill } from '../../ui';
import { MeetPoints, WalletRoomPoints, payHandoff, serverName } from './MeetParts';

const MESSAGING_KEY = /^gbmsg1[02-9ac-hj-np-z]{50,}$/;

/**
 * Host: invite one person to the open room with a private note. The invitation is sealed
 * for their messaging key by the wallet; this screen only gets the sealed text and, for
 * sending it on the chain, the content that Ordinals > Inscribe seals itself.
 */
function InvitePanel({ session }: { session: RoomSession }) {
  const { requestUnlock, refreshRooms, handToInscribe, unit } = useApp();
  const [key, setKey] = useState('');
  const [label, setLabel] = useState('');
  const [note, setNote] = useState('');
  const [tip, setTip] = useState(false);
  const [ask, setAsk] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [made, setMade] = useState<RoomInviteCreated | null>(null);
  const [paid, setPaid] = useState<Record<string, RoomInvitePayment>>({});
  const [checking, setChecking] = useState(false);
  const cleanKey = key.trim();
  const keyError = cleanKey && !MESSAGING_KEY.test(cleanKey) ? 'A messaging key starts with gbmsg1. Ask them for theirs: Ordinals > Created by me > My messaging key.' : null;
  const asked = ask.trim() ? parseAmount(ask, unit) : null;
  const askError = asked && 'error' in asked ? asked.error : asked && asked.boosts <= 0 ? 'Enter an amount above zero, or leave this empty.' : null;
  const askBoosts = asked && 'boosts' in asked ? asked.boosts : 0;
  const anyPay = session.invitations.some((i) => i.pay);
  const checkPayments = async () => {
    setChecking(true);
    try {
      const found = await api.roomsInvitePayments();
      setPaid(Object.fromEntries(found.map((f) => [f.id, f])));
    } catch (e) {
      setErr(toAppError(e).message);
    } finally {
      setChecking(false);
    }
  };
  const create = async () => {
    setBusy(true);
    setErr(null);
    try {
      const created = await withUnlock({ requestUnlock }, () => api.roomsInviteCreate({ key: cleanKey, label: label.trim(), note: note.trim(), tip: tip || askBoosts > 0, ask_boosts: askBoosts || null }));
      setMade(created);
      setKey('');
      setLabel('');
      setNote('');
      setAsk('');
      void refreshRooms();
    } catch (e) {
      setErr(toAppError(e).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="stack meet-invite" aria-labelledby="meet-invite-h">
      <h3 id="meet-invite-h" style={{ margin: 0 }}>Invite someone with a private note</h3>
      <p className="small muted" style={{ margin: 0 }}>
        The invitation is sealed for their wallet's messaging key, so only that wallet can open it. It carries the room, its password and a secret that lets your two wallets recognise each other in the room. No server reads it.
      </p>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); if (cleanKey && !keyError) void create(); }}>
        <Field label="Their messaging key" htmlFor="invite-key" error={keyError} hint="It starts with gbmsg1.">
          <input id="invite-key" className="input mono" value={key} autoComplete="off" spellCheck={false} onChange={(e) => setKey(e.target.value)} />
        </Field>
        <div className="grid grid-2">
          <Field label="What you call them" htmlFor="invite-label" hint="Shown to you in the lobby and on their picture. It stays in this wallet.">
            <input id="invite-label" className="input" value={label} maxLength={40} autoComplete="off" onChange={(e) => setLabel(e.target.value)} />
          </Field>
          <Field label="A line for them (optional)" htmlFor="invite-note" hint="Sealed inside the invitation.">
            <input id="invite-note" className="input" value={note} maxLength={200} autoComplete="off" onChange={(e) => setNote(e.target.value)} />
          </Field>
        </div>
        <fieldset className="stack meet-pay">
          <legend>Payments (optional)</legend>
          <label className="check">
            <input type="checkbox" checked={tip || askBoosts > 0} disabled={askBoosts > 0} onChange={(e) => setTip(e.target.checked)} />
            <span>Let them send me a private tip<br /><span className="muted small">Adds a new receive address of this wallet to the invitation. It is made for this one invitation and is only ever written inside it.</span></span>
          </label>
          <Field label={`Ask for a payment to join (${unit})`} htmlFor="invite-ask" error={askError} hint="Leave empty to ask for nothing. You see here what arrived, and you decide whom to admit: no server enforces it.">
            <input id="invite-ask" className="input" inputMode="decimal" value={ask} autoComplete="off" onChange={(e) => setAsk(e.target.value)} />
          </Field>
        </fieldset>
        <div>
          <Button type="submit" icon={<MailPlus aria-hidden="true" />} busy={busy} disabled={!cleanKey || !!keyError || !!askError}>Make invitation</Button>
        </div>
      </form>
      {err && <Callout kind="danger" role="alert"><p>{err}</p></Callout>}
      {made && (
        <Callout kind="success" title={`The invitation for ${made.label} is ready`} role="status">
          <p>Send it one of two ways. Either way, only their wallet can open it. It is valid for one day.</p>
          <div className="btn-row">
            <CopyButton text={made.sealed_text} label="Copy sealed invitation" />
            <Button
              icon={<Send aria-hidden="true" />}
              tip="Fills in Ordinals > Inscribe. You add their address, review the fee and sign there."
              onClick={() => handToInscribe({
                title: `Room invitation for ${made.label}`,
                file: { name: 'room-invitation.json', contentType: made.content_type, b64: made.body_base64, size: atob(made.body_base64).length },
                recipients: [made.recipient],
              })}
            >
              Send as a private note on the chain
            </Button>
          </div>
          <p className="small" style={{ marginBottom: 0 }}>
            <strong>Copied text</strong> can travel over any channel: they paste it under Meet on Boostr &gt; Invitations. <strong>A private note on the chain</strong> needs their Ordinals address and a network fee, and reaches them with no messenger in between: their wallet finds it with <em>Look in my private notes</em>. The chain then shows that a sealed note went to their address, not what it says.
          </p>
        </Callout>
      )}
      {session.invitations.length > 0 && (
        <div>
          <span className="small muted">Invited to this room</span>
          <ul className="meet-invited">
            {session.invitations.map((i) => {
              const got = paid[i.id];
              return (
                <li key={i.id}>
                  <UserCheck size={16} aria-hidden="true" /> <span>{i.label}</span> <span className="mono small muted">{shortId(i.key, 10)}</span>
                  {i.pay && (
                    <span className="small">
                      {i.pay.amount > 0 ? `Asked ${formatAmount(i.pay.amount, unit)}.` : 'Can tip.'}{' '}
                      {got
                        ? got.received > 0
                          ? `Received ${formatAmount(got.received, unit)}${got.confirmed >= got.received ? ', confirmed' : got.confirmed > 0 ? ` (${formatAmount(got.confirmed, unit)} confirmed)` : ', not confirmed yet'}.`
                          : 'Nothing received yet.'
                        : ''}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
          {anyPay && (
            <div className="btn-row" style={{ marginTop: '0.5rem' }}>
              <Button size="sm" icon={<Coins aria-hidden="true" />} busy={checking} tip="Looks at this wallet's coins for payments to the addresses of these invitations." onClick={checkPayments}>Check payments</Button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

/** One opened invitation: who it says it is from, where it leads, and the ways to join. */
function InviteCard({ invite }: { invite: RoomInvite }) {
  const { rooms, settings, launchMeet, removeRoomInvite, toast, handToSend, unit } = useApp();
  const [browser, setBrowser] = useState<{ url: string; password: string | null } | null>(null);
  const [busy, setBusy] = useState<'wallet' | 'browser' | null>(null);
  const inWallet = canOpenInWallet(rooms);
  const session = rooms?.session ?? null;
  const here = session?.room === invite.room && session.server === invite.server;
  const torOn = settings?.tor.mode !== 'off';
  const join = async () => {
    setBusy('wallet');
    try {
      await launchMeet({ room: invite.room, address: false, host: false, invite: invite.id }, 'wallet');
    } finally {
      setBusy(null);
    }
  };
  const openBrowser = async () => {
    setBusy('browser');
    try {
      setBrowser(await api.roomsInviteBrowser(invite.id));
    } catch (e) {
      toast('error', toAppError(e).message);
    } finally {
      setBusy(null);
    }
  };
  const title = invite.host_name ? `Invitation from ${invite.host_name}` : 'Room invitation';
  return (
    <article className="card stack meet-invitation" aria-label={title}>
      <h3 style={{ margin: 0 }}>{title}</h3>
      <dl className="kv">
        <dt>Says it is from</dt>
        <dd>{invite.host_name || 'No name given'} <span className="mono small meet-link">{invite.host_key}</span></dd>
        <dt>Room</dt>
        <dd className="mono meet-link">{invite.room}</dd>
        <dt>Room server</dt>
        <dd className="mono">{serverName(invite.server)}</dd>
        {invite.note && <><dt>Their note</dt><dd>{invite.note}</dd></>}
        <dt>Valid until</dt>
        <dd>{invite.expires ? dateTime(invite.expires) : 'No end'}</dd>
      </dl>
      <p className="small muted" style={{ margin: 0 }}>
        A private note does not prove who sealed it. Check that the key above is the one you know for this person, or that the invitation reached you the way you agreed. In the room, the wallet tells you when the person who sent this invitation is connected to you.
      </p>
      {!invite.server_is_yours && (
        <Callout kind="caution" title="This room is on a different room server">
          <p><span className="mono">{serverName(invite.server)}</span> is not the room server in your Settings. It will see the room name, the name you show and {torOn ? 'a Tor address, not yours' : 'your IP address'}. The wallet opens the room only if that server is a no-recording GlobalBoost room server.</p>
        </Callout>
      )}
      {invite.pay && invite.pay.amount > 0 && (
        <Callout kind="info" title={`Asks ${formatAmount(invite.pay.amount, unit)} to join`}>
          <p>The host asks for this payment and lets you in after seeing it arrive. The address came inside this invitation. Paying opens the Send screen with it filled in; you review and confirm there.</p>
          <Button icon={<Coins aria-hidden="true" />} onClick={() => handToSend(payHandoff(invite.pay!, invite.host_name))}>Pay in Send</Button>
        </Callout>
      )}
      {invite.expired && <Callout kind="danger" role="alert"><p>This invitation has ended. Ask for a new one.</p></Callout>}
      <div className="btn-row">
        {inWallet && (
          <Button variant="primary" icon={<Video aria-hidden="true" />} busy={busy === 'wallet'} disabled={invite.expired || (!!session && !here)} onClick={join}>
            {here ? 'Show the room window' : 'Join in the wallet'}
          </Button>
        )}
        <Button variant={inWallet ? 'secondary' : 'primary'} icon={<ExternalLink aria-hidden="true" />} busy={busy === 'browser'} disabled={invite.expired} onClick={openBrowser}>Join in my web browser</Button>
        {invite.pay && invite.pay.amount === 0 && <Button icon={<Coins aria-hidden="true" />} tip="Opens Send with the address from this invitation filled in. You choose the amount and confirm there." onClick={() => handToSend(payHandoff(invite.pay!, invite.host_name))}>Send a private tip</Button>}
        <Button variant="ghost" icon={<Trash2 aria-hidden="true" />} onClick={() => removeRoomInvite(invite.id)}>Remove</Button>
      </div>
      {!!session && !here && <p className="small muted" style={{ margin: 0 }}>Leave the room that is open before you join this one.</p>}
      {browser && (
        <Callout kind="info" title="The room is opening in your web browser" role="status">
          {browser.password
            ? <p>Type this room password there: <span className="mono">{browser.password}</span> <CopyButton text={browser.password} label="Copy password" size="sm" /></p>
            : <p>This room has no password.</p>}
          <p className="small" style={{ marginBottom: 0 }}>In the browser, the wallet cannot check who is who, and your browser does not use the wallet's Tor.</p>
        </Callout>
      )}
    </article>
  );
}

/** Guest: open invitations that arrived as sealed text or as private notes on the chain. */
function Invitations() {
  const { roomInvites, addRoomInvites, requestUnlock, toast } = useApp();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState<'open' | 'scan' | 'key' | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [myKey, setMyKey] = useState<string | null>(null);
  const run = async (what: 'open' | 'scan' | 'key', fn: () => Promise<void>) => {
    setBusy(what);
    setErr(null);
    try {
      await fn();
    } catch (e) {
      setErr(toAppError(e).message);
    } finally {
      setBusy(null);
    }
  };
  const open = () => run('open', async () => {
    addRoomInvites([await withUnlock({ requestUnlock }, () => api.roomsInviteOpen(text))]);
    setText('');
  });
  const scan = () => run('scan', async () => {
    const found = await withUnlock({ requestUnlock }, () => api.roomsInvitesScan());
    addRoomInvites(found);
    toast(found.length ? 'success' : 'info', found.length ? `Found ${found.length} invitation${found.length === 1 ? '' : 's'} in your private notes.` : 'No invitations among the private notes in this wallet.');
  });
  const showKey = () => run('key', async () => setMyKey((await withUnlock({ requestUnlock }, () => api.ordMessagingKey())).key));
  return (
    <section className="card stack" style={{ marginTop: '1.5rem' }} aria-labelledby="meet-inv-h">
      <h2 id="meet-inv-h">Invitations</h2>
      <p className="muted">
        Someone with the wallet can invite you with a private note sealed for your messaging key. The invitation brings the room and its password with it, and lets your wallet and theirs recognise each other in the room.
      </p>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); if (text.trim()) void open(); }}>
        <Field label="Paste a sealed invitation" htmlFor="invite-text" hint="It starts with gbinvite: and can only be opened by the wallet it was sealed for. Opening asks for your wallet password if the wallet is locked.">
          <textarea id="invite-text" className="textarea mono" rows={3} value={text} spellCheck={false} onChange={(e) => setText(e.target.value)} />
        </Field>
        <div className="btn-row">
          <Button type="submit" variant="primary" icon={<KeyRound aria-hidden="true" />} busy={busy === 'open'} disabled={!text.trim()}>Open invitation</Button>
          <Button icon={<Search aria-hidden="true" />} busy={busy === 'scan'} tip="Looks at the private notes on this wallet's coins and opens the ones that are room invitations." onClick={scan}>Look in my private notes</Button>
          {myKey
            ? <CopyButton text={myKey} label="Copy my messaging key" />
            : <Button variant="ghost" busy={busy === 'key'} tip="The key people need to invite you. Safe to share." onClick={showKey}>Show my messaging key</Button>}
        </div>
      </form>
      {myKey && <p className="mono small meet-link" style={{ margin: 0 }}>{myKey}</p>}
      {err && <Callout kind="danger" role="alert"><p>{err}</p></Callout>}
      {roomInvites.map((invite) => <InviteCard key={invite.id} invite={invite} />)}
    </section>
  );
}

/** Text to send to someone who joins from a web browser: the link and, for a private room, its password. */
export function inviteText(session: Pick<RoomSession, 'link' | 'password'>): string {
  return session.password
    ? `Join my private video room:\n${session.link}\nRoom password: ${session.password}\nI will let you in from the lobby.`
    : `Join my video room:\n${session.link}`;
}

/** The room that is open in the wallet's room window. */
function OpenRoom({ session }: { session: RoomSession }) {
  const { launchMeet, closeRoom, settings, handToSend } = useApp();
  const others = Math.max(0, session.participants - 1);
  const status = !session.joined
    ? 'Opening. Allow the camera and microphone if your system asks.'
    : others === 0
      ? session.host ? 'You are in the room. Nobody else has joined yet.' : 'You are in the room.'
      : `You are in the room with ${others} other ${others === 1 ? 'person' : 'people'}.`;
  return (
    <section className="card stack meet-open" aria-labelledby="meet-open-h">
      <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.75rem' }}>
        <h2 id="meet-open-h" style={{ margin: 0 }}>Your room is open</h2>
        <div className="row" style={{ gap: '0.5rem', flexWrap: 'wrap' }}>
          {session.host && <Pill kind="ok" icon={<DoorOpen aria-hidden="true" />} tip="You started this room. Newcomers wait in the lobby until you admit them, in the room window.">You are the host</Pill>}
          {session.password && <Pill kind="ok" icon={<ShieldCheck aria-hidden="true" />} tip="The room is locked with a password. It travels with your invitations; nobody has to type it inside the wallet.">Password and lobby</Pill>}
          {session.plan.ice_policy === 'relay' && <Pill kind="info" tip="Tor is on: the call goes through relays only, so the other people never see your IP address.">Relays only</Pill>}
        </div>
      </div>
      <p aria-live="polite" style={{ margin: 0 }}>{status}</p>
      <dl className="kv">
        <dt>Room</dt>
        <dd className="mono meet-link">{session.room}</dd>
        <dt>Room server</dt>
        <dd className="mono">{serverName(session.server)}</dd>
      </dl>
      <div className="btn-row">
        <Button variant="primary" icon={<MonitorPlay aria-hidden="true" />} onClick={() => launchMeet({ room: session.room, address: false, host: session.host, password: session.password }, 'wallet')}>Show the room window</Button>
        <CopyButton text={inviteText(session)} label={session.password ? 'Copy invitation (link and password)' : 'Copy invitation'} />
        {session.pay && (
          <Button icon={<Coins aria-hidden="true" />} tip="Opens Send with the address from your invitation filled in. Nothing is sent until you confirm there." onClick={() => handToSend(payHandoff(session.pay!, session.invited_by?.name ?? ''))}>
            {session.pay.amount > 0 ? 'Pay what was asked' : 'Send a private tip'}
          </Button>
        )}
        <Button icon={<LogOut aria-hidden="true" />} onClick={closeRoom}>Leave the room</Button>
      </div>
      {session.invited_by && (
        <p className="small muted" style={{ margin: 0 }}>
          You joined with an invitation that says it is from {session.invited_by.name || 'someone who gave no name'} (<span className="mono">{shortId(session.invited_by.key, 10)}</span>). When that person is connected to you, their picture in the room gets a green mark: <em>Sent your invitation</em>.
        </p>
      )}
      {session.host && (
        <p className="small muted" style={{ margin: 0 }}>
          The copied invitation is plain text for people without the wallet: they open the link in a web browser on <span className="mono">{serverName(settings?.boostr.server_url)}</span> and type the password there. Anyone who has that text can ask to join, so send it over a channel you trust. Everyone waits in the lobby until you admit them.
        </p>
      )}
      {session.host && <InvitePanel session={session} />}
    </section>
  );
}

/** Meet on Boostr: start a private room, join any room by name, or meet at an address. */
export function Meet() {
  const { settings, saveSettings, requestMeet, navigate, toast, rooms } = useApp();
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [addr, setAddr] = useState('');
  const [privateRoom, setPrivateRoom] = useState<string | null>(null);
  // When the room in the wallet closes, a private room that was started here is over: its
  // password went with it. Offer a fresh one instead of the old name.
  const hadSession = useRef(false);
  const open = !!rooms?.session;
  useEffect(() => {
    if (hadSession.current && !open) setPrivateRoom(null);
    hadSession.current = open;
  }, [open]);
  if (!settings) return null;
  const inWallet = canOpenInWallet(rooms);
  const server = settings.boostr.server_url;

  const head = (
    <PageHead
      title="Meet on Boostr"
      intro={inWallet
        ? 'Video call other GlobalBoost users. Private rooms open in their own wallet window, with no recording, and your wallet does not need to be unlocked.'
        : 'Video call other GlobalBoost users in a Boostr room. Rooms open in your web browser, and your wallet does not need to be unlocked.'}
      helpTopic="boostr"
      onHelp={(t) => navigate('help', { helpTopic: t })}
    />
  );

  if (!settings.boostr.enabled) {
    return (
      <>
        {head}
        <Callout kind="info" title="Boostr video rooms are turned off">
          <p>Turn them on to see this screen and the Meet buttons next to addresses.</p>
          <Button
            variant="primary"
            icon={<Video aria-hidden="true" />}
            onClick={async () => {
              await saveSettings({ ...settings, boostr: { ...settings.boostr, enabled: true } });
              toast('success', 'Boostr video rooms turned on.');
            }}
          >
            Turn on Boostr rooms
          </Button>
        </Callout>
      </>
    );
  }

  const room = name.trim() ? cleanRoomName(name, server) : null;
  const address = addr.trim() ? cleanRoomName(addr, server) : null;
  const addressError = !address ? null : !address.ok ? address.error : !address.address ? 'This is not a BSTY address. To use any other name, use Join a room.' : null;
  const addressOk = !!address && address.ok && address.address;
  const session = rooms?.session ?? null;

  const startPrivate = () => {
    const r = randomRoomName();
    setPrivateRoom(r);
    requestMeet(r, { host: true });
  };

  return (
    <>
      {head}
      {session && <OpenRoom session={session} />}
      {rooms && rooms.in_app && rooms.blocked && (
        <Callout kind="info" title="Rooms open in your web browser on this computer">
          <p>{rooms.blocked.message}</p>
        </Callout>
      )}
      <div className="grid grid-2" style={session ? { marginTop: '1.5rem' } : undefined}>
        <section className="card stack" aria-labelledby="meet-start-h">
          <h2 id="meet-start-h">Start a private room</h2>
          <p className="muted">
            {inWallet
              ? 'Makes a new room with a name that is hard to guess, a password and a lobby. You admit each person yourself.'
              : 'Makes a new room with a name that is hard to guess. Send the link to the people you want to meet.'}
          </p>
          {privateRoom && !session && (
            <div className="stack" style={{ gap: '0.5rem' }} aria-live="polite">
              <span className="small muted">Your room</span>
              <div className="addr-box mono">{privateRoom}</div>
              <div className="mono small meet-link">{roomUrl(privateRoom, server)}</div>
            </div>
          )}
          <div className="btn-row">
            {privateRoom && !session ? (
              <>
                <Button variant="primary" size="lg" icon={<Video aria-hidden="true" />} onClick={() => requestMeet(privateRoom, { host: true })}>Open my room</Button>
                <CopyButton text={roomUrl(privateRoom, server)} label="Copy room link" />
                <Button icon={<RefreshCw aria-hidden="true" />} tip="Make a different private room" onClick={startPrivate}>New room</Button>
              </>
            ) : (
              <Button variant="primary" size="lg" icon={<Video aria-hidden="true" />} disabled={!!session} onClick={startPrivate}>Start a private room</Button>
            )}
          </div>
          {session && <p className="small muted" style={{ margin: 0 }}>Leave the room that is open before you start another one.</p>}
        </section>

        <section className="card stack" aria-labelledby="meet-join-h">
          <h2 id="meet-join-h">Join a room</h2>
          <form className="stack" onSubmit={(e) => { e.preventDefault(); if (room?.ok) requestMeet(name, { password: password.trim() || null }); }}>
            <Field
              label="Room name or Boostr link"
              htmlFor="meet-room"
              error={room && !room.ok ? room.error : null}
              hint={
                room?.ok
                  ? <>Opens <span className="mono meet-link">{roomUrl(room.room, server)}</span>. Capital letters count.</>
                  : 'Type the name exactly as the others use it, or paste their Boostr link. Capital letters count: Team-Sync and team-sync are different rooms. Spaces and symbols become dashes.'
              }
            >
              <input id="meet-room" className="input" value={name} maxLength={300} autoComplete="off" spellCheck={false} onChange={(e) => setName(e.target.value)} />
            </Field>
            {inWallet && (
              <Field label="Room password, if you were given one" htmlFor="meet-password" hint="Private rooms have one. It was sent to you with the invitation. Leave this empty for open rooms.">
                <input id="meet-password" className="input mono" value={password} maxLength={80} autoComplete="off" spellCheck={false} onChange={(e) => setPassword(e.target.value)} />
              </Field>
            )}
            <div>
              <Button type="submit" variant="primary" size="lg" icon={<LogIn aria-hidden="true" />} disabled={!room?.ok}>Join room</Button>
            </div>
          </form>
        </section>
      </div>

      <Invitations />

      <section className="card stack" style={{ marginTop: '1.5rem' }} aria-labelledby="meet-addr-h">
        <h2 id="meet-addr-h">Meet at a BSTY address</h2>
        <p className="muted">Any address can be a meeting place. Paste your address or the other person's, and everyone who opens it lands in the same room. Receive, Send and History have Meet buttons too.</p>
        <form className="stack" onSubmit={(e) => { e.preventDefault(); if (addressOk) requestMeet(addr); }}>
          <Field label="BSTY address" htmlFor="meet-addr" error={addressError} ok={addressOk ? 'Valid BSTY address' : null}>
            <input id="meet-addr" className="input mono" value={addr} autoComplete="off" spellCheck={false} onChange={(e) => setAddr(e.target.value)} />
          </Field>
          <div>
            <Button type="submit" size="lg" icon={<Video aria-hidden="true" />} disabled={!addressOk}>Meet at this address</Button>
          </div>
        </form>
      </section>

      <section className="card stack" style={{ marginTop: '1.5rem' }} aria-labelledby="meet-how-h">
        <h2 id="meet-how-h">How it works</h2>
        {inWallet ? (
          <>
            <h3 style={{ margin: 0 }}>Inside the wallet</h3>
            <WalletRoomPoints plan={rooms?.plan ?? null} server={server} address="both" host />
            <h3 style={{ marginBottom: 0 }}>In your web browser instead</h3>
          </>
        ) : null}
        <MeetPoints address="both" torOn={settings.tor.mode !== 'off'} server={server} />
      </section>
    </>
  );
}
