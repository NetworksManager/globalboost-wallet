// Video room pieces used across the wallet: the explanation dialog shown before a room
// opens, the plain-language facts for both ways of opening one, and the Meet buttons
// placed next to addresses.
import { useEffect, useState } from 'react';
import { Coins, DoorOpen, ExternalLink, EyeOff, Info, KeyRound, Mic, MonitorPlay, Network, Pin, Shield, ShieldCheck, Users, Video, VideoOff } from 'lucide-react';
import { canOpenInWallet, useApp, type MeetWhere, type SendHandoff } from '../../lib/appstate';
import { roomUrl } from '../../lib/boostr';
import { formatAmount } from '../../lib/format';
import type { RoomPay, RoomPlan } from '../../lib/types';
import { Button, Callout, Chunked, CopyButton, Dialog, Segmented } from '../../ui';

/** Host part of a server address, for sentences ("boostr.globalboost.ai"). */
export function serverName(server: string | undefined): string {
  try {
    return new URL(server ?? '').host || 'the room server';
  } catch {
    return 'the room server';
  }
}

/** The plain-language facts about a room opened in the web browser. */
export function MeetPoints({ address, torOn, server, id }: { address: boolean | 'both'; torOn: boolean; server?: string; id?: string }) {
  return (
    <ul className="meet-points" id={id}>
      <li>
        <ExternalLink aria-hidden="true" />
        <span><strong>You leave the wallet.</strong> Rooms open on {serverName(server)} in your web browser. Boostr is a separate video service.</span>
      </li>
      <li>
        <Mic aria-hidden="true" />
        <span><strong>Boostr asks before you join.</strong> It asks you to turn on your microphone and audio before it lets you into the room. Nothing turns on until you allow it.</span>
      </li>
      <li>
        <Users aria-hidden="true" />
        <span><strong>Anyone with the same room link can join,</strong> so several people can meet in one room.</span>
      </li>
      {address && (
        <li>
          <Info aria-hidden="true" />
          <span>
            <strong>{address === 'both' ? 'Address rooms use the address as the room name.' : 'The room name is this BSTY address.'}</strong>{' '}
            Anyone who knows the address can join, and Boostr sees the address and your IP address. For private talks, start a private room instead.
          </span>
        </li>
      )}
      <li>
        <KeyRound aria-hidden="true" />
        <span><strong>Only the room name goes to Boostr.</strong> Your keys, balance and wallet stay here, and the wallet can stay locked.</span>
      </li>
      {torOn && (
        <li>
          <Shield aria-hidden="true" />
          <span><strong>Not through Tor.</strong> Your browser connects to Boostr directly, not through the wallet's Tor connection.</span>
        </li>
      )}
    </ul>
  );
}

/**
 * The plain-language facts about a room opened inside the wallet. `plan` is how it would
 * connect right now (bsty_rooms::policy): what the room server and the other people see.
 */
export function WalletRoomPoints({ plan, server, address, host, id }: { plan: RoomPlan | null; server: string | undefined; address: boolean | 'both'; host: boolean; id?: string }) {
  const notes = new Set(plan?.notes ?? []);
  const name = serverName(server);
  return (
    <ul className="meet-points" id={id}>
      <li>
        <MonitorPlay aria-hidden="true" />
        <span><strong>The room opens in its own wallet window.</strong> You stay in the wallet. The window is kept apart from your wallet: it cannot see keys or balances and cannot sign or send.</span>
      </li>
      <li>
        <VideoOff aria-hidden="true" />
        <span><strong>No recording in this app.</strong> The wallet's room has no record button, no snapshots and nothing that saves a call. Other people can still film or capture their own screen, as with any video call.</span>
      </li>
      <li>
        <Mic aria-hidden="true" />
        <span><strong>It uses your camera and microphone</strong> when it opens. Your system may ask you to allow that the first time. You can turn either off in the room, or before joining in Settings.</span>
      </li>
      {host && address !== true && (
        <li>
          <DoorOpen aria-hidden="true" />
          <span><strong>Only people you let in.</strong> The room gets a password that travels with your invitations, and newcomers wait in a lobby until you admit them. The link alone lets nobody in.</span>
        </li>
      )}
      {address && (
        <li>
          <Info aria-hidden="true" />
          <span>
            <strong>{address === 'both' ? 'Address rooms use the address as the room name.' : 'The room name is this BSTY address.'}</strong>{' '}
            Anyone who knows the address can ask to join, and {name} sees the address. For private talks, start a private room instead.
          </span>
        </li>
      )}
      <li>
        <Network aria-hidden="true" />
        <span>
          <strong>Sound and picture go straight between the people in the room,</strong> not through a server.{' '}
          {name === 'the room server' ? 'The room server' : <span className="mono">{name}</span>} only introduces you to each other. It sees the room name, the name you show and{' '}
          {notes.has('signaling_over_tor') ? 'a Tor address, not yours.' : notes.has('server_is_local') ? 'runs on this computer.' : 'your IP address.'}
        </span>
      </li>
      {notes.has('signaling_over_tor') && notes.has('peers_do_not_see_ip') && (
        <li>
          <ShieldCheck aria-hidden="true" />
          <span>
            <strong>Tor is on: the call goes through relays only.</strong> The other people never see your IP address. Calls are slower this way, and the room server has to offer a relay, or nobody can be connected.
            {notes.has('relay_may_see_ip') && ' On this system the relay itself may still see your IP address.'}
          </span>
        </li>
      )}
      {notes.has('peers_see_ip') && (
        <li>
          <EyeOff aria-hidden="true" />
          <span>
            <strong>The people in the room can see your IP address.</strong> That is how direct calls work.
            {notes.has('signaling_over_tor') ? ' You chose direct calls with Tor on in Settings > Video rooms.' : ' To hide it, turn Tor on in Settings > Privacy.'}
          </span>
        </li>
      )}
      <li>
        <KeyRound aria-hidden="true" />
        <span><strong>Your keys, balance and wallet stay here,</strong> and the wallet can stay locked.</span>
      </li>
    </ul>
  );
}

