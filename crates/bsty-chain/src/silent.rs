//! Silent payment ("stealth") addresses, BIP-352. Planned, not yet supported.
//!
//! A silent payment address (`sp1...`, `tsp1...` on test networks) lets a receiver
//! publish one address while every payment lands on a fresh, unlinkable Taproot output.
//!
//! Why the wallet cannot pay or receive them yet, and what it needs:
//!
//! * **Paying** needs an ECDH with the sum of the private keys of the inputs being spent.
//!   Those keys live in GlobalBoost Core and never leave it, and Core 25.1 has no RPC for
//!   that computation. It needs Core-side support (upstream Bitcoin Core work on BIP-352
//!   sending), after which the wallet only has to pass the recipient's scan and spend keys.
//! * **Receiving** needs the scan key in the app (it is not a spending key) and a scan of
//!   every block's Taproot outputs against their inputs' public keys (`getblock` with
//!   verbosity 3 gives the prevouts), and spending a found output needs Core to sign with
//!   a tweaked key. The scan is planned; spending again needs Core support.
//! * GlobalBoost needs its own human-readable part so a Bitcoin silent payment address is
//!   never paid on the BSTY chain by mistake. Choosing it is a protocol decision for the
//!   GlobalBoost developers.
//!
//! Until then, the wallet recognizes these addresses and says so plainly, instead of
//! reporting a generic "invalid address".

/// True for text that is shaped like a BIP-352 silent payment address (`sp1`/`tsp1` and
/// a long bech32m body), on any network.
pub fn looks_like_silent_payment(s: &str) -> bool {
    let s = s.trim().to_ascii_lowercase();
    let body = match s.strip_prefix("sp1").or_else(|| s.strip_prefix("tsp1")) {
        Some(b) => b,
        None => return false,
    };
    const CHARSET: &str = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
    body.len() >= 100 && body.chars().all(|c| CHARSET.contains(c))
}

pub const UNSUPPORTED: &str = "This is a silent payment (stealth) address. GlobalBoost Wallet cannot pay those yet: \
it needs GlobalBoost Core support so your keys never have to leave the node. Ask the receiver for a regular address.";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_silent_payment_addresses() {
        // shaped like a BIP-352 address: sp1, then a long bech32m body
        let a = "sp1qqgste7k9hx0qftg6qmwlkqtwuy6cycyavzmzj85c6qdfhjdpdjtdgqjuexzk6murw56suy3e0rd2cgqvycxttddwsvgxe2usfpxumr70xc9pkqwv";
        assert!(looks_like_silent_payment(a));
        assert!(looks_like_silent_payment(&a.to_ascii_uppercase()));
        assert!(looks_like_silent_payment(&format!("t{a}")));
        assert!(!looks_like_silent_payment("gb1qw508d6qejxtdg4y5r3zarvary0c5xw7k2j3wsu"));
        assert!(!looks_like_silent_payment("sp1qshort"));
    }
}
