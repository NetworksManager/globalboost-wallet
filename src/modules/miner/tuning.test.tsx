// Miner > Performance tuning against the pretend backend (src/lib/mock.ts): the bench
// sweep runs, its recommendation is applied, and pool mining starts with it.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AppProvider } from '../../lib/appstate';
import { App } from '../../App';
import { invoke, resetMockNode } from '../../lib/mock';
import type { MinerStatus, Settings } from '../../lib/types';

beforeEach(async () => {
  resetMockNode();
  await invoke('solo_stop');
  await invoke('pool_stop');
  const s = (await invoke('get_settings')) as Settings;
  await invoke('save_settings', { settings: { ...s, first_run_done: true, miner: { ...s.miner, threads: 8, cpu_list: '', placement: 'physical', hugepages: true } } });
});
afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('style');
  document.documentElement.removeAttribute('data-theme');
});

async function openMiner() {
  render(<AppProvider><App /></AppProvider>);
  await screen.findByText('Block 470,312', {}, { timeout: 5000 });
  const nav = document.querySelector('nav.nav') as HTMLElement;
  await act(async () => fireEvent.click(within(nav).getByRole('button', { name: /^Miner$/ })));
  await screen.findByRole('heading', { level: 2, name: 'Performance tuning' });
  // controls enable once the miner status has loaded
  await waitFor(() => expect((screen.getByRole('button', { name: 'Run bench sweep' }) as HTMLButtonElement).disabled).toBe(false));
}

describe('miner tuning', () => {
  it('runs a bench sweep, applies its recommendation and mines with it', async () => {
    await openMiner();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Run bench sweep' })));
    const rec = await screen.findByText(/Recommended: 4 threads on CPUs 0-3, 4\.26 kH\/s/, {}, { timeout: 5000 });
    expect(rec).toBeTruthy();
    const steps = screen.getByRole('list', { name: 'Measured placements' });
    expect(within(steps).getAllByRole('listitem')).toHaveLength(5);
    expect(screen.getByText(/Huge pages are worth \+6\.4% here/)).toBeTruthy();
    // the sweep saw more scratchpads than L3 holds at 8 threads
    expect(screen.getByText('The scratchpads do not fit in the L3 cache')).toBeTruthy();

    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Use these settings' })));
    await waitFor(() => expect(screen.getByText('CPU threads: 4 of 8')).toBeTruthy());
    expect((screen.getByLabelText(/CPU list/) as HTMLInputElement).value).toBe('0-3');
    const s = (await invoke('get_settings')) as Settings;
    expect(s.miner.last_sweep?.threads).toBe(4);

    // pool mining starts with the recommended threads and CPU list
    await act(async () => fireEvent.click(screen.getByRole('radio', { name: /^Pool/ })));
    fireEvent.change(screen.getByLabelText('Pool address'), { target: { value: 'stratum+tcp://pool.example:3333' } });
    fireEvent.change(screen.getByLabelText('User name'), { target: { value: 'Saddr.rig1' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Start pool mining' })));
    await waitFor(async () => expect(((await invoke('miner_status')) as MinerStatus).pool.running).toBe(true));
    const after = (await invoke('get_settings')) as Settings;
    expect(after.miner.cpu_list).toBe('0-3');
    expect(after.miner.threads).toBe(4);
    // a sweep refuses to run while mining
    await expect(invoke('miner_sweep_start', { options: { step_secs: 15, placement: 'physical', cpu_list: null, hugepages: true } })).rejects.toMatchObject({ code: 'mining' });
  });

  it('shows huge page setup steps and saves placement choices', async () => {
    await openMiner();
    await act(async () => fireEvent.click(screen.getByRole('radio', { name: 'SMT siblings first' })));
    await waitFor(async () => expect(((await invoke('get_settings')) as Settings).miner.placement).toBe('smt'), { timeout: 2000 });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Huge page setup' })));
    expect(await screen.findByLabelText('Huge page setup steps')).toBeTruthy();
    expect(screen.getByText(/Test: 8 of 8 scratchpads got 2 MB pages/)).toBeTruthy();
  });
});