/** Shown before a room opens (unless turned off in Settings). */
export function BoostrDialog() {
  const { meetTarget, closeMeet, launchMeet, settings, saveSettings, rooms, refreshRooms } = useApp();
  const [dontAsk, setDontAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const walletOk = canOpenInWallet(rooms);
  const [where, setWhere] = useState<MeetWhere | null>(null);
  // Each time a room is asked for: look again at what is possible, and start on the wallet when it is.
  useEffect(() => {
    if (meetTarget) {
      setWhere(null);
      void refreshRooms();
    }
  }, [meetTarget, refreshRooms]);
  if (!meetTarget) return null;
  const chosen: MeetWhere = walletOk ? where ?? 'wallet' : 'browser';
  const server = settings?.boostr.server_url;
  const url = roomUrl(meetTarget.room, server);
  const close = () => {
    setDontAsk(false);
    closeMeet();
  };
  const open = async () => {
    setBusy(true);
    try {
      if (dontAsk && settings) {
        await saveSettings({ ...settings, boostr: { ...settings.boostr, confirm_before_open: false } }).catch(() => undefined);
      }
      await launchMeet(meetTarget, chosen);
    } finally {
      setBusy(false);
      close();
    }
  };
  // Why the wallet's own window is not offered, when rooms inside the wallet are switched on.
  const blocked = rooms && rooms.in_app && rooms.blocked ? rooms.blocked.message : null;
  const title = meetTarget.address ? 'Meet on Boostr at this address' : meetTarget.host ? 'Start a private room' : 'Open a Boostr video room';
  return (
    <Dialog
      title={title}
      onClose={close}
      describedBy="meet-explain"
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <CopyButton text={url} label="Copy room link" />
          <Button
            variant="primary"
            icon={chosen === 'wallet' ? <Video aria-hidden="true" /> : <ExternalLink aria-hidden="true" />}
            busy={busy}
            onClick={open}
            data-autofocus
          >
            {chosen === 'wallet' ? 'Open in the wallet' : 'Open in my browser'}
          </Button>
        </>
      }
    >
      <dl className="kv meet-room">
        <dt>Room</dt>
        <dd>{meetTarget.address ? <Chunked value={meetTarget.room} /> : <span className="mono">{meetTarget.room}</span>}</dd>
        <dt>Link</dt>
        <dd className="mono small meet-link">{url}</dd>
      </dl>
      {walletOk && (
        <div className="meet-where">
          <Segmented<MeetWhere>
            label="Where to open the room"
            value={chosen}
            onChange={setWhere}
            options={[
              { id: 'wallet', label: 'Inside the wallet', tip: 'Private: no recording, kept apart from your wallet, follows the wallet\'s Tor setting' },
              { id: 'browser', label: 'In my web browser', tip: 'Opens the room link in your web browser. The browser does not use the wallet\'s Tor.' },
            ]}
          />
        </div>
      )}
      {blocked && (
        <Callout kind="info" title="Opening in your web browser">
          <p>{blocked}</p>
        </Callout>
      )}
      {chosen === 'wallet'
        ? <WalletRoomPoints id="meet-explain" plan={rooms?.plan ?? null} server={server} address={meetTarget.address} host={meetTarget.host} />
        : <MeetPoints id="meet-explain" address={meetTarget.address} torOn={settings?.tor.mode !== 'off'} server={settings?.boostr.server_url} />}
      {chosen === 'browser' && meetTarget.host && (
        <Callout kind="caution" title="A browser room has no password or lobby">
          <p>In the browser, anyone who has the link can walk in. For a room with a password and a lobby, open it inside the wallet.</p>
        </Callout>
      )}
      <label className="check" style={{ marginTop: '1.25rem' }}>
        <input type="checkbox" checked={dontAsk} onChange={(e) => setDontAsk(e.target.checked)} />
        <span>Open rooms straight away from now on<br /><span className="muted small">You can turn this explanation back on in Settings &gt; Video rooms.</span></span>
      </label>
    </Dialog>
  );
}

