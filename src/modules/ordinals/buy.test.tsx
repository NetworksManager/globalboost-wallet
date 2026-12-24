// "Buy", the ways into both marketplace flows, and the HTML viewer, in the full app against
// the pretend backend. The purchase checks themselves are tested in
// src-tauri/src/commands/market.rs and against GlobalBoost Core in market_regtest.rs.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { AppProvider } from '../../lib/appstate';
import { App } from '../../App';
import { invoke, MOCK_SIGNED_PURCHASE, resetMockInscribe } from '../../lib/mock';
import { INSCRIPTION_IDS } from '../../lib/mockContent';
import type { Settings, Utxo } from '../../lib/types';
import { payingAddresses } from './Buy';
import { InscriptionContent } from './Viewer';

beforeEach(async () => {
  resetMockInscribe();
  const s = (await invoke('get_settings')) as Settings;
  await invoke('save_settings', { settings: { ...s, first_run_done: true } });
});
afterEach(cleanup);

async function open(page: RegExp) {
  render(<AppProvider><App /></AppProvider>);
  await screen.findByRole('button', { name: /^Locked/ }, { timeout: 5000 });
  const nav = document.querySelector('nav.nav') as HTMLElement;
  await act(async () => fireEvent.click(within(nav).getByRole('button', { name: page })));
}
const click = (name: string | RegExp, role = 'button') => act(async () => fireEvent.click(screen.getByRole(role, { name })));

describe('buy', () => {
  it('shows what comes in and what goes out, unlocks, signs and gives the result to copy', async () => {
    await open(/^Ordinals/);
    await click('Buy', 'tab');
    fireEvent.change(screen.getByLabelText('Purchase from the marketplace'), { target: { value: 'walletprocesspsbt "cHNidP8BAA=="' } });
    await click('Review purchase');
    const card = (await screen.findByRole('heading', { name: 'What you are buying' })).closest('section') as HTMLElement;
    expect(within(card).getByText('Inscription #2,150')).toBeTruthy();
    expect(within(card).getByText('You pay in total')).toBeTruthy();
    expect(within(card).getByText('Your coins come from')).toBeTruthy();
    await click('Sign purchase');
    const d = await screen.findByRole('dialog', { name: 'Unlock your wallet' });
    fireEvent.change(within(d).getByLabelText('Wallet password'), { target: { value: 'secret password' } });
    await act(async () => fireEvent.click(within(d).getByRole('button', { name: 'Unlock for 5 minutes' })));
    expect(((await screen.findByLabelText('Signed purchase (PSBT)')) as HTMLTextAreaElement).value).toBe(MOCK_SIGNED_PURCHASE);
    expect(screen.getByRole('button', { name: 'Copy signed purchase' })).toBeTruthy();
  });

  it('needs a yes to send the inscription outside the wallet, and turns a sell offer away', async () => {
    await open(/^Ordinals/);
    await click('Buy', 'tab');
    const input = screen.getByLabelText('Purchase from the marketplace');
    fireEvent.change(input, { target: { value: 'cHNidP8BAA== external' } });
    await click('Review purchase');
    const sign = (await screen.findByRole('button', { name: 'Sign purchase' })) as HTMLButtonElement;
    expect(sign.disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox'));
    expect(sign.disabled).toBe(false);
    fireEvent.change(input, { target: { value: 'walletprocesspsbt "cHNidP8BAA==" true "SINGLE|ANYONECANPAY"' } });
    await click('Review purchase');
    expect((await screen.findByRole('alert')).textContent).toContain('List for sale');
  });

  it('suggests addresses with three plain coins', () => {
    const coin = (address: string, more: Partial<Utxo> = {}): Utxo => ({
      outpoint: 'x', txid: 'x', vout: 0, address, address_kind: 'Native SegWit (P2WPKH)', address_label: null, label: null, amount: 10_000, confirmations: 3, frozen: false, spendable: true, safe: true, inscriptions: [], ...more,
    });
    const list = payingAddresses([
      ...Array.from({ length: 3 }, () => coin('a')), ...Array.from({ length: 4 }, () => coin('b', { amount: 20_000 })),
      coin('c'), coin('c'), coin('c', { inscriptions: ['i'] }), ...Array.from({ length: 3 }, () => coin('d', { address_kind: 'Legacy (P2PKH)' })),
      coin('e'), coin('e'), coin('e', { frozen: true }),
    ]);
    expect(list).toEqual([{ address: 'b', total: 80_000, coins: 4 }, { address: 'a', total: 30_000, coins: 3 }]);
  });
});

describe('ways into the marketplace flows', () => {
  it('lists an inscription from its card, its details and the toolbar', async () => {
    await open(/^Ordinals/);
    const buttons = await screen.findAllByRole('button', { name: /^List for sale: inscription/ });
    const picked = async () => ((await screen.findByLabelText('Inscription to sell')) as HTMLSelectElement).value;
    await act(async () => fireEvent.click(buttons[0]));
    expect(await picked()).toBe(INSCRIPTION_IDS[0]);
    expect(screen.getByText(new RegExp(`/market/sell\\?inscription=${INSCRIPTION_IDS[0]}`))).toBeTruthy();
    await click('My inscriptions', 'tab');
    await act(async () => fireEvent.click(screen.getAllByRole('button', { name: /Open inscription/ })[0]));
    await act(async () => fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'List for sale' })));
    expect(await picked()).toBe(INSCRIPTION_IDS[0]);
    await click('My inscriptions', 'tab');
    await click('List for sale');
    expect(await picked()).toBe('');
  });

  it('the Transaction editor explains both and hands a sell offer over', async () => {
    await open(/^Transaction editor/);
    expect(screen.getByRole('heading', { name: 'Sell on the marketplace' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText('PSBT text'), { target: { value: 'walletprocesspsbt "cHNidP8BAA==" true "SINGLE|ANYONECANPAY"' } });
    await click('Inspect');
    expect(await screen.findByText('This is a marketplace sell offer')).toBeTruthy();
    // The ordinary Sign button would use the wrong signature type.
    expect(screen.queryByRole('button', { name: 'Sign' })).toBeNull();
    await click('Continue in List for sale');
    expect(((await screen.findByLabelText('Offer from the marketplace')) as HTMLTextAreaElement).value).toBe('cHNidP8BAA==');
  });

  it('the Transaction editor opens Buy', async () => {
    await open(/^Transaction editor/);
    await click('Open Buy');
    expect(await screen.findByRole('heading', { name: 'Buy an inscription' })).toBeTruthy();
  });
});

describe('HTML inscriptions', () => {
  it('run scripts only when opened, and are a still in lists', () => {
    const { container, rerender } = render(<InscriptionContent id="x" kind="html" number={1} contentType="text/html;charset=utf-8" path="/content/x" />);
    expect(container.querySelector('iframe')!.getAttribute('sandbox')).toBe('allow-scripts');
    expect(container.querySelector('iframe')!.classList.contains('page')).toBe(true);
    rerender(<InscriptionContent id="x" kind="html" number={1} contentType="text/html" path="/content/x" compact />);
    expect(container.querySelector('iframe')!.getAttribute('sandbox')).toBe('');
  });
});
