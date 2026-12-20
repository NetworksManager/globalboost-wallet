// Video rooms in the full app, against the pretend backend (which records the links it was
// asked to open in the browser, and the rooms it was asked to open inside the wallet,
// instead of starting a browser or a window). The mock wallet starts locked, and Tor is on.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AppProvider } from '../../lib/appstate';
import { App } from '../../App';
import { MOCK_MESSAGING_KEY, boostrOpened, invoke, mockInviteNote, mockInviteReceived, mockRoomEvent, mockRoomRequest, mockSealedInvite, resetMockBoostr, resetMockInscribe, roomsOpened, setMockRoomsBlocked } from '../../lib/mock';
import type { Settings, Tx } from '../../lib/types';

const JOIN = 'https://boostr.globalboost.ai/join/';

beforeEach(() => {
  resetMockBoostr();
  resetMockInscribe(); // the wallet starts locked
});
afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('style');
  document.documentElement.removeAttribute('data-theme');
});

async function startApp() {
  render(<AppProvider><App /></AppProvider>);
  // Wait until settings and the (locked) wallet have loaded.
  await screen.findByRole('button', { name: /^Locked/ }, { timeout: 5000 });
}

async function go(label: string) {
  const nav = document.querySelector('nav.nav') as HTMLElement;
  await act(async () => fireEvent.click(within(nav).getByRole('button', { name: new RegExp(`^${label}`) })));
  // Navigation moves focus to the page heading on the next frame; let that happen first.
  await act(() => new Promise((r) => setTimeout(r, 50)));
}

/** The open explanation dialog, its room link, and ways to confirm it. */
async function dialog() {
  const d = await screen.findByRole('dialog');
  const link = d.querySelector('.meet-link')?.textContent ?? '';
  const confirm = async (name: string) => {
    await act(async () => fireEvent.click(within(d).getByRole('button', { name })));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  };
  /** Choose the web browser (when the wallet's own window is offered too). */
  const chooseBrowser = async () => {
    const choice = await waitFor(() => within(d).queryByRole('radio', { name: 'In my web browser' }));
    if (choice) await act(async () => fireEvent.click(choice));
  };
  return {
    d,
    link,
    chooseBrowser,
    /** Open the room in the web browser. */
    open: async () => {
      await chooseBrowser();
      await confirm('Open in my browser');
    },
    /** Open the room in the wallet's own window. */
    openInWallet: async () => {
      await within(d).findByRole('radio', { name: 'Inside the wallet' });
      await confirm('Open in the wallet');
    },
  };
}

