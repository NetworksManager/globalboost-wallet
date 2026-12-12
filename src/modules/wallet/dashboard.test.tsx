// The Overview's note about frozen coins shows their real value (frozen coins can hold any
// amount, not only inscription postage), in boosts and BSTY.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { AppProvider } from '../../lib/appstate';
import { App } from '../../App';
import { invoke } from '../../lib/mock';
import type { Settings, Utxo } from '../../lib/types';

beforeEach(async () => {
  const s = (await invoke('get_settings')) as Settings;
  await invoke('save_settings', { settings: { ...s, first_run_done: true } });
});
afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('style');
  document.documentElement.removeAttribute('data-theme');
});

describe('overview', () => {
  it('states the value of frozen coins, not a guess per coin', async () => {
    // Two inscription coins of 10,000 boosts are frozen; freeze a 125 BSTY coin too.
    const coins = (await invoke('list_utxos')) as Utxo[];
    const paper = coins.find((u) => u.label === 'Paper wallet (2019)')!;
    await invoke('set_utxo_frozen', { outpoints: [paper.outpoint], frozen: true });
    render(<AppProvider><App /></AppProvider>);
    expect(await screen.findByText(/12,500,020,000 boosts \(125\.0002 BSTY\) in 3 coins are not counted as spendable, because they are frozen or hold inscriptions/, {}, { timeout: 5000 })).toBeTruthy();
  });
});
