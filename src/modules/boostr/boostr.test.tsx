// Video rooms in the full app, against the pretend backend (which records the links it was
// asked to open in the browser, and the rooms it was asked to open inside the wallet,
// instead of starting a browser or a window). The mock wallet starts locked, and Tor is on.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AppProvider } from '../../lib/appstate';
import { App } from '../../App';
import { boostrOpened, invoke, mockRoomEvent, resetMockBoostr, roomsOpened, setMockRoomsBlocked } from '../../lib/mock';
import type { Settings, Tx } from '../../lib/types';

const JOIN = 'https://boostr.live/join/';

beforeEach(() => resetMockBoostr());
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
    expect(link).toMatch(/^https:\/\/boostr\.live\/join\/boost-[a-hj-km-np-z2-9]{20}$/);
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
    expect((screen.getByRole('button', { name: 'Start a private room' }) as HTMLButtonElement).disabled).toBe(false);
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
    expect(d.textContent).toContain('boostr.live sees the address');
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
    expect((screen.getByLabelText('Room server address') as HTMLInputElement).value).toBe('https://boostr.live');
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
