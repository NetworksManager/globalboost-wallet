import { useEffect, useRef, useState } from 'react';
import { DoorOpen, LogIn, LogOut, MonitorPlay, RefreshCw, ShieldCheck, Video } from 'lucide-react';
import { canOpenInWallet, useApp } from '../../lib/appstate';
import { cleanRoomName, randomRoomName, roomUrl } from '../../lib/boostr';
import type { RoomSession } from '../../lib/types';
import { Button, Callout, CopyButton, Field, PageHead, Pill } from '../../ui';
import { MeetPoints, WalletRoomPoints, serverName } from './MeetParts';

/** Text to send to someone who joins from a web browser: the link and, for a private room, its password. */
export function inviteText(session: Pick<RoomSession, 'link' | 'password'>): string {
  return session.password
    ? `Join my private video room:\n${session.link}\nRoom password: ${session.password}\nI will let you in from the lobby.`
    : `Join my video room:\n${session.link}`;
}

/** The room that is open in the wallet's room window. */
function OpenRoom({ session }: { session: RoomSession }) {
  const { launchMeet, closeRoom, settings } = useApp();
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
        <Button icon={<LogOut aria-hidden="true" />} onClick={closeRoom}>Leave the room</Button>
      </div>
      {session.host && (
        <p className="small muted" style={{ margin: 0 }}>
          People with the wallet open the room from <em>Join a room</em> and paste the room name and password. People without it open the link in a web browser on <span className="mono">{serverName(settings?.boostr.server_url)}</span> and type the password there. Either way they wait in the lobby until you admit them.
        </p>
      )}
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
        : 'Video call other GlobalBoost users in a Boostr.live room. Rooms open in your web browser, and your wallet does not need to be unlocked.'}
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
        <MeetPoints address="both" torOn={settings.tor.mode !== 'off'} />
      </section>
    </>
  );
}
