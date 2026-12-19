// Sending privately, against the pretend backend (src/lib/mock.ts): a payment link that
// offers PayJoin goes out with PayJoin, and "Only broadcast over Tor" blocks a broadcast
// while the node connects to peers directly.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AppProvider } from '../../lib/appstate';
import { App } from '../../App';
import { invoke, resetMockNode } from '../../lib/mock';
import type { Settings } from '../../lib/types';

beforeEach(async () => {
  resetMockNode();
  const s = (await invoke('get_settings')) as Settings;
  await invoke('save_settings', { settings: { ...s, first_run_done: true, tor: { ...s.tor, mode: 'off' } } });
  await invoke('unlock_wallet', { passphrase: 'test-pass', timeout: 300 });
});
afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('style');
  document.documentElement.removeAttribute('data-theme');
});

async function startApp() {
  render(<AppProvider><App /></AppProvider>);
  await screen.findByText('Block 470,312', {}, { timeout: 5000 });
}

/** Find (waiting for it) and click a button outside act: findBy inside act misses updates. */
async function click(name: RegExp) {
  const b = await screen.findByRole('button', { name }, { timeout: 4000 });
  await act(async () => fireEvent.click(b));
}

async function prepare(link: string) {
  const nav = document.querySelector('nav.nav') as HTMLElement;
  await act(async () => fireEvent.click(within(nav).getByRole('button', { name: /^Send/ })));
  fireEvent.change(await screen.findByLabelText('Pay to address'), { target: { value: link } });
  await act(async () => fireEvent.click(screen.getByRole('button', { name: /^Review transaction/ })));
  await click(/^Sign/);
  await click(/^Broadcast/);
  return screen.findByRole('dialog', {}, { timeout: 4000 });
}

describe('sending privately', () => {
  it('uses PayJoin when the payment link offers it', async () => {
    await startApp();
    const nav = document.querySelector('nav.nav') as HTMLElement;
    await act(async () => fireEvent.click(within(nav).getByRole('button', { name: /^Send/ })));
    fireEvent.change(await screen.findByLabelText('Pay to address'), { target: { value: 'globalboost:YEttXw73ax47DKexuaa5CB4vSoPWYAcHZB?amount=1&pj=https%3A%2F%2Fpay.example%2Fpj' } });
    expect(await screen.findByText('PayJoin offered')).toBeTruthy();
    expect((screen.getByLabelText('Pay to address') as HTMLInputElement).value).toBe('YEttXw73ax47DKexuaa5CB4vSoPWYAcHZB');

    await act(async () => fireEvent.click(screen.getByRole('button', { name: /^Review transaction/ })));
    await click(/^Sign/);
    await click(/^Broadcast/);
    const d = await screen.findByRole('dialog', {}, { timeout: 4000 });
    expect(within(d).getByText(/The receiver \(pay\.example\) adds a coin of its own/)).toBeTruthy();
    await act(async () => fireEvent.click(within(d).getByRole('button', { name: 'Yes, broadcast now' })));
    expect(await screen.findByText(/Sent with PayJoin: the receiver added 1 coin/, {}, { timeout: 4000 })).toBeTruthy();
  });

  it('a link without PayJoin is sent normally', async () => {
    await startApp();
    const d = await prepare('globalboost:YEttXw73ax47DKexuaa5CB4vSoPWYAcHZB?amount=1');
    expect(within(d).queryByText('PayJoin')).toBeNull();
    await act(async () => fireEvent.click(within(d).getByRole('button', { name: 'Yes, broadcast now' })));
    expect(await screen.findByText(/^Sent\. Transaction/, {}, { timeout: 4000 })).toBeTruthy();
  });

  it('"Only broadcast over Tor" blocks the broadcast while the node connects directly', async () => {
    await startApp();
    const d = await prepare('globalboost:YEttXw73ax47DKexuaa5CB4vSoPWYAcHZB?amount=2');
    const send = within(d).getByRole('button', { name: 'Yes, broadcast now' }) as HTMLButtonElement;
    expect(send.disabled).toBe(false);
    await act(async () => fireEvent.click(within(d).getByRole('checkbox', { name: /Only broadcast over Tor/ })));
    await waitFor(() => expect(within(d).getByText(/broadcasting is blocked until the node uses Tor/)).toBeTruthy());
    expect(send.disabled).toBe(true);
    // the same rule on the backend, without the dialog
    await expect(invoke('broadcast_psbt', { psbt: 'x', label: null, torOnly: true })).rejects.toMatchObject({ code: 'tor_only' });
  });
});
