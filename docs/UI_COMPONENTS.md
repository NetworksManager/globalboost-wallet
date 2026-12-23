# UI design and component breakdown

## Principles

1. **Readable first.** 18 px base text (scales 90% to 200%), Atkinson Hyperlegible, line height 1.55, nothing smaller than about 14 px.
2. **Calm dark by default.** Deep navy rather than pure black (less halation for older eyes), one clear light mode, and a maximum-contrast option for both.
3. **Never colour alone.** Every status has an icon and words ("Frozen", "Needs signature", "Tor on").
4. **Big, labelled targets.** Controls are at least 48 px tall with text labels; icon-only buttons have accessible names and tooltips.
5. **Explain at the point of use.** Short intro under every page title, hints under fields, a "?" or tooltip on every major control, and a Guide button that opens the matching help article.
6. **Advanced is available, not in the way.** Raw PSBTs, descriptors and script types appear only with "Show advanced details".

## Tokens

All colours are CSS variables in `src/styles/tokens.css`; components never hard-code colours.
Contrast measured with the WCAG 2.x formula:

### Dark (default)

| Use | Colours | Ratio |
|---|---|---|
| Body text | `#f3f6fc` on `#0a1226` | 17.2:1 |
| Body text on cards | `#f3f6fc` on `#111d38` | 15.4:1 |
| Secondary text | `#c6cfe2` on `#111d38` | 10.7:1 |
| Hints and captions | `#a3b0cc` on `#111d38` | 7.7:1 |
| Accent (brand red) text | `#ff6577` on `#111d38` | 5.9:1 |
| Primary button | `#ffffff` on `#d4001a` | 5.5:1 |
| Links | `#8fb4ff` on `#111d38` | 8.1:1 |
| Success / warning / danger text | `#57e08f` / `#ffc94d` / `#ff7a8a` on `#111d38` | 9.9 / 10.9 / 6.7:1 |
| Focus ring | `#ffd23f` on `#0a1226` | 12.9:1 |
| Form control borders (non-text, needs 3:1) | `#6b7ca6` on `#0a1226` | 4.5:1 |

### Light

| Use | Colours | Ratio |
|---|---|---|
| Body text | `#0a1630` on `#f3f5fa` | 16.5:1 |
| Body text on cards | `#0a1630` on `#ffffff` | 17.9:1 |
| Secondary text | `#2f3c5a` on `#ffffff` | 11.0:1 |
| Hints and captions | `#46557a` on `#ffffff` | 7.4:1 |
| Accent (brand red) text | `#b5001a` on `#ffffff` | 7.0:1 |
| Primary button (GlobalBoost navy) | `#ffffff` on `#003180` | 12.0:1 |
| Links | `#0b3fb0` on `#ffffff` | 8.9:1 |
| Success / warning / danger text | `#0b6b3a` / `#7a4f00` / `#a30019` on `#ffffff` | 6.6 / 7.1 / 8.2:1 |
| Focus ring | `#0b3fb0` on `#f3f5fa` | 8.2:1 |
| Form control borders | `#4b5a7c` on `#f3f5fa` | 6.3:1 |

Maximum contrast replaces these with pure black and white, white borders and a 4 px yellow (dark) or blue (light) focus ring.

Spacing uses a 4 px base (`--space-1` to `--space-7`), radius 12 px for cards and 8 px for controls, and `--control-h: 3rem`.

## Components (`src/ui/index.tsx`)

| Component | Purpose | Accessibility details |
|---|---|---|
| `Button` | Primary, secondary, ghost, danger; sizes sm/lg; `busy` spinner; optional `tip` | Native `<button>`; `aria-busy`; disabled while busy |
| `Tip` | Tooltip on hover **and** focus, rendered in a fixed layer (never clipped) | `role="tooltip"` linked with `aria-describedby`; Escape hides it |
| `HelpTip` | "?" button that explains a term | Accessible name "More information" |
| `Field` | Label, control, hint, error, success message | Errors use `role="alert"` and an icon; hint/error ids for `aria-describedby` |
| `Callout` | Info, success, caution, danger boxes with icon and title | Optional `role="alert"`/`status` |
| `Pill` | Compact status (node, Tor, signatures) | Text plus icon, optional tooltip |
| `Amount` | Formats boosts as BSTY or boosts with tabular numbers | Uses a real minus sign |
| `Chunked` | Addresses and ids in groups of 4 with alternating shade | Screen readers get the whole string once |
| `CopyButton` | Copy with "Copied" confirmation | Live region announces the change |
| `QrCode` | QR image with white quiet zone | Meaningful `alt` text |
| `Progress` | Sync and Tor progress | `role="progressbar"` with values |
| `Tabs` / `TabPanel` | Sectioned pages | ARIA tabs pattern, arrow keys, Home/End |
| `Segmented` | Small mutually exclusive choices | `role="radiogroup"` / `radio` |
| `Dialog` | Modal dialogs | Focus trap, Escape to close, focus returns, `aria-modal` |
| `PageHead` | Page title, intro and Guide button | Title receives focus on navigation so it is announced |
| `Empty` | Friendly empty states with the next action | |
| `PsbtDetails` | What a transaction does: summary, warnings, inscriptions it creates, where existing inscriptions go, inputs and outputs. Shared by the transaction editor and the Inscribe review | Headings at level 2 or 3 and an id prefix, so several can sit on one page without duplicate ids |

