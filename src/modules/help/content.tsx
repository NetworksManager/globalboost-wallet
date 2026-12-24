// Built-in guides. Plain language, short steps, no jargon without an explanation.
import type { ReactNode } from 'react';

export interface Article {
  id: string;
  title: string;
  summary: string;
  body: ReactNode;
}

const K = ({ children }: { children: ReactNode }) => <kbd className="kbd">{children}</kbd>;

export const ARTICLES: Article[] = [
  {
    id: 'getting-started',
    title: 'Getting started',
    summary: 'What this wallet is and the first three things to do.',
    body: (
      <>
        <p>GlobalBoost Wallet is a desktop app for GlobalBoost (BSTY). Your coins are controlled by private keys. This wallet keeps those keys inside your own GlobalBoost Core node, encrypted with your password, so nobody else holds your money.</p>
        <h2>First steps</h2>
        <ol>
          <li><strong>Let the built-in node start.</strong> It is included with the wallet and starts by itself. The first download of the blockchain takes a while; the <em>Node</em> screen shows the progress. (Already run GlobalBoost Core? Choose it in <em>Settings &gt; Connection</em>.)</li>
          <li><strong>Create a wallet</strong> in <em>Wallets</em>. Choose a strong password and write it down on paper.</li>
          <li><strong>Back it up.</strong> In <em>Wallets</em>, select <em>Back up wallet</em> and keep the file on a USB stick stored somewhere safe.</li>
        </ol>
        <h2>Words you will see</h2>
        <dl className="kv">
          <dt>Address</dt><dd>Where people send you BSTY. Use a new one for each payment.</dd>
          <dt>Coin (UTXO)</dt><dd>One received payment. Your balance is the sum of your coins.</dd>
          <dt>Fee</dt><dd>Paid to miners to include your transaction in a block.</dd>
          <dt>Confirmation</dt><dd>Each new block after your transaction adds one. Six is considered settled.</dd>
          <dt>PSBT</dt><dd>A transaction that is not fully signed yet. Used to sign on another device.</dd>
        </dl>
      </>
    ),
  },
  {
    id: 'connect-node',
    title: 'Connecting to a node',
    summary: 'Local node, your node elsewhere, or the built-in node.',
    body: (
      <>
        <p>The wallet needs a GlobalBoost node. There are three ways:</p>
        <h2>Built-in node (recommended)</h2>
        <p>Included with the wallet and used by default. Nothing to install; see <em>Using the built-in node</em>.</p>
        <h2>GlobalBoost Core on this computer</h2>
        <ol>
          <li>Install and start GlobalBoost Core (globalboost-qt or globalboostd).</li>
          <li>Make sure <code>server=1</code> is in <code>globalboost.conf</code> (the Qt app needs it; globalboostd has it on by default).</li>
          <li>In <em>Settings &gt; Connection</em> choose <em>GlobalBoost Core on this computer</em> and select <em>Save and connect</em>. The wallet reads the node's cookie file, so no password is needed.</li>
        </ol>
        <h2>Your node elsewhere</h2>
        <p>On the node, create a user for the wallet with <code>rpcauth</code> (see the share/rpcauth tool in GlobalBoost Core) and allow your address with <code>rpcallowip</code>. Best is to publish the RPC port as a Tor onion service and connect to the .onion address with Tor on. Plain http over the internet is not encrypted.</p>
        <h2>Ports</h2>
        <p>Mainnet RPC port 8225 (network port 8226). Testnet 18225, regtest 18443.</p>
      </>
    ),
  },
  {
    id: 'tor',
    title: 'Tor and privacy',
    summary: 'Hide your IP address with one switch.',
    body: (
      <>
        <p>Tor sends your connections through three volunteer relays, so the server you talk to cannot see your IP address and your internet provider cannot see what you connect to.</p>
        <ol>
          <li>Open <em>Settings &gt; Privacy and Tor</em>.</li>
          <li>Choose <em>Built-in Tor</em> and select <em>Save and apply</em>. The first start takes up to a minute.</li>
          <li>The pill at the top shows <em>Tor on</em> when ready.</li>
        </ol>
        <p>When Tor is on, the wallet waits for Tor rather than connecting without it. Connections to a node on this computer stay local. Pool mining connects directly (pools usually block Tor), and the Mining screen says so.</p>
        <h2>Sending privately</h2>
        <ul>
          <li><strong>Only broadcast over Tor</strong>: in <em>Settings &gt; Privacy and Tor</em> for every transaction, or in the send dialog for one sensitive payment. The wallet then refuses to send unless your node reaches its peers only through Tor, so nobody can link the payment to your IP address. The built-in node does this when Tor is on.</li>
          <li><strong>PayJoin</strong>: when a payment link offers it (a <code>pj=</code> part), the receiver adds one of its own coins to your payment. Outsiders can then no longer assume every input belongs to you. Your wallet checks that you still pay exactly what you agreed, plus at most the small fee for the receiver's coin, before it signs. If anything is off, the payment is sent normally.</li>
        </ul>
        <h2>What else protects your privacy</h2>
        <ul>
          <li>A new address for every payment (the Receive screen does this).</li>
          <li>Your own node, so nobody else learns your addresses.</li>
          <li>Coin control: avoid spending coins from different sources together.</li>
          <li>Your own Ordpool for Ordinals, or Tor when using the public one.</li>
          <li>Private notes: inscriptions only the people you choose can read (<em>Ordinals &gt; Inscribe</em>).</li>
        </ul>
      </>
    ),
  },
  {
    id: 'privacy-features',
    title: 'Ownership, liberty and privacy',
    summary: 'What the wallet does to keep your coins yours and your payments private, and what is coming.',
    body: (
      <>
        <p>Your keys stay in your own node's encrypted wallet or on your hardware wallet. Every transaction is shown in full before it is signed, and the wallet works without any company's server.</p>
        <h2>Ownership</h2>
        <ul>
          <li><strong>Inscriptions</strong> (<em>Ordinals &gt; Inscribe</em>): text, images, files and HTML, with private notes, parents and children, and reinscription. Postage and fee rate are yours to choose.</li>
          <li><strong>Protected coins</strong>: coins that hold inscriptions are frozen, never spent by accident, and not counted as spendable (the Overview says how much is held back).</li>
          <li><strong>Recovery</strong>: if a reveal never confirms, <em>Recover funds</em> brings the commit back to your wallet.</li>
        </ul>
        <h2>Privacy</h2>
        <ul>
          <li>Built-in Tor, Tor-only broadcast, and PayJoin (see <em>Tor and privacy</em>).</li>
          <li>Coin control and labels, so you decide which coins go together.</li>
          <li>Sealed messages inside inscriptions, readable only with the right key or passphrase.</li>
        </ul>
        <h2>Liberty</h2>
        <ul>
          <li>The full PSBT workflow: create, sign, combine and broadcast, with files, animated QR codes or USB hardware wallets.</li>
          <li>Multisig wallets (SegWit, wrapped SegWit and Taproot) with set-up files for common hardware wallets.</li>
          <li>Air-gapped signing by SD card or QR code: the signing device never touches the internet.</li>
          <li>Your own node, pruned to about 2 GB, so you check every block yourself.</li>
        </ul>
        <h2>Coming later</h2>
        <ul>
          <li><strong>Silent payment (stealth) addresses</strong>: one public address, a new unlinkable output for every payment. The wallet recognizes them already; paying and receiving need GlobalBoost Core support so your keys never leave the node.</li>
          <li><strong>MuSig2</strong>: a multisig group that signs as one key, cheaper and indistinguishable from a single-key payment. It needs a GlobalBoost Core release with MuSig2 signing.</li>
          <li><strong>Receiving with PayJoin</strong>: needs an address the payer can reach, for example an onion service run by the wallet.</li>
          <li><strong>Scanning QR codes</strong> from air-gapped signers with the camera (today: show QR codes, and load files).</li>
        </ul>
      </>
    ),
  },
  {
    id: 'coin-control',
    title: 'Coins and coin control',
    summary: 'Labels, freezing, and choosing which coins to spend.',
    body: (
      <>
        <p>Your balance is made of separate coins, one for each payment you received. When you send, some coins are combined. Anyone looking at the blockchain can see that the combined coins belong to the same person.</p>
        <h2>Label coins</h2>
        <p>In <em>Coins</em>, select the pencil on a row to say where a coin came from, for example "Salary" or "From the exchange". Labels stay on this computer and can be exported in the BIP-329 format used by Sparrow and others.</p>
        <h2>Freeze coins</h2>
        <p>Select coins and choose <em>Freeze</em>. Frozen coins are never spent automatically. Coins holding Ordinals inscriptions are frozen for you.</p>
        <h2>Choose coins when sending</h2>
        <ol>
          <li>Open <em>Send</em> and fill in the recipient.</li>
          <li>Under <em>Which coins to spend</em>, tick <em>Choose coins myself</em>.</li>
          <li>Tick the coins to use. The total selected is shown below the list.</li>
          <li>Select <em>Review transaction</em>.</li>
        </ol>
      </>
    ),
  },
  {
    id: 'receive',
    title: 'Receiving BSTY',
    summary: 'Address types and checking addresses safely.',
    body: (
      <>
        <ul>
          <li><strong>Native SegWit (gb1q...)</strong>: lower fees. The best everyday choice.</li>
          <li><strong>Taproot (gb1p...)</strong>: most private and needed to receive Ordinals inscriptions.</li>
          <li><strong>Legacy (Y... or X...)</strong>: for old wallets and services that do not understand gb1 addresses.</li>
        </ul>
        <p>Addresses are shown in groups of four characters. Read the first and last groups to the payer: malware sometimes swaps copied addresses.</p>
      </>
    ),
  },
  {
    id: 'psbt',
    title: 'Reviewing, signing and broadcasting',
    summary: 'The transaction editor and PSBT files.',
    body: (
      <>
        <p>Every payment goes through the transaction editor before it is sent. It shows each coin being spent (inputs), each payment (outputs), the change coming back to you, the exact fee, and where any inscriptions go.</p>
        <h2>Buying or selling on the marketplace</h2>
        <p>Ordpool GlobalBoost gives you a command that starts with <code>walletprocesspsbt</code>. You do not need a console for it. Selling: paste it under <em>Ordinals &gt; List for sale</em>. Buying: paste it under <em>Ordinals &gt; Buy</em>. The editor reads these commands too, and takes you to the right place.</p>
        <h2>Steps</h2>
        <ol>
          <li>Check that each recipient and amount is right. Your own change is marked <em>Change back to you</em>.</li>
          <li>Select <em>Sign</em>. If the wallet is locked, enter your password.</li>
          <li>Select <em>Broadcast</em> and confirm. This cannot be undone.</li>
        </ol>
        <h2>Signing on another device</h2>
        <p>Use <em>Save PSBT file</em> to put the transaction on an SD card, or <em>Show as QR</em> for camera-based signers. After signing on the device, load the signed file in <em>Transaction editor &gt; Open .psbt file</em>, or paste it, then broadcast.</p>
        <h2>Speeding up a payment</h2>
        <p>Payments are sent with Replace-By-Fee on. If one is slow, open <em>History</em> and choose <em>Speed up</em> to pay a higher fee.</p>
      </>
    ),
  },
  {
    id: 'multisig',
    title: 'Multisig wallets',
    summary: 'Wallets that need several keys to spend.',
    body: (
      <>
        <p>A multisig wallet is protected by several keys, kept in different places. You choose how many are needed to spend. A 2-of-3 wallet keeps working if one key is lost, and one stolen key is not enough to take the coins.</p>
        <h2>Create one</h2>
        <ol>
          <li>Open <em>Multisig</em>, name the wallet and choose, for example, 2 signatures out of 3 keys.</li>
          <li>On each hardware wallet or wallet app, export its multisig key (fingerprint, path and xpub) and paste them in.</li>
          <li>Save the set-up file and import it into each hardware wallet. Check that each device shows the same first address as the wallet.</li>
          <li>Create the wallet and send a small test amount first.</li>
        </ol>
        <h2>Spending</h2>
        <ol>
          <li>Prepare the payment in <em>Send</em>. The transaction editor opens.</li>
          <li>Save the PSBT and sign it on the first device. Load the signed copy back.</li>
          <li>Sign with the next device, or use <em>Combine signatures</em> if cosigners signed separate copies.</li>
          <li>When enough signatures are present, <em>Broadcast</em> appears.</li>
        </ol>
        <p><strong>Backups:</strong> keep the set-up file with every key backup. You need the keys <em>and</em> the set-up file to spend.</p>
      </>
    ),
  },
  {
    id: 'hardware',
    title: 'Hardware wallets',
    summary: 'USB, SD card and QR signing, and how to check addresses.',
    body: (
      <>
        <p>GlobalBoost uses the same signatures as Bitcoin, so hardware wallets in Bitcoin mode can sign BSTY transactions. Three ways to connect them:</p>
        <ul>
          <li><strong>USB</strong>: start GlobalBoost Core with <code>-signer=</code> pointing to HWI, then create a <em>Hardware wallet</em> in <em>Wallets</em>. Signing happens on the device.</li>
          <li><strong>SD card</strong>: save the PSBT file, sign on the device, load the signed file.</li>
          <li><strong>QR</strong>: show the PSBT as animated QR codes (BBQr) for camera-based devices.</li>
        </ul>
        <h2>Checking addresses on the device</h2>
        <p>The device shows addresses in Bitcoin form. A GlobalBoost <code>gb1q...</code> address appears as <code>bc1q...</code> followed by the same characters, except the last six (the checksum) differ. Compare the middle part carefully. Amounts are shown in BTC units: 1 BTC on the device means 1 BSTY.</p>
      </>
    ),
  },
  {
    id: 'ordinals',
    title: 'Ordinals and inscriptions',
    summary: 'Create, view, protect and send inscriptions safely, including private notes.',
    body: (
      <>
        <p>An inscription is a picture, text or other file written into a single boost (the smallest unit of BSTY). Whoever owns that boost owns the inscription.</p>
        <h2>Keeping inscriptions safe</h2>
        <p>An inscription lives inside one of your coins. If that coin were spent as an ordinary payment, the inscription would go with it, or even to the miner as a fee. The wallet prevents this: it freezes coins holding inscriptions, refuses to use them in normal sends, and the transaction editor warns before any inscription moves.</p>
        <h2>Sending an inscription</h2>
        <ol>
          <li>Open <em>Ordinals &gt; My inscriptions</em> and select one.</li>
          <li>Choose <em>Send</em> and paste the recipient's Taproot (gb1p...) address.</li>
          <li>Check the plan: the inscription goes to the recipient, your other coins pay the fee.</li>
          <li>Review, sign and broadcast as usual.</li>
        </ol>
        <h2>Listing an inscription for sale</h2>
        <ol>
          <li>Choose <em>List for sale</em> on the inscription. The wallet gives you a link to the marketplace's sell page with the inscription filled in. Enter your price there and the address to be paid at.</li>
          <li>Back in the wallet, paste what the page gives you: the PSBT, or the whole <code>walletprocesspsbt</code> command. You do not need a console.</li>
          <li><em>Review offer</em> shows the inscription, the price and the address that gets paid. Check all three.</li>
          <li><em>Sign offer</em> (your wallet password may be asked), then <em>Copy signed offer</em> and paste it into the marketplace.</li>
        </ol>
        <p>Signing sends nothing. But anyone who has the signed offer can buy at that price until you move the inscription to another output; delisting it on the website does not cancel it.</p>
        <h2>Buying an inscription</h2>
        <ol>
          <li>Open the listing on the marketplace. Enter an address of yours to pay from and a Taproot (gb1p...) address to receive the inscription. <em>Ordinals &gt; Buy &gt; Which addresses do I enter?</em> suggests both.</li>
          <li>The marketplace needs three separate coins on the paying address: two line the inscription up and come straight back, the rest pays. If you have fewer, send that address two small amounts first and wait for a block.</li>
          <li>Paste the command it gives you under <em>Ordinals &gt; Buy</em>. <em>Review purchase</em> shows the inscription, the price, the fee, which of your addresses the coins come from and where the inscription goes.</li>
          <li><em>Sign purchase</em>, then <em>Copy signed purchase</em>, paste it back into the marketplace and choose <em>Broadcast</em> there. That is when you pay.</li>
        </ol>
        <p>The wallet signs nothing else here: it refuses a purchase that pays anyone besides the seller, spends an inscription or a frozen coin of yours, or does not deliver the inscription. If somebody else buys first, yours simply fails and your coins stay where they are.</p>
        <h2>Creating an inscription</h2>
        <ol>
          <li>Open <em>Ordinals &gt; Inscribe</em>. Write text, choose an image or any file, or point to an existing inscription (a delegate, which costs much less).</li>
          <li>Choose who receives it (this wallet by default) and whether it is public or a private note.</li>
          <li>Optionally pick a <em>parent</em> you own: the new inscriptions become its children, which proves who made them. Several inscriptions can be made at once.</li>
          <li><em>Prepare and review</em> shows the two kinds of transaction: the <strong>commit</strong>, paid by your wallet, and one <strong>reveal</strong> per inscription. You see every input and output, the fees, what becomes public, and where each inscription lands.</li>
          <li><em>Sign</em> (your wallet password may be asked), then <em>Broadcast now</em> or <em>Broadcast later</em>.</li>
        </ol>
        <p>One inscription holds about 380 KB. Pictures larger than 1800 pixels or too large to fit are resized when you choose them, and videos up to a minute long are too; you see the result and can change it. Videos play once while they are resized, so short clips of 5 to 15 seconds work best. Animations are left alone, because resizing would keep only the first frame.</p>
        <p>Your keys stay in GlobalBoost Core. Each reveal is signed by a one-time key that can only reveal that exact inscription and is erased straight after. If a reveal never confirms (for example after a fee bump of the commit), <em>Created by me &gt; Recover funds</em> sends the money back, signed by your wallet alone.</p>
        <p>Inscriptions are permanent: nobody can edit or delete them. Each one stays the first boost of its own reveal, so it is numbered normally (not "cursed") by ord-globalboost, children included.</p>
        <h2>Private notes</h2>
        <p>A private note is encrypted on your computer before it is inscribed. Only the people whose <em>messaging keys</em> you add (and you, if you keep "Let me read it too") can open it; or lock it with a passphrase instead. The chain shows that a private note exists, its rounded size, how many keys can open it and where it was sent, never the content.</p>
        <p>Your messaging key is under <em>Created by me &gt; My messaging key</em>. GlobalBoost Core makes it from your wallet, so restoring the wallet brings it back. It can open notes but never spend coins.</p>
        <h2>What becomes public</h2>
        <p>The coins that pay for an inscription and your change address are visible on chain, which links your wallet to it. With Tor on and the built-in node, your IP address stays hidden when it is broadcast; Settings &gt; Ordinals can refuse to broadcast without Tor. Broadcasting later also makes the time you made it less obvious.</p>
        <h2>Safe viewing</h2>
        <p>Inscriptions are shown in a sealed viewer: images cannot run code, and interactive HTML and PDF pages run in a box with no access to the internet, your files, the camera or microphone, or the wallet. Pages built from other inscriptions get those from your Ordinals server; links to websites do nothing. Audio and video play in the wallet. Other types, and files over 8 MB, are not previewed; <em>Save a copy</em> keeps the file. Only open a saved file if you trust it.</p>
        <h2>Live mempool</h2>
        <p>The <em>Live mempool</em> tab shows waiting transactions, projected next blocks and current fees, from Ordpool GlobalBoost.</p>
      </>
    ),
  },
  {
    id: 'paper-wallet',
    title: 'Paper wallets',
    summary: 'Make offline wallets for savings and gifts.',
    body: (
      <>
        <p>A paper wallet is an address and its private key printed on paper. It is easy to store and to give as a gift. Anyone who sees the private key can take the coins, so treat it like cash.</p>
        <h2>Safely make one</h2>
        <ol>
          <li>For large amounts, disconnect the computer from the internet.</li>
          <li>Open <em>Paper wallet &gt; Print wallets</em>. Optionally protect each key with a passphrase (BIP38).</li>
          <li>Select <em>Generate</em>, then <em>Print</em>. Print on a printer connected by cable, not a shared or cloud printer.</li>
          <li>Send a small amount to the address first and check it arrives.</li>
        </ol>
        <h2>Your own picture</h2>
        <p><em>Print wallets &gt; Choose a picture</em> puts your art or photo on every printed wallet. Large pictures are reduced to 1800 pixels, which is plenty for paper. The picture never leaves this computer.</p>
        <h2>Spending a paper wallet</h2>
        <p>Open <em>Wallets &gt; Import a paper wallet</em>, paste the private key, and let the wallet search for its coins. Then send them to a new address. Keys printed for old GlobalBoost-Y versions (starting with 7, 8 or X) are accepted.</p>
        <h2>Other tools</h2>
        <ul>
          <li><strong>Split key</strong>: split a key into shares so that, for example, any 2 of 3 family members can rebuild it.</li>
          <li><strong>Check a key</strong>: see the address of a key and convert old formats.</li>
          <li><strong>Brain wallet</strong>: not recommended; people choose guessable phrases.</li>
        </ul>
      </>
    ),
  },
  {
    id: 'ai-studio',
    title: 'Private AI Studio',
    summary: 'Use AI models on your own computer.',
    body: (
      <>
        <p>The AI Studio lets you chat with AI models that run on your own computer. Your messages never leave the machine, and nothing is stored online.</p>
        <h2>Set up in three steps</h2>
        <ol>
          <li>Install Ollama from ollama.com (or LM Studio, or llama.cpp).</li>
          <li>Download a model, for example by running <code>ollama pull llama3.2</code> in a terminal.</li>
          <li>Open <em>Private AI Studio</em>. The wallet finds the model automatically.</li>
        </ol>
        <h2>Privacy rules</h2>
        <ul>
          <li>The wallet only connects to model servers on this computer. Allow your own local network in <em>Settings &gt; AI Studio</em> to use a model on another computer you own.</li>
          <li>Web search is off. If you turn it on, search words go to the search service you choose, through Tor when Tor is on.</li>
          <li><em>Open full Studio</em> opens GlobalBoost Studio in its own window. That window can reach model servers on this computer only and cannot touch your wallet.</li>
        </ul>
      </>
    ),
  },
  {
    id: 'mining',
    title: 'Mining with the included miner',
    summary: 'Solo or pool mining with your processor. Nothing to download.',
    body: (
      <>
        <p>GlobalBoost uses yescrypt, which works well on ordinary processors. The optimized miner is included with the wallet, so there is nothing to download or install. It picks the fastest code for your processor by itself and checks its own results against the wallet's before it mines.</p>
        <h2>Solo or pool</h2>
        <ul>
          <li><strong>Solo</strong>: your node builds blocks and you keep the whole reward of every block you find. With a small share of the network it can take a long time to find one, and luck decides when. The built-in node does solo mining itself.</li>
          <li><strong>Pool</strong>: many miners share the work and the rewards. Payouts are smaller but steadier. The wallet runs the included bsty-miner for this; you enter the pool details from the pool's website.</li>
        </ul>
        <h2>Start mining</h2>
        <ol>
          <li>Open <em>Miner</em> in the menu on the left.</li>
          <li>Choose how many processor threads to use. <em>Run bench sweep</em> under <em>Performance tuning</em> finds the fastest number for your processor (see below); fewer threads keep the computer responsive and cooler.</li>
          <li>For solo mining, choose where rewards go: a new address in your wallet, an address already in it, or any other BSTY address (for example one on a hardware wallet). Then select <em>Start solo mining</em>.</li>
          <li>For pool mining, enter the pool address and your user name. <em>Use an address from this wallet</em> fills in an address so the pool pays into your wallet. Then select <em>Start pool mining</em>.</li>
        </ol>
        <p>Your wallet can stay locked while mining: making an address to mine to needs no password. Solo mining waits while the node is still downloading the blockchain, so the blocks you find count.</p>
        <h2>Performance tuning</h2>
        <p>Each mining thread needs a 2 MB scratchpad, and mining is fastest while all scratchpads fit in the processor's L3 cache. So the best number of threads depends on your processor, not only on how many threads it has.</p>
        <ul>
          <li><strong>Bench sweep</strong>: stop mining and select <em>Run bench sweep</em>. The miner tries thread counts and placements chosen from your processor's cores and caches for a few minutes, then recommends the fastest. <em>Use these settings</em> applies it.</li>
          <li><strong>Thread placement</strong>: <em>Physical cores first</em> (the default) is fastest on most processors. <em>SMT siblings first</em> uses fewer cores for the same threads. <em>Let the system decide</em> turns pinning off.</li>
          <li><strong>Huge pages</strong>: putting each scratchpad on one 2 MB memory page avoids slow address lookups. The status shows whether the miner got them; <em>Huge page setup</em> shows the steps for your computer (on Linux one command, on Windows the "Lock pages in memory" right).</li>
        </ul>
        <p>Placement, CPU list and huge pages apply to pool mining. Solo mining uses the node's built-in miner and only the thread count.</p>
        <h2>What the numbers mean</h2>
        <dl className="kv">
          <dt>Hashrate</dt><dd>How many tries per second your computer makes. More threads, more tries.</dd>
          <dt>Accepted shares</dt><dd>Pool mining: pieces of work the pool counted for you. The pool pays by these.</dd>
          <dt>Estimated per day</dt><dd>Your share of the network times the coins mined per day. Solo, it is a long-run average, not a promise.</dd>
          <dt>Blocks found</dt><dd>Solo mining: blocks your node found. Their reward can be spent after 100 confirmations.</dd>
        </dl>
        <h2>Good to know</h2>
        <ul>
          <li>Mining uses a lot of power and makes the computer warm. Use fewer threads on laptops.</li>
          <li>Windows Security flags CPU miners as "potentially unwanted apps". The included node and miner are built from GlobalBoost's open source code. If the node or pool mining does not start, allow them in Windows Security &gt; Protection history.</li>
          <li>Pool mining connects straight to the pool, not through Tor, so the pool sees your IP address.</li>
        </ul>
      </>
    ),
  },
  {
    id: 'node',
    title: 'Using the built-in node',
    summary: 'The node included with the wallet: what it does, disk space, privacy.',
    body: (
      <>
        <p>The wallet is self-contained: it includes its own GlobalBoost node and miner. You do not need to install GlobalBoost-Y or anything else.</p>
        <h2>What a node does</h2>
        <p>A node keeps a copy of the GlobalBoost blockchain and checks every block by the network's rules. Your wallet asks your own node about balances and sends payments through it, so no outside server learns your addresses or can show you wrong balances.</p>
        <h2>How it runs</h2>
        <ul>
          <li>The built-in node starts when the wallet opens and stops when it closes. While it starts, the top of the window shows <em>Starting node</em>.</li>
          <li>The first time, it downloads and checks the whole blockchain. That takes a while; the <em>Node</em> screen shows the progress. You can use the wallet meanwhile, and balances fill in as it catches up.</li>
          <li>It only makes outgoing connections, so there is no port to open on your router.</li>
          <li>With Tor on (<em>Settings &gt; Privacy</em>), all of its connections go through Tor and other nodes cannot see your IP address. After changing the Tor setting, restart the node from the <em>Node</em> screen.</li>
          <li>Starting the node never needs your wallet password.</li>
        </ul>
        <h2>Disk space</h2>
        <p>By default the node keeps about 2 GB of old blocks and deletes older ones after checking them (this is called pruning). It still checks the whole blockchain. Choose <em>Every block</em> on the <em>Node</em> screen if you want to restore an old wallet backup or import an old paper wallet with its history; the node then downloads the old blocks again.</p>
        <h2>If something goes wrong</h2>
        <ul>
          <li>The <em>Node</em> screen explains what happened and shows the node's log.</li>
          <li><em>Try again</em> starts it again. <em>Rebuild</em> repairs a damaged database by checking every block again; it downloads blocks again and takes a while.</li>
          <li>If the wallet closed unexpectedly, the node may still be running. The wallet takes it over the next time it opens.</li>
          <li>If the node is reported missing on Windows, Windows Security may have removed it because it can mine. Allow it in Windows Security &gt; Protection history, or reinstall the wallet.</li>
        </ul>
        <h2>Using your own node instead</h2>
        <p>If you already run GlobalBoost Core, or a node on a server, choose it in <em>Settings &gt; Connection</em>. The built-in node uses its own data folder and its own port, so both can be on the same computer.</p>
      </>
    ),
  },
  {
    id: 'boostr',
    title: 'Video rooms',
    summary: 'Call or meet people in a private room inside the wallet, by name or at a BSTY address.',
    body: (
      <>
        <p>The wallet has video rooms for calls with other GlobalBoost users. A room opens in its own wallet window, or in your web browser. No account is needed, and your wallet can stay locked.</p>
        <h2>Start a private room</h2>
        <ol>
          <li>Open <em>Meet on Boostr</em> in the menu on the left and select <em>Start a private room</em>.</li>
          <li>Read what the window says about the room, then select <em>Open in the wallet</em>.</li>
          <li>The room opens in its own window. You are its host: the room has a password and a lobby.</li>
          <li>Back in the wallet, invite people (see the next section).</li>
          <li>When someone arrives they wait in the lobby. Admit them from the room window.</li>
        </ol>
        <h2>Invite someone with a private note</h2>
        <p>This is the private way to invite someone who also has the wallet. The invitation is sealed for their wallet alone, and no server reads it.</p>
        <ol>
          <li>Ask them for their messaging key. It starts with <code>gbmsg1</code>. They find it under <em>Meet on Boostr &gt; Invitations &gt; Show my messaging key</em>. It is safe to share.</li>
          <li>With your room open, paste the key under <em>Invite someone with a private note</em>, type what you call them, and select <em>Make invitation</em>. The wallet asks for your password if it is locked.</li>
          <li>Send it one of two ways. <em>Copy sealed invitation</em> gives you text to send over any channel. <em>Send as a private note on the chain</em> fills in <em>Ordinals &gt; Inscribe</em>: add their Ordinals address, review the fee and sign there.</li>
        </ol>
        <p>For people without the wallet, <em>Copy invitation (link and password)</em> gives plain text. Anyone who has that text can ask to join, so send it over a channel you trust.</p>
        <h2>Join with an invitation</h2>
        <ol>
          <li>Open <em>Meet on Boostr</em> and go to <em>Invitations</em>.</li>
          <li>Paste the sealed invitation (it starts with <code>gbinvite:</code>) and select <em>Open invitation</em>. If it was sent on the chain, select <em>Look in my private notes</em> instead.</li>
          <li>Check who it says it is from. A private note does not prove its sender, so compare the key with the one you know for that person.</li>
          <li>Select <em>Join in the wallet</em>. The room and its password come from the invitation. Wait in the lobby until the host lets you in.</li>
        </ol>
        <h2>Knowing who is in the room</h2>
        <ul>
          <li>The host sees in the lobby whose invitation a waiting person shows, under the name the host gave them, whatever name they typed.</li>
          <li>Once connected, a green mark appears on the picture: <em>Invited: Alice</em> for the host, <em>Sent your invitation</em> for the guest. Your two wallets checked each other for this very connection. The room server cannot fake the mark, and nobody can sit between you unnoticed.</li>
          <li>People who joined with a plain link, or from a web browser, have no mark. Guests do not check each other.</li>
          <li>If the host's wallet finds that a connection shows a guest's invitation but is not theirs, it closes that connection and tells the host.</li>
        </ul>
        <h2>Tips and payments to join</h2>
        <ul>
          <li>When you make an invitation, <em>Let them send me a private tip</em> adds a new receive address of your wallet to it. <em>Ask for a payment to join</em> adds an amount too.</li>
          <li>The address is made for that one invitation and travels only inside it. The room server never sees it.</li>
          <li>The invited person sees what you ask and pays from the normal <em>Send</em> screen. In the room, the coins button asks their wallet to show the tip question. The room itself cannot pay.</li>
          <li><em>Check payments</em> shows what has arrived for each invitation. You decide whom to admit: nothing enforces the payment.</li>
          <li>A payment is an ordinary transaction and is visible on the chain like any other.</li>
        </ul>
        <h2>Keeping a chat message</h2>
        <p>Point at a message in the room chat and select the pin, <em>Keep as a private note</em>. The wallet shows the text and asks. <em>Open Inscribe</em> then fills in a private note that only your wallet can open. Inscribing costs a network fee and cannot be undone, so you review and sign it yourself.</p>
        <h2>Join a room</h2>
        <ol>
          <li>Under <em>Join a room</em>, type the room name or paste the link you were sent.</li>
          <li>If the invitation has a room password, paste it into <em>Room password</em>.</li>
          <li>Select <em>Join room</em>, then <em>Open in the wallet</em>. If the room has a lobby, wait until the host lets you in.</li>
        </ol>
        <p>Room names use letters, numbers, dashes and underscores. Spaces and other symbols become dashes, so <code>Team sync!</code> becomes <code>Team-sync</code>. Capital letters count: <code>Team-Sync</code> and <code>team-sync</code> are different rooms.</p>
        <h2>Rooms at an address</h2>
        <p>Every BSTY address can be a meeting place. The address itself is the room name. You will find <em>Meet on Boostr</em> buttons on <em>Receive</em> (your new address), on <em>Send</em> (the address you are paying) and in <em>History</em> (the address of a transaction).</p>
        <p>A good use: before a large payment, call the address you are paying and read it back to each other. Malware that swaps copied addresses cannot fake the person on the call.</p>
        <p>Addresses that start with gb1 always use small letters in the room name, however they were pasted, so everyone reaches the same room. Addresses that start with Y, X or y keep their capital letters exactly.</p>
        <p>Addresses are public, so anyone who knows the address can ask to join its room, and the room server sees the address. For private conversations, use a private room.</p>
        <h2>No recording</h2>
        <ul>
          <li>The room inside the wallet cannot record. There is no record button, no snapshot, no keyboard shortcut for it, and the recording function of the system is switched off in that window.</li>
          <li>If someone joins with different room software that can record, and starts recording, the room tells you so.</li>
          <li>Nothing can stop a person from filming their own screen with a phone or other software. That is true of every video call.</li>
        </ul>
        <h2>What the others and the room server can see</h2>
        <ul>
          <li>Sound and picture go straight between the computers of the people in the room. They do not pass through a server.</li>
          <li>The room server introduces you to each other and keeps the lobby and the password. It sees the room name, the name you show and the address you connect from. It also carries the whiteboard, polls and the names of shared files. Chat and the files themselves go straight between the people in the room.</li>
          <li>Invitations sent as private notes, and the payment addresses inside them, are never seen by the room server.</li>
          <li>In a direct call, the people in the room can see your IP address. That is how direct calls work.</li>
          <li>With Tor on, the connection to the room server goes through Tor, and calls go through relays only, so the others do not see your IP address. This is slower, and the room server has to offer a relay. You can choose direct calls instead in <em>Settings &gt; Video rooms</em>.</li>
          <li>Your keys, balance and wallet are never shared. The room window cannot sign or send anything. It can only ask the wallet to show you a question.</li>
        </ul>
        <h2>In your web browser instead</h2>
        <p>Every room can also open in your web browser. Choose <em>In my web browser</em> before the room opens. The wallet does this by itself on computers where calls cannot run inside it, which is common on Linux, and it tells you why.</p>
        <ul>
          <li>The browser asks you to turn on your microphone and audio before it lets you in.</li>
          <li>The browser connects directly. It does not use the wallet's Tor setting.</li>
          <li>A room started in the browser has no password and no lobby: anyone with the link can come in.</li>
          <li>Close the browser tab to leave the room.</li>
        </ul>
        <h2>Your own room server</h2>
        <p>The room server is ordinary software that anyone can run. Its address is in <em>Settings &gt; Video rooms</em>, where <em>Save and check this server</em> asks a server whether it is the private-rooms build without recording. Rooms on other servers open in your web browser. The file <code>docs/VIDEO_ROOMS.md</code> in the wallet's source code explains how to run one.</p>
        <p>To hide the Meet screen and buttons, or to skip the explanation before each room, open <em>Settings &gt; Video rooms</em>.</p>
      </>
    ),
  },
  {
    id: 'accessibility',
    title: 'Reading comfort and keyboard',
    summary: 'Text size, contrast, themes and shortcuts.',
    body: (
      <>
        <ul>
          <li>Make text larger or smaller with the <strong>A+</strong> and <strong>A-</strong> buttons at the top, or <K>Ctrl</K> + <K>+</K> and <K>Ctrl</K> + <K>-</K>.</li>
          <li>Switch between dark and light mode with the button at the top right.</li>
          <li><em>Settings &gt; Appearance and reading</em> has interface zoom, maximum contrast and reduced motion.</li>
        </ul>
        <h2>Keyboard</h2>
        <dl className="kv">
          <dt><K>Tab</K></dt><dd>Move to the next control. Every control shows a thick yellow (dark mode) or blue (light mode) outline.</dd>
          <dt><K>Ctrl</K> + <K>1</K> to <K>9</K></dt><dd>Overview, Send, Receive, Coins, History, Transaction editor, Ordinals, Paper wallet, AI Studio.</dd>
          <dt><K>Esc</K></dt><dd>Close a dialog.</dd>
          <dt>Arrow keys</dt><dd>Move between tabs.</dd>
        </dl>
        <p>Screen readers: pages announce their title, status changes are announced politely, and addresses are read as one string even though they are shown in groups.</p>
      </>
    ),
  },
  {
    id: 'security',
    title: 'Backups and security',
    summary: 'What to back up and how to stay safe.',
    body: (
      <>
        <ul>
          <li><strong>Back up</strong> after creating a wallet and every few months: <em>Wallets &gt; Back up wallet</em>. Keep copies in two places.</li>
          <li><strong>Password</strong>: write it down. Nobody can recover it for you.</li>
          <li><strong>Multisig</strong>: also back up the set-up file.</li>
          <li>Nobody from GlobalBoost will ever ask for your password, private keys or backup file.</li>
          <li>Install updates only from the downloads linked on globalboost.ai.</li>
        </ul>
      </>
    ),
  },
];