/** A payment to an invitation's address, as handed to the Send screen. */
export function payHandoff(pay: RoomPay, hostName: string): SendHandoff {
  const who = hostName || 'the host';
  return pay.amount > 0
    ? { title: `Payment to join the room of ${who}`, address: pay.address, amount: pay.amount, label: `Video room: ${who}` }
    : { title: `Private tip to ${who}`, address: pay.address, label: `Video room tip: ${who}` };
}

/**
 * The room window asked the wallet to show something: the tip screen, or a chat message to
 * keep as a private note. The room window can only ask. This dialog is where the user says
 * yes, and after that the usual Send or Inscribe screen still asks for review and signing.
 */
export function RoomRequestDialog() {
  const { roomRequest, dismissRoomRequest, handToSend, handToInscribe, unit } = useApp();
  if (!roomRequest) return null;
  if (roomRequest.kind === 'tip') {
    const who = roomRequest.name || 'the host';
    const asked = roomRequest.amount > 0;
    return (
      <Dialog
        title={asked ? `Pay ${who} what was asked?` : `Send a private tip to ${who}?`}
        onClose={dismissRoomRequest}
        describedBy="room-request-explain"
        footer={
          <>
            <Button onClick={dismissRoomRequest}>Not now</Button>
            <Button
              variant="primary"
              icon={<Coins aria-hidden="true" />}
              data-autofocus
              onClick={() => {
                handToSend(payHandoff({ address: roomRequest.address, amount: roomRequest.amount }, roomRequest.name));
                dismissRoomRequest();
              }}
            >
              Open Send
            </Button>
          </>
        }
      >
        <div id="room-request-explain" className="stack">
          <p>You pressed the tip button in the room. The room window cannot pay: it asked the wallet to show this.</p>
          <dl className="kv">
            <dt>To</dt>
            <dd>{who}, the sender of your invitation</dd>
            <dt>Address</dt>
            <dd><Chunked value={roomRequest.address} /></dd>
            {asked && <><dt>Asked</dt><dd>{formatAmount(roomRequest.amount, unit)}</dd></>}
          </dl>
          <p className="small muted">The address came inside your invitation, not from the room or the room server. <em>Open Send</em> fills it in. You choose the amount, review and confirm there.</p>
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog
      title="Keep this chat message as a private note?"
      onClose={dismissRoomRequest}
      describedBy="room-request-explain"
      footer={
        <>
          <Button onClick={dismissRoomRequest}>Not now</Button>
          <Button
            variant="primary"
            icon={<Pin aria-hidden="true" />}
            data-autofocus
            onClick={() => {
              handToInscribe({ title: 'Chat message from a video room', text: roomRequest.from ? `${roomRequest.from}: ${roomRequest.text}` : roomRequest.text, recipients: [], keep: true });
              dismissRoomRequest();
            }}
          >
            Open Inscribe
          </Button>
        </>
      }
    >
      <div id="room-request-explain" className="stack">
        <p>From the room chat{roomRequest.from ? <>, written by <strong>{roomRequest.from}</strong></> : null}:</p>
        <pre className="ins-text meet-pin">{roomRequest.text}</pre>
        <p className="small muted"><em>Open Inscribe</em> fills in a private note that only this wallet can open. Inscribing costs a network fee and is permanent: the chain shows that a sealed note exists, never what it says. You review, sign and broadcast there. Nothing is written until you do.</p>
      </div>
    </Dialog>
  );
}

const ADDRESS_TIP = 'Opens a video room named after this address. You see what is shared before it opens.';

/** A Meet button for an address. Renders nothing when video rooms are turned off. */
export function MeetButton({ room, label = 'Meet on Boostr', size, variant, iconOnly, tip = ADDRESS_TIP }: {
  room: string; label?: string; size?: 'sm' | 'lg'; variant?: 'primary' | 'secondary' | 'ghost'; iconOnly?: boolean; tip?: string;
}) {
  const { settings, requestMeet } = useApp();
  if (!settings?.boostr.enabled) return null;
  const icon = <Video aria-hidden="true" />;
  return iconOnly
    ? <Button size={size} variant={variant ?? 'ghost'} icon={icon} aria-label={label} tip={tip} onClick={() => requestMeet(room)} />
    : <Button size={size} variant={variant} icon={icon} tip={tip} onClick={() => requestMeet(room)}>{label}</Button>;
}

/** A Meet button with a one-line explanation under it. */
export function MeetAction({ room, label, explain, size }: { room: string; label: string; explain: string; size?: 'sm' | 'lg' }) {
  const { settings } = useApp();
  if (!settings?.boostr.enabled) return null;
  return (
    <div className="meet-action">
      <MeetButton room={room} label={label} size={size} />
      <p className="small muted">{explain}</p>
    </div>
  );
}
