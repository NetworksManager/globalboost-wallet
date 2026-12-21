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
