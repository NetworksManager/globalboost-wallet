## What is new in 0.2.1

**Sell and buy on the Ordpool marketplace, without a console**

- **Ordinals > List for sale**: choose *List for sale* on one of your inscriptions and the
  wallet gives you a link to the marketplace's sell page with the inscription filled in.
  Paste back what the marketplace shows, check the inscription, the price and the address
  that gets paid, then sign and copy the offer. Your keys stay in your wallet.
- **Ordinals > Buy**: paste the marketplace's purchase, check the inscription, the price, the
  fee and which of your addresses pay, then sign. You pay when you choose *Broadcast* on the
  marketplace.
- A signed offer stays valid until you move the inscription to another output. Delisting it on
  the website does not cancel it.

**See more kinds of inscription**

- PDF, audio and video open in the sealed viewer, and other file types can be saved as a copy.
- HTML pages built from other inscriptions now show their pictures and videos, and pages
  without a background are shown on white.

**Pictures and videos that fit**

- Large pictures and short videos are resized when you choose them for an inscription. You see
  the result first and can change it.
- Paper wallets can carry your own picture.

**Smaller changes**

- The transaction editor reads whole `walletprocesspsbt` commands and takes marketplace
  transactions to the right screen.
- A very high fee rate (over 200 boost/vB) is now a caution and no longer blocks sending or
  buying. Check the fee before you sign.
- Release builds now stop if the app does not carry the newest screens.

The 0.2.0 installers were made before these features and do not have them.

## Download

| System | File |
|---|---|
| Windows 10 and 11 (64-bit) | `*-setup.exe` (recommended) | <!-- if: *-setup.exe -->
| Windows, as an MSI package | `*.msi` | <!-- if: *.msi -->
| macOS (Apple silicon and Intel) | `*.dmg` | <!-- if: *.dmg -->
| Ubuntu, Debian, Linux Mint | `*.deb` | <!-- if: *.deb -->
| Fedora, openSUSE | `*.rpm` | <!-- if: *.rpm -->
| Any other Linux | `*.AppImage` | <!-- if: *.AppImage -->

Linux packages need Ubuntu 24.04, Debian 13, Fedora 40 or newer. <!-- if: *.deb *.rpm *.AppImage -->
There is no Windows version in this release. <!-- unless: *.exe *.msi -->
There is no macOS version in this release. <!-- unless: *.dmg -->
There is no Linux version in this release. <!-- unless: *.deb *.rpm *.AppImage -->

## Check your download

This is wallet software, so confirm the file is exactly the one GitHub built before you run it.
Compare its SHA-256 with the line in `SHA256SUMS.txt`:

- Windows (PowerShell): `Get-FileHash .\<file>` <!-- if: *.exe *.msi -->
- macOS: `shasum -a 256 <file>` <!-- if: *.dmg -->
- Linux: `sha256sum -c SHA256SUMS.txt --ignore-missing` <!-- if: *.deb *.rpm *.AppImage -->

## First launch

Unless this release says it is signed, the installers are not code signed yet:

- **Windows** may show "Windows protected your PC". Choose **More info**, then **Run anyway**. <!-- if: *.exe *.msi -->
- **macOS** may say the app cannot be checked for malicious software. Open <!-- if: *.dmg -->
  **System Settings > Privacy & Security** and choose **Open Anyway** next to GlobalBoost Wallet. <!-- if: *.dmg -->

## Everything included

The wallet is self-contained. It includes its own GlobalBoost node (`globalboostd`, from
GlobalBoost Core {core}) and the optimized miner (`bsty-miner`). The maintainers build both on
their own computers. GitHub checks each against a recorded SHA-256, packs them into the
installers and never runs them. On first launch, choose **Built-in node** and the wallet starts
it by itself; the first download of the blockchain takes a while. You can still use GlobalBoost
Core you run yourself.

**Windows:** Windows Security flags CPU miners as "potentially unwanted apps". If the node or <!-- if: *.exe *.msi -->
pool mining does not start, allow them in **Windows Security > Protection history**. <!-- if: *.exe *.msi -->