describe('Boostr rooms', () => {
  it('Receive: the Meet button opens the room named after the new address', async () => {
    await startApp();
    await go('Receive');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Get a new address' })));
    const box = await screen.findByText((_, el) => !!el?.classList.contains('addr-box'), {}, { timeout: 3000 });
    const address = box.querySelector('.sr-only')!.textContent!;
    expect(address).toMatch(/^gb1q/);

    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Meet on Boostr at this address' })));
    const { d, link, open } = await dialog();
    expect(within(d).getByRole('heading', { name: 'Meet on Boostr at this address' })).toBeTruthy();
    expect(link).toBe(JOIN + address);
    await open();
    await waitFor(() => expect(boostrOpened).toEqual([JOIN + address]));
    expect(await screen.findByText(/Boostr room opened in your browser/)).toBeTruthy();
  });

  it('explains what happens before anything opens', async () => {
    await startApp();
    await go('Meet on Boostr');
    fireEvent.change(screen.getByLabelText('BSTY address'), { target: { value: 'gb1qw508d6qejxtdg4y5r3zarvary0c5xw7k2j3wsu' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Meet at this address' })));
    const { d, chooseBrowser } = await dialog();
    await chooseBrowser();
    // Screen readers read the explanation with the title.
    expect(document.getElementById(d.getAttribute('aria-describedby')!)?.textContent).toContain('Boostr asks before you join.');
    expect(within(d).getByRole('button', { name: 'Open in my browser' })).toBeTruthy();
    const text = d.textContent!;
    expect(text).toContain('You leave the wallet.');
    expect(text).toContain('Boostr is a separate video service');
    expect(text).toContain('Boostr asks before you join.');
    expect(text).toContain('turn on your microphone and audio before it lets you into the room');
    expect(text).toContain('Anyone with the same room link can join');
    expect(text).toContain('The room name is this BSTY address.');
    expect(text).toContain('Only the room name goes to Boostr.');
    expect(text).toContain('Not through Tor.'); // Tor is on in the mock settings
    // Nothing opens until the user confirms.
    expect(boostrOpened).toEqual([]);
    await act(async () => fireEvent.click(within(d).getByRole('button', { name: 'Cancel' })));
    expect(boostrOpened).toEqual([]);
    expect(roomsOpened).toEqual([]);
  });

  it('free-form room names are cleaned up, previewed and opened', async () => {
    await startApp();
    await go('Meet on Boostr');
    const input = screen.getByLabelText('Room name or Boostr link');
    fireEvent.change(input, { target: { value: "Bruce's Team Sync!" } });
    expect(screen.getByText(JOIN + 'Bruces-Team-Sync')).toBeTruthy();
    expect(document.getElementById('meet-room-hint')!.textContent).toContain('Capital letters count.');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Join room' })));
    const { d, link, open } = await dialog();
    expect(within(d).getByRole('heading', { name: 'Open a Boostr video room' })).toBeTruthy();
    expect(link).toBe(JOIN + 'Bruces-Team-Sync');
    expect(d.textContent).not.toContain('The room name is this BSTY address.');
    await open();
    await waitFor(() => expect(boostrOpened).toEqual([JOIN + 'Bruces-Team-Sync']));

    // A pasted Boostr link joins the same room.
    fireEvent.change(input, { target: { value: 'https://boostr.live/join/Bruces-Team-Sync' } });
    fireEvent.submit(input.closest('form')!);
    expect((await dialog()).link).toBe(JOIN + 'Bruces-Team-Sync');
  });

  it('rejects names with nothing usable and non-addresses in the address field', async () => {
    await startApp();
    await go('Meet on Boostr');
    fireEvent.change(screen.getByLabelText('Room name or Boostr link'), { target: { value: '!!!' } });
    expect(screen.getByRole('alert').textContent).toContain('at least one letter or number');
    expect((screen.getByRole('button', { name: 'Join room' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('BSTY address'), { target: { value: 'hello' } });
    expect(screen.getByText(/This is not a BSTY address/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Meet at this address' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('private rooms get a fresh, hard-to-guess name', async () => {
    await startApp();
    await go('Meet on Boostr');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Start a private room' })));
    const { link, open } = await dialog();
    expect(link).toMatch(/^https:\/\/boostr\.globalboost\.ai\/join\/boost-[a-hj-km-np-z2-9]{20}$/);
    await open();
    expect(boostrOpened).toEqual([link]);
    // The room stays on screen to copy or reopen.
    expect(screen.getByRole('button', { name: 'Copy room link' })).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Open my room' })));
    expect((await dialog()).link).toBe(link);
  });

  it('History: each transaction opens the room for its address', async () => {
    const txs = (await invoke('list_transactions')) as Tx[];
    const first = txs.find((t) => t.address)!;
    await startApp();
    await go('History');
    const buttons = await screen.findAllByRole('button', { name: /^Meet on Boostr at address/ }, { timeout: 3000 });
    expect(buttons.length).toBe(txs.filter((t) => t.address).length);
    await act(async () => fireEvent.click(buttons[0]));
    const { link, open } = await dialog();
    expect(link).toBe(JOIN + first.address);
    await open();
    expect(boostrOpened).toEqual([JOIN + first.address]);
  });

  it('Send: the address being paid can be called first', async () => {
    await startApp();
    await go('Send');
    fireEvent.change(await screen.findByLabelText('Pay to address'), { target: { value: 'YEttXw73ax47DKexuaa5CB4vSoPWYAcHZB' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Call this address on Boostr' })));
    expect((await dialog()).link).toBe(JOIN + 'YEttXw73ax47DKexuaa5CB4vSoPWYAcHZB');
  });

  it('works with the wallet locked and never asks for the password', async () => {
    await startApp();
    await go('Meet on Boostr');
    fireEvent.change(screen.getByLabelText('Room name or Boostr link'), { target: { value: 'locked-test' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Join room' })));
    await (await dialog()).open();
    expect(boostrOpened).toEqual([JOIN + 'locked-test']);
    expect(screen.queryByText('Unlock your wallet')).toBeNull();
    expect(screen.getByRole('button', { name: /^Locked/ })).toBeTruthy();
  });

  it('"Open rooms straight away" skips the explanation next time', async () => {
    await startApp();
    await go('Meet on Boostr');
    const input = screen.getByLabelText('Room name or Boostr link');
    fireEvent.change(input, { target: { value: 'first' } });
    fireEvent.submit(input.closest('form')!);
    const { d, open } = await dialog();
    fireEvent.click(within(d).getByRole('checkbox', { name: /Open rooms straight away/ }));
    await open();
    expect(((await invoke('get_settings')) as Settings).boostr.confirm_before_open).toBe(false);

    // Next time nothing is asked. The room opens where it can: inside the wallet.
    fireEvent.change(input, { target: { value: 'second' } });
    fireEvent.submit(input.closest('form')!);
    await waitFor(() => expect(roomsOpened.map((r) => r.room)).toEqual(['second']));
    expect(boostrOpened).toEqual([JOIN + 'first']);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('turned off in Settings: no Meet screen in the menu and no buttons', async () => {
    const s = (await invoke('get_settings')) as Settings;
    await invoke('save_settings', { settings: { ...s, boostr: { ...s.boostr, enabled: false } } });
    await startApp();
    const nav = document.querySelector('nav.nav') as HTMLElement;
    expect(within(nav).queryByRole('button', { name: /Meet on Boostr/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Meet on Boostr' })).toBeNull();
    await go('History');
    await screen.findAllByRole('button', { name: /^Edit label/ }, { timeout: 3000 });
    expect(screen.queryByRole('button', { name: /^Meet on Boostr at address/ })).toBeNull();
    // The backend refuses too.
    await expect(invoke('open_boostr_room', { room: 'x' })).rejects.toMatchObject({ code: 'boostr_off' });
  });
});

describe('Video rooms inside the wallet', () => {
  it('a private room opens in the wallet by default, as host, and says what that means', async () => {
    await startApp();
    await go('Meet on Boostr');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Start a private room' })));
    const { d, link, openInWallet } = await dialog();
    expect(within(d).getByRole('heading', { name: 'Start a private room' })).toBeTruthy();
    await within(d).findByRole('radio', { name: 'Inside the wallet', checked: true });
    // Focus starts on the main action, which is the wallet's own window.
    expect(document.activeElement?.textContent).toBe('Open in the wallet');
    const text = document.getElementById(d.getAttribute('aria-describedby')!)!.textContent!;
    expect(text).toContain('The room opens in its own wallet window.');
    expect(text).toContain('it cannot see keys or balances and cannot sign or send');
    expect(text).toContain('No recording in this app.');
    expect(text).toContain('Other people can still film or capture their own screen');
    expect(text).toContain('Only people you let in.');
    expect(text).toContain('newcomers wait in a lobby until you admit them');
    expect(text).toContain('Sound and picture go straight between the people in the room');
    // Tor is on in the mock settings: signaling through Tor, relays only, stated plainly.
    expect(text).toContain('a Tor address, not yours.');
    expect(text).toContain('Tor is on: the call goes through relays only.');
    expect(text).toContain('On this system the relay itself may still see your IP address.');
    expect(text).not.toContain('You leave the wallet.');

    await openInWallet();
    await waitFor(() => expect(roomsOpened.length).toBe(1));
    expect(roomsOpened[0]).toMatchObject({ host: true, private: true, password: null });
    expect(link).toBe(JOIN + roomsOpened[0].room);
    expect(boostrOpened).toEqual([]); // the browser was not involved
    expect(await screen.findByText('The room is open in its own wallet window.')).toBeTruthy();
  });

  it('shows the open room: host, password and lobby, an invitation to copy, and a way to leave', async () => {
    await startApp();
    await go('Meet on Boostr');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Start a private room' })));
    await (await dialog()).openInWallet();
    const panel = (await screen.findByRole('heading', { name: 'Your room is open' })).closest('section')!;
    expect(within(panel).getByText('You are the host')).toBeTruthy();
    expect(within(panel).getByText('Password and lobby')).toBeTruthy();
    expect(within(panel).getByText('Relays only')).toBeTruthy();
    await within(panel).findByText('You are in the room. Nobody else has joined yet.');
    expect(within(panel).getByRole('button', { name: 'Copy invitation (link and password)' })).toBeTruthy();
    // A second room cannot be started on top of it.
    expect((screen.getByRole('button', { name: 'Start a private room' }) as HTMLButtonElement).disabled).toBe(true);

    // The room window reports who is there; the wallet only shows the count.
    await act(async () => mockRoomEvent('participants', { participants: 3 }));
    await within(panel).findByText('You are in the room with 2 other people.');

    await act(async () => fireEvent.click(within(panel).getByRole('button', { name: 'Leave the room' })));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Your room is open' })).toBeNull());
    // The finished room's name is cleared a moment later: a fresh private room is offered again.
    expect(((await screen.findByRole('button', { name: 'Start a private room' })) as HTMLButtonElement).disabled).toBe(false);
  });

  it('joining passes the room password from the invitation and never makes the guest a host', async () => {
    await startApp();
    await go('Meet on Boostr');
    fireEvent.change(screen.getByLabelText('Room name or Boostr link'), { target: { value: 'https://boostr.live/join/gb-k3v9q2m7xatpw4n8c2hs5d' } });
    fireEvent.change(screen.getByLabelText('Room password, if you were given one'), { target: { value: ' k3v9q2m7xatpw4n8c2hs ' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Join room' })));
    const { d, openInWallet } = await dialog();
    expect(d.textContent).not.toContain('Only people you let in.');
    await openInWallet();
    await waitFor(() => expect(roomsOpened.length).toBe(1));
    expect(roomsOpened[0]).toMatchObject({ room: 'gb-k3v9q2m7xatpw4n8c2hs5d', host: false, private: false, password: 'k3v9q2m7xatpw4n8c2hs' });
    const panel = (await screen.findByRole('heading', { name: 'Your room is open' })).closest('section')!;
    expect(within(panel).queryByText('You are the host')).toBeNull();
    expect(within(panel).getByRole('button', { name: 'Copy invitation' })).toBeTruthy();
  });

  it('an address room inside the wallet has no password and says who can see the address', async () => {
    await startApp();
    await go('Meet on Boostr');
    fireEvent.change(screen.getByLabelText('BSTY address'), { target: { value: 'gb1qw508d6qejxtdg4y5r3zarvary0c5xw7k2j3wsu' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Meet at this address' })));
    const { d, openInWallet } = await dialog();
    await within(d).findByRole('radio', { name: 'Inside the wallet', checked: true });
    expect(d.textContent).toContain('The room name is this BSTY address.');
    expect(d.textContent).toContain('boostr.globalboost.ai sees the address');
    expect(d.textContent).not.toContain('Only people you let in.');
    await openInWallet();
    await waitFor(() => expect(roomsOpened.length).toBe(1));
    expect(roomsOpened[0]).toMatchObject({ room: 'gb1qw508d6qejxtdg4y5r3zarvary0c5xw7k2j3wsu', host: false, private: false, password: null });
  });

  it('choosing the browser for a private room warns that it has no password or lobby', async () => {
    await startApp();
    await go('Meet on Boostr');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Start a private room' })));
    const { d, chooseBrowser } = await dialog();
    expect(within(d).queryByText('A browser room has no password or lobby')).toBeNull();
    await chooseBrowser();
    expect(within(d).getByText('A browser room has no password or lobby')).toBeTruthy();
    expect(d.textContent).toContain('Not through Tor.');
  });

  it('where calls cannot run inside the wallet, says why and offers only the browser', async () => {
    setMockRoomsBlocked({ code: 'rooms_no_webrtc', message: 'The web view of this system has no WebRTC, so calls cannot run inside the wallet here (common on Linux). Rooms open in your web browser.' });
    await startApp();
    await go('Meet on Boostr');
    expect(await screen.findByText('Rooms open in your web browser on this computer')).toBeTruthy();
    expect(screen.queryByLabelText('Room password, if you were given one')).toBeNull();
    fireEvent.change(screen.getByLabelText('Room name or Boostr link'), { target: { value: 'linux-room' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Join room' })));
    const { d, open } = await dialog();
    await waitFor(() => expect(within(d).getByText('Opening in your web browser')).toBeTruthy());
    expect(within(d).queryByRole('radio', { name: 'Inside the wallet' })).toBeNull();
    expect(d.textContent).toContain('has no WebRTC');
    expect(d.textContent).toContain('You leave the wallet.');
    await open();
    expect(boostrOpened).toEqual([JOIN + 'linux-room']);
    expect(roomsOpened).toEqual([]);
  });

  it('never falls back to the browser by itself when the wallet cannot open the room', async () => {
    const s = (await invoke('get_settings')) as Settings;
    // A room server that is not the no-recording build (the pretend backend knows it by its name).
    await invoke('save_settings', { settings: { ...s, boostr: { ...s.boostr, server_url: 'https://stock.example.org' } } });
    await startApp();
    await go('Meet on Boostr');
    fireEvent.change(screen.getByLabelText('Room name or Boostr link'), { target: { value: 'careful' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Join room' })));
    const { link, openInWallet } = await dialog();
    expect(link).toBe('https://stock.example.org/join/careful');
    await openInWallet();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('not a GlobalBoost private-rooms server');
    expect(alert.textContent).toContain('Nothing was opened. You can open the room in your web browser instead.');
    expect(boostrOpened).toEqual([]);
    expect(roomsOpened).toEqual([]);
  });

  it('a system without WebRTC is found out by the room window, and the wallet then offers the browser', async () => {
    await startApp();
    await go('Meet on Boostr');
    fireEvent.change(screen.getByLabelText('Room name or Boostr link'), { target: { value: 'first-try' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Join room' })));
    await (await dialog()).openInWallet();
    await screen.findByRole('heading', { name: 'Your room is open' });
    // What the backend does when the room window reports "unsupported": remember it, close the window.
    setMockRoomsBlocked({ code: 'rooms_no_webrtc', message: 'The web view of this system has no WebRTC, so calls cannot run inside the wallet here (common on Linux). Rooms open in your web browser.' });
    await act(async () => {
      mockRoomEvent('closed');
      mockRoomEvent('unsupported');
    });
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Your room is open' })).toBeNull());
    expect((await screen.findByRole('alert')).textContent).toContain('Open the room in your web browser instead.');
    expect(await screen.findByText('Rooms open in your web browser on this computer')).toBeTruthy();
  });

  it('"Open rooms inside the wallet" turned off: rooms go to the browser, as before', async () => {
    const s = (await invoke('get_settings')) as Settings;
    await invoke('save_settings', { settings: { ...s, boostr: { ...s.boostr, in_app: false } } });
    await startApp();
    await go('Meet on Boostr');
    fireEvent.change(screen.getByLabelText('Room name or Boostr link'), { target: { value: 'old-way' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Join room' })));
    const { d, open } = await dialog();
    expect(within(d).queryByRole('radio', { name: 'Inside the wallet' })).toBeNull();
    expect(within(d).queryByText('Opening in your web browser')).toBeNull(); // the user's own choice needs no excuse
    expect(document.activeElement?.textContent).toBe('Open in my browser');
    await open();
    expect(boostrOpened).toEqual([JOIN + 'old-way']);
    expect(roomsOpened).toEqual([]);
    await expect(invoke('rooms_open', { req: { room: 'x' } })).rejects.toMatchObject({ code: 'rooms_in_app_off' });
  });

  it('Settings: the room server can be checked, and a server that may record is refused for the wallet', async () => {
    await startApp();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Settings' })));
    await act(async () => fireEvent.click(await screen.findByRole('tab', { name: 'Video rooms' })));
    expect((screen.getByLabelText('Room server address') as HTMLInputElement).value).toBe('https://boostr.globalboost.ai');
    expect((screen.getByRole('radio', { name: /^Relays only/ }) as HTMLInputElement).checked).toBe(true);
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save and check this server' })));
    expect(await screen.findByText('This is a private-rooms server')).toBeTruthy();
    expect(screen.getByText(/no recording, no capture, no analytics, lobby on for new rooms/)).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Room server address'), { target: { value: 'https://stock.example.org' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save and check this server' })));
    expect(await screen.findByText('Rooms on this server open in your web browser')).toBeTruthy();
    expect(screen.getByText(/standard MiroTalk server, which can record/)).toBeTruthy();

    // The choice for calls while Tor is on is saved with the rest.
    await act(async () => fireEvent.click(screen.getByRole('radio', { name: /^Direct calls/ })));
    await act(async () => fireEvent.click(screen.getAllByRole('button', { name: 'Save' }).at(-1)!));
    await waitFor(async () => expect(((await invoke('get_settings')) as Settings).boostr.tor_media).toBe('direct'));
  });
});

describe('Invitations as private notes', () => {
  const ALICE_KEY = 'gbmsg1q' + 'a'.repeat(58);

  async function unlock() {
    const d = await screen.findByRole('dialog', { name: 'Unlock your wallet' });
    fireEvent.change(within(d).getByLabelText('Wallet password'), { target: { value: 'secret password' } });
    await act(async () => fireEvent.click(within(d).getByRole('button', { name: 'Unlock for 5 minutes' })));
  }

  /** Start a private room in the wallet and return its panel. */
  async function hostRoom() {
    await startApp();
    await go('Meet on Boostr');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Start a private room' })));
    await (await dialog()).openInWallet();
    return (await screen.findByRole('heading', { name: 'Your room is open' })).closest('section') as HTMLElement;
  }

  /** The Invitations card of the Meet screen. */
  const invitations = () => screen.getByRole('heading', { name: 'Invitations' }).closest('section') as HTMLElement;

  async function openPasted(text: string) {
    const card = invitations();
    fireEvent.change(within(card).getByLabelText('Paste a sealed invitation'), { target: { value: text } });
    await act(async () => fireEvent.click(within(card).getByRole('button', { name: 'Open invitation' })));
    return card;
  }

  it('host: seals an invitation for one messaging key, after unlocking, and lists who was invited', async () => {
    const panel = await hostRoom();
    const make = within(panel).getByRole('button', { name: 'Make invitation' }) as HTMLButtonElement;
    expect(make.disabled).toBe(true);
    // Not a messaging key: said next to the field, nothing is asked of the wallet.
    fireEvent.change(within(panel).getByLabelText('Their messaging key'), { target: { value: 'gb1qnotakey' } });
    expect(within(panel).getByText(/A messaging key starts with gbmsg1/)).toBeTruthy();
    expect(make.disabled).toBe(true);

    fireEvent.change(within(panel).getByLabelText('Their messaging key'), { target: { value: ` ${ALICE_KEY} ` } });
    fireEvent.change(within(panel).getByLabelText('What you call them'), { target: { value: 'Alice' } });
    fireEvent.change(within(panel).getByLabelText('A line for them (optional)'), { target: { value: 'About the invoice' } });
    await act(async () => fireEvent.click(make));
    await unlock(); // the invitation is sealed with the wallet's private notes, which need its messaging key
    await within(panel).findByText('The invitation for Alice is ready', {}, { timeout: 3000 });
    expect(within(panel).getByRole('button', { name: 'Copy sealed invitation' })).toBeTruthy();
    // The form is cleared for the next person, and the room remembers who was invited.
    expect((within(panel).getByLabelText('Their messaging key') as HTMLInputElement).value).toBe('');
    const invited = (await within(panel).findByText('Invited to this room')).parentElement!;
    expect(within(invited).getByText('Alice')).toBeTruthy();
    // The plain invitation for people without the wallet is still there.
    expect(within(panel).getByRole('button', { name: 'Copy invitation (link and password)' })).toBeTruthy();
  });

  it('host: refuses an invitation to itself', async () => {
    const panel = await hostRoom();
    fireEvent.change(within(panel).getByLabelText('Their messaging key'), { target: { value: MOCK_MESSAGING_KEY } });
    await act(async () => fireEvent.click(within(panel).getByRole('button', { name: 'Make invitation' })));
    await unlock();
    expect(await within(panel).findByText(/That is your own messaging key/, {}, { timeout: 3000 })).toBeTruthy();
    expect(within(panel).queryByText(/is ready$/)).toBeNull();
  });

  it('host: sending it on the chain fills in Ordinals > Inscribe as a private note for that key and sends nothing', async () => {
    const panel = await hostRoom();
    fireEvent.change(within(panel).getByLabelText('Their messaging key'), { target: { value: ALICE_KEY } });
    fireEvent.change(within(panel).getByLabelText('What you call them'), { target: { value: 'Alice' } });
    await act(async () => fireEvent.click(within(panel).getByRole('button', { name: 'Make invitation' })));
    await unlock();
    await within(panel).findByText('The invitation for Alice is ready', {}, { timeout: 3000 });
    await act(async () => fireEvent.click(within(panel).getByRole('button', { name: 'Send as a private note on the chain' })));

    await screen.findByText('Filled in for you: Room invitation for Alice', {}, { timeout: 3000 });
    expect(screen.getByRole('tab', { name: 'Inscribe' }).getAttribute('aria-selected')).toBe('true');
    expect((screen.getByRole('radio', { name: 'Private note' }) as HTMLInputElement).getAttribute('aria-checked')).toBe('true');
    expect((screen.getByLabelText("Recipients' messaging keys") as HTMLTextAreaElement).value).toBe(ALICE_KEY);
    expect(screen.getByText(/room-invitation\.json/)).toBeTruthy();
    // Their address is the user's to fill in, and the usual review and signing still follow.
    expect((screen.getByLabelText('Receiving address') as HTMLInputElement).value).toBe('');
    expect(screen.getByRole('button', { name: 'Prepare and review' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Your inscription' })).toBeNull();
  });

  it('guest: opens a pasted invitation after unlocking and joins with it, never as host', async () => {
    await startApp();
    await go('Meet on Boostr');
    await openPasted(`  ${mockSealedInvite({ note: 'About the invoice' })}\n`);
    await unlock();
    const card = await screen.findByRole('article', { name: 'Invitation from Dana' }, { timeout: 3000 });
    expect(within(card).getByText('gbmsg1q' + 'h'.repeat(58))).toBeTruthy();
    expect(within(card).getByText('gb-k3v9q2m7xatpw4n8c2hs5d')).toBeTruthy();
    expect(within(card).getByText('About the invoice')).toBeTruthy();
    expect(within(card).getByText(/A private note does not prove who sealed it/)).toBeTruthy();
    expect(within(card).queryByText(/different room server/)).toBeNull();
    // The password never shows on the way into the wallet's room.
    expect(card.textContent).not.toContain('k3v9q2m7xatpw4n8c2hs ');
    expect((within(invitations()).getByLabelText('Paste a sealed invitation') as HTMLTextAreaElement).value).toBe('');

    await act(async () => fireEvent.click(within(card).getByRole('button', { name: 'Join in the wallet' })));
    await waitFor(() => expect(roomsOpened.length).toBe(1));
    expect(roomsOpened[0]).toMatchObject({ room: 'gb-k3v9q2m7xatpw4n8c2hs5d', host: false });
    expect(roomsOpened[0].invite).toMatch(/^[0-9a-f]{16}$/);
    expect(roomsOpened[0].password ?? null).toBeNull(); // it comes from the invitation, inside the wallet
    const panel = (await screen.findByRole('heading', { name: 'Your room is open' })).closest('section') as HTMLElement;
    expect(within(panel).getByText(/You joined with an invitation that says it is from Dana/)).toBeTruthy();
    expect(within(panel).queryByText('You are the host')).toBeNull();
    expect(within(panel).queryByRole('button', { name: 'Make invitation' })).toBeNull();
    expect(within(card).getByRole('button', { name: 'Show the room window' })).toBeTruthy();
    expect(boostrOpened).toEqual([]);
  });

  it('guest: says so when the text is not an invitation or was sealed for another wallet', async () => {
    await startApp();
    await go('Meet on Boostr');
    const card = await openPasted('hello, join my room');
    // Refused without asking for the wallet password.
    expect(await within(card).findByText('This is not a sealed invitation.', {}, { timeout: 3000 })).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: 'Unlock your wallet' })).toBeNull();
    await openPasted(mockSealedInvite({ for: 'gbmsg1q' + 'z'.repeat(58) }));
    await unlock();
    expect(await within(card).findByText(/sealed for another wallet/, {}, { timeout: 3000 })).toBeTruthy();
    expect(screen.queryByRole('article')).toBeNull();
  });

  it('guest: warns about another room server, and an ended invitation cannot be joined', async () => {
    await startApp();
    await go('Meet on Boostr');
    await openPasted(mockSealedInvite({ server: 'https://rooms.example.org', host_name: 'Erin', room: 'gb-otherserverroom0000000' }));
    await unlock();
    const other = await screen.findByRole('article', { name: 'Invitation from Erin' }, { timeout: 3000 });
    expect(within(other).getByText('This room is on a different room server')).toBeTruthy();
    expect(within(other).getByText(/a Tor address, not yours/)).toBeTruthy(); // Tor is on in the pretend wallet

    const past = Math.floor(Date.now() / 1000) - 10;
    await openPasted(mockSealedInvite({ host_name: 'Frank', room: 'gb-endedroom00000000000000', created: past - 3600, expires: past }));
    const ended = await screen.findByRole('article', { name: 'Invitation from Frank' }, { timeout: 3000 });
    expect(within(ended).getByText('This invitation has ended. Ask for a new one.')).toBeTruthy();
    expect((within(ended).getByRole('button', { name: 'Join in the wallet' }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(ended).getByRole('button', { name: 'Join in my web browser' }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => fireEvent.click(within(ended).getByRole('button', { name: 'Remove' })));
    expect(screen.queryByRole('article', { name: 'Invitation from Frank' })).toBeNull();
    expect(roomsOpened).toEqual([]);
  });

  it('guest: finds invitations among the private notes on the chain', async () => {
    mockInviteNote({ host_name: 'Gina' });
    await startApp();
    await go('Meet on Boostr');
    await act(async () => fireEvent.click(within(invitations()).getByRole('button', { name: 'Look in my private notes' })));
    await unlock();
    const card = await screen.findByRole('article', { name: 'Invitation from Gina' }, { timeout: 3000 });
    expect(within(card).getByRole('button', { name: 'Join in the wallet' })).toBeTruthy();
    expect(await screen.findByText('Found 1 invitation in your private notes.')).toBeTruthy();
  });

  it('guest: a private note that is an invitation is shown as one, not as its raw content', async () => {
    mockInviteNote({ host_name: 'Hugo' });
    await startApp();
    await go('Ordinals');
    const note = await screen.findByRole('button', { name: /Open inscription New/ }, { timeout: 3000 });
    await act(async () => fireEvent.click(note));
    const d = await screen.findByRole('dialog', { name: 'New inscription' });
    await act(async () => fireEvent.click(within(d).getByRole('button', { name: 'Open with my wallet' })));
    await unlock();
    expect(await within(d).findByText('This private note is an invitation to a video room', {}, { timeout: 3000 })).toBeTruthy();
    expect(d.textContent).not.toContain('k3v9q2m7xatpw4n8c2hs');
    await act(async () => fireEvent.click(within(d).getByRole('button', { name: 'Show the invitation' })));
    const card = await screen.findByRole('article', { name: 'Invitation from Hugo' }, { timeout: 3000 });
    expect(screen.getByRole('heading', { name: 'Meet on Boostr' })).toBeTruthy();
    expect(within(card).getByRole('button', { name: 'Join in the wallet' })).toBeTruthy();
  });

  it('guest: where rooms cannot run inside the wallet, the invitation opens in the browser and shows the password to type', async () => {
    setMockRoomsBlocked({ code: 'rooms_no_webrtc', message: 'This system\'s web view has no video calling.' });
    await startApp();
    await go('Meet on Boostr');
    await openPasted(mockSealedInvite());
    await unlock();
    const card = await screen.findByRole('article', { name: 'Invitation from Dana' }, { timeout: 3000 });
    expect(within(card).queryByRole('button', { name: 'Join in the wallet' })).toBeNull();
    expect(boostrOpened).toEqual([]); // nothing opens by itself
    await act(async () => fireEvent.click(within(card).getByRole('button', { name: 'Join in my web browser' })));
    await within(card).findByText('The room is opening in your web browser');
    expect(boostrOpened).toEqual([`${JOIN}gb-k3v9q2m7xatpw4n8c2hs5d`]);
    expect(within(card).getByText('k3v9q2m7xatpw4n8c2hs')).toBeTruthy();
    expect(within(card).getByText(/your browser does not use the wallet's Tor/)).toBeTruthy();
    expect(roomsOpened).toEqual([]);
  });
});

describe('Tips, payments to join and kept messages', () => {
  const ALICE_KEY = 'gbmsg1q' + 'a'.repeat(58);
  const PAY_ADDRESS = 'gb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx';

  async function unlock() {
    const d = await screen.findByRole('dialog', { name: 'Unlock your wallet' });
    fireEvent.change(within(d).getByLabelText('Wallet password'), { target: { value: 'secret password' } });
    await act(async () => fireEvent.click(within(d).getByRole('button', { name: 'Unlock for 5 minutes' })));
  }
  const invitations = () => screen.getByRole('heading', { name: 'Invitations' }).closest('section') as HTMLElement;
  async function openInvite(patch: Parameters<typeof mockSealedInvite>[0]) {
    await startApp();
    await go('Meet on Boostr');
    fireEvent.change(within(invitations()).getByLabelText('Paste a sealed invitation'), { target: { value: mockSealedInvite(patch) } });
    await act(async () => fireEvent.click(within(invitations()).getByRole('button', { name: 'Open invitation' })));
    await unlock();
    return screen.findByRole('article', { name: 'Invitation from Dana' }, { timeout: 3000 });
  }
  /** The Send screen as another screen filled it in. */
  async function sendScreen() {
    await screen.findByRole('heading', { name: 'Send' }, { timeout: 3000 });
    return {
      address: (screen.getByLabelText('Pay to address') as HTMLInputElement).value,
      amount: (screen.getByLabelText('Amount (BSTY)') as HTMLInputElement).value,
      label: (screen.getByLabelText('Label (only you see this)') as HTMLInputElement).value,
    };
  }

  it('host: asks for a payment in the invitation and sees what arrived before admitting', async () => {
    await startApp();
    await go('Meet on Boostr');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Start a private room' })));
    await (await dialog()).openInWallet();
    const panel = (await screen.findByRole('heading', { name: 'Your room is open' })).closest('section') as HTMLElement;
    fireEvent.change(within(panel).getByLabelText('Their messaging key'), { target: { value: ALICE_KEY } });
    fireEvent.change(within(panel).getByLabelText('What you call them'), { target: { value: 'Alice' } });
    // Not an amount: said next to the field, and no invitation is made.
    fireEvent.change(within(panel).getByLabelText('Ask for a payment to join (BSTY)'), { target: { value: 'five' } });
    expect((within(panel).getByRole('button', { name: 'Make invitation' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(panel).getByLabelText('Ask for a payment to join (BSTY)'), { target: { value: '5' } });
    // Asking for a payment needs an address in the invitation, so the tip box is on with it.
    expect((within(panel).getByRole('checkbox', { name: /Let them send me a private tip/ }) as HTMLInputElement).checked).toBe(true);
    await act(async () => fireEvent.click(within(panel).getByRole('button', { name: 'Make invitation' })));
    await unlock();
    await within(panel).findByText('The invitation for Alice is ready', {}, { timeout: 3000 });
    const invited = (await within(panel).findByText('Invited to this room')).parentElement!;
    await within(invited).findByText(/Asked 5\.00 BSTY\./);

    const session = ((await invoke('rooms_overview')) as { session: { invitations: { pay: { address: string; amount: number } }[] } }).session;
    const address = session.invitations[0].pay.address;
    expect(session.invitations[0].pay.amount).toBe(500_000_000);
    await act(async () => fireEvent.click(within(invited).getByRole('button', { name: 'Check payments' })));
    await within(invited).findByText(/Nothing received yet\./);
    mockInviteReceived.set(address, { received: 500_000_000, confirmed: 0 });
    await act(async () => fireEvent.click(within(invited).getByRole('button', { name: 'Check payments' })));
    await within(invited).findByText(/Received 5\.00 BSTY, not confirmed yet\./);
    mockInviteReceived.set(address, { received: 500_000_000, confirmed: 500_000_000 });
    await act(async () => fireEvent.click(within(invited).getByRole('button', { name: 'Check payments' })));
    await within(invited).findByText(/Received 5\.00 BSTY, confirmed\./);
  });

  it('guest: an invitation that asks for a payment fills in Send, and sends nothing by itself', async () => {
    const card = await openInvite({ pay: { address: PAY_ADDRESS, amount: 500_000_000 } });
    expect(within(card).getByText('Asks 5.00 BSTY to join')).toBeTruthy();
    await act(async () => fireEvent.click(within(card).getByRole('button', { name: 'Pay in Send' })));
    expect(await sendScreen()).toEqual({ address: PAY_ADDRESS, amount: '5.00', label: 'Video room: Dana' });
    expect(screen.getByText('Filled in for you: Payment to join the room of Dana')).toBeTruthy();
    // The usual review step is still ahead, and no transaction exists yet.
    expect(screen.getByRole('button', { name: /Review/ })).toBeTruthy();
    expect(screen.queryByText(/Transaction sent/)).toBeNull();
  });

  it('guest: with a tip address in the invitation, the open room offers a tip and the amount is the guest\'s to choose', async () => {
    const card = await openInvite({ pay: { address: PAY_ADDRESS, amount: 0 } });
    expect(within(card).queryByText(/to join$/)).toBeNull();
    await act(async () => fireEvent.click(within(card).getByRole('button', { name: 'Join in the wallet' })));
    const panel = (await screen.findByRole('heading', { name: 'Your room is open' })).closest('section') as HTMLElement;
    await act(async () => fireEvent.click(within(panel).getByRole('button', { name: 'Send a private tip' })));
    expect(await sendScreen()).toEqual({ address: PAY_ADDRESS, amount: '', label: 'Video room tip: Dana' });
    expect(screen.getByText('Filled in for you: Private tip to Dana')).toBeTruthy();
  });

  it('an invitation without an address offers no tip anywhere', async () => {
    const card = await openInvite({});
    expect(within(card).queryByRole('button', { name: 'Send a private tip' })).toBeNull();
    expect(within(card).queryByRole('button', { name: 'Pay in Send' })).toBeNull();
    await act(async () => fireEvent.click(within(card).getByRole('button', { name: 'Join in the wallet' })));
    const panel = (await screen.findByRole('heading', { name: 'Your room is open' })).closest('section') as HTMLElement;
    expect(within(panel).queryByRole('button', { name: 'Send a private tip' })).toBeNull();
  });

  it('the tip button in the room only asks: the wallet shows where it goes, and "Not now" does nothing', async () => {
    await startApp();
    await go('Meet on Boostr');
    await act(async () => mockRoomRequest({ kind: 'tip', name: 'Dana', address: PAY_ADDRESS, amount: 0 }));
    const d = await screen.findByRole('dialog', { name: 'Send a private tip to Dana?' });
    expect(d.querySelector('.sr-only')?.textContent).toBe(PAY_ADDRESS); // the whole address, as the invitation has it
    expect(within(d).getByText(/The room window cannot pay/)).toBeTruthy();
    await act(async () => fireEvent.click(within(d).getByRole('button', { name: 'Not now' })));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Meet on Boostr' })).toBeTruthy(); // still where the user was

    await act(async () => mockRoomRequest({ kind: 'tip', name: 'Dana', address: PAY_ADDRESS, amount: 0 }));
    const again = await screen.findByRole('dialog', { name: 'Send a private tip to Dana?' });
    await act(async () => fireEvent.click(within(again).getByRole('button', { name: 'Open Send' })));
    expect(await sendScreen()).toEqual({ address: PAY_ADDRESS, amount: '', label: 'Video room tip: Dana' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeping a chat message shows the text first, then fills in a private note for this wallet only', async () => {
    await startApp();
    await act(async () => mockRoomRequest({ kind: 'pin', text: 'The invoice is 5 BSTY.\nPay by Friday.', from: 'Dana' }));
    const d = await screen.findByRole('dialog', { name: 'Keep this chat message as a private note?' });
    expect(within(d).getByText(/The invoice is 5 BSTY\./)).toBeTruthy();
    expect(within(d).getByText(/Nothing is written until you do/)).toBeTruthy();
    await act(async () => fireEvent.click(within(d).getByRole('button', { name: 'Open Inscribe' })));

    await screen.findByText('Filled in for you: Chat message from a video room', {}, { timeout: 3000 });
    expect((screen.getByLabelText('Text') as HTMLTextAreaElement).value).toBe('Dana: The invoice is 5 BSTY.\nPay by Friday.');
    expect(screen.getByRole('radio', { name: 'Private note' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('radio', { name: 'This wallet' }).getAttribute('aria-checked')).toBe('true');
    expect((screen.getByLabelText("Recipients' messaging keys") as HTMLTextAreaElement).value).toBe('');
    // Review, fee and signing are still ahead.
    expect(screen.getByRole('button', { name: 'Prepare and review' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Your inscription' })).toBeNull();
  });
});