## Screens

### Shell
* **Sidebar**: GlobalBoost roundel and wordmark; grouped navigation (Wallet / GlobalBoost); Settings and Help at the bottom. Current page marked with `aria-current` and a red bar. Inscriptions count badge on Ordinals.
* **Top bar**: open wallet name and Watch-only badge; Node pill (block height, syncing %, offline); Tor pill; Lock/Unlock; Text size group (A-, percentage, A+); Light/Dark toggle with words; "Open a wallet" when none is open.
* Skip link, toasts in a polite live region (errors stay until dismissed), unlock dialog on demand.

### Overview
Spendable balance in large type (frozen and inscription-holding coins left out, with a note stating their value in boosts and BSTY), pending and maturing amounts, Send/Receive buttons, connection card with sync progress, recent activity list, and a **safety checklist** (password, Tor, own node, inscription protection, recent backup) with one-click fixes.

### Send
Recipient cards (address with live validation and grouped echo, amount with unit, label, send-everything), "Add another recipient", fee speed (slow/normal/fast with boost/vB, custom), coin control table (inscribed and frozen coins disabled with reasons, running total and shortfall warning), Review button. Pasting a `globalboost:` link fills amount and label; a link with `pj=` shows "PayJoin offered" with the receiver's server, kept while the address is unchanged. A silent payment (`sp1…`) address gets a plain "not supported yet" message.

### Receive
Address type as large choice cards with plain explanations, label and requested amount, QR of the payment link, grouped address, copy buttons, reminder to read the address aloud, hardware wallet note.

### Coins
Filter (all, spendable, frozen, with inscriptions), selection toolbar (Freeze, Unfreeze, Spend selected), table with label, outpoint, type, status (inscriptions, frozen, confirmations), amount and edit button. The list shows at once; the coins' inscriptions are looked up in the background (once per visit) and the list refreshes when they arrive.

### History
Search box, label import/export (BIP-329), table with date, type icon and words, label and short txid, status, signed amount, edit label, "Speed up" for unconfirmed replaceable sends.

### Transaction editor
Loader (paste or open `.psbt`), Summary (sending, fee and rate, recipients, RBF), warnings as callouts, "Inscriptions this creates" (any PSBT with an envelope, signed or not), "Where inscriptions go", inputs and outputs columns (recipient outputs outlined in accent), actions (Sign, Broadcast, Save PSBT file, Show as QR, Copy, Combine signatures, Add wallet details), raw PSBT in advanced mode, confirmation dialog listing every recipient before broadcast, with "Only broadcast over Tor" for this transaction (locked on when the setting is on), the node's relay status (broadcast disabled when Tor-only applies and the node connects directly) and, for a PayJoin payment, what the receiver may change and what happens if PayJoin fails.

### Multisig
Four-step wizard with a visible step list: Policy (name, N, M, address type with a note under Taproot that MuSig2 is planned, warnings for 1-of-N and N-of-N), Cosigners (name, fingerprint, path, xpub per key), Check (first five addresses, save set-up file and descriptors), Create (optional rescan).

### Wallets
Wallet list with Open; protect section (back up, encrypt); create wallet with type cards (standard, hardware, watch-only); import a paper wallet key.

### Ordinals
Tabs: My inscriptions (gallery, re-check, auto-freeze notice, notice when the Ordinals server cannot be reached, "New" for inscriptions the wallet found itself), Inscribe, Created by me, Gallery (type filter, paging), Live mempool (counts, recommended fees, projected blocks, latest transactions, 10 s auto-refresh toggle). Detail dialog with sealed viewer (or the private-note panel: open with the wallet's messaging key or a passphrase), ownership, boost point, boost, metaprotocol, parent, children, delegate, history, copy link, Send. Send dialog shows the transfer plan in words before building the PSBT.

**Inscribe** (`Inscribe.tsx`): one card per inscription (Text with format, Image or file with detected content type and preview, or Point to another as a delegate; a photo larger than 1800 pixels or over the limit of one inscription gets a smaller copy, with both sizes shown and a choice of Smaller copy or Original when the original fits; receiver: this wallet or another address with a non-Taproot caution; Public or Private note with recipients' messaging keys, "let me read it too", passphrase and size padding; more options for metadata JSON and metaprotocol), "Add another inscription", fees and provenance (fee rate from the node's estimate, optional parent, advanced postage and reinscribing). Every field is checked before anything is sent. **Review**: each inscription with preview, type, size, receiver, reveal fee, "Anyone will be able to see" and "Only the recipients can see" lists and numbering cautions; cost; Tor broadcast status; the commit and each reveal in collapsible `PsbtDetails`; Sign, then Broadcast now or Broadcast later (10 minutes to 24 hours) behind a confirmation that the inscriptions are permanent.

**Created by me**: records with status (signed, scheduled, waiting to be mined, confirmed, not sent, recovered), ids with copy buttons, fees and confirmations, Broadcast now, Cancel schedule, Recover funds (opens the transaction editor), Discard, Export and Import, and "My messaging key" (shown after unlocking, with QR and copy).

### Paper wallet
"Offline" badge, private-key caution, tabs (single, print, bulk, brain, vanity, split, check a key). Private keys and their QR codes are hidden until "Show private key". Print preview never shows the secret; the printout does. **Print wallets** takes a picture (Add art, or paste) that replaces the GlobalBoost logo on every wallet of the sheet, with Fill the frame or Show it all, and Remove art. It is resized first (`src/lib/image.ts`, longest side 1800 pixels) and kept in memory only.

### Private AI Studio
"Local and private" and "Web search off" pills, model discovery, Chat (server and model pickers, system instructions, streaming conversation log, Stop) and Compare (blind A/B, reveal). "Open full Studio" opens GlobalBoost Studio in its own isolated window.

### Mining
Solo/Pool switch, thread slider, payout address or pool details, Start/Stop (disabled while a bench sweep measures), status (state and code path, own and network hashrate, blocks found, expected time to a block, or pool shares, efficiency, a "2 MB pages" or "Huge pages missing" pill and log).

**Performance tuning** (`Tuning.tsx`): two columns. *Bench sweep*: seconds per step (8, 15, 30), Run/Stop, progress bar and a list of measured placements as they arrive, then a success callout with the recommendation (threads, CPU list, hashrate, placement, scratchpad use against L3, what pinning and huge pages are worth, a near-tie with fewer threads, notes), *Use these settings*, and "Run bsty-miner yourself" with the launch command and Copy. *Placement and memory*: placement (physical cores first, SMT siblings first, let the system decide), optional CPU list with validation, huge pages checkbox (all saved as they change), huge page status pill, the miner's CPU and scratchpad lines, an L3 callout with "Use N threads", a huge page callout with the reason and the fix command with Copy, and *Huge page setup* showing bsty-miner's steps and test allocation.

### Settings
Tabs: Connection (node location cards, network, data folder detection, credentials, encryption warning), Privacy and Tor (mode cards, proxy, status, node Tor advice; Sending privately: only broadcast over Tor, use PayJoin when offered, send normally if PayJoin fails), Appearance and reading (theme, text size, interface zoom, maximum contrast, reduced motion, advanced details, unit, live preview), Ordinals (server, privacy note, protection, only broadcast inscriptions over Tor, default postage), AI Studio (scope, preferred model, web search opt-in), Diagnostics (versions, bundled tools, log tail).

### Help
Searchable list of guides with a reading pane: getting started, connecting a node, Tor (with sending privately), ownership, liberty and privacy (what is available and what is planned), coin control, receiving, reviewing and broadcasting, multisig, hardware wallets, Ordinals, paper wallets, AI Studio, mining, reading comfort and keyboard, backups and security.

## Keyboard map

| Keys | Action |
|---|---|
| Tab / Shift+Tab | Move between controls (visible focus ring everywhere) |
| Ctrl+1 ... Ctrl+9 | Overview, Send, Receive, Coins, History, Transaction editor, Ordinals, Paper wallet, AI Studio |
| Ctrl + / Ctrl - | Larger / smaller text |
| Arrow keys, Home, End | Move between tabs |
| Escape | Close dialog or tooltip |
| Enter | Send a chat message (Shift+Enter for a new line) |

## Verification

* `npx vitest run` includes component tests for tooltips, tabs, grouped addresses, theme toggle and text scaling.
* axe-core (WCAG 2.0/2.1/2.2 A and AA rules) on all 15 screens and the Boostr dialog in dark and light mode: **0 violations**. See `docs/TESTING.md`.
