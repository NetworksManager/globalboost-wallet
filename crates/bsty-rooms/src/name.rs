//! Room names.
//!
//! A room is `<server>/join/<name>`. Names use only letters, digits, `-` and `_`, so a name
//! can never change the link it is put into. The same rule is used for the rooms opened in
//! the browser (`src-tauri/src/commands/boostr.rs`) and by the UI (`src/lib/boostr.ts`).

pub const MAX_ROOM_LEN: usize = 80;

/// 1 to 80 of `A-Z a-z 0-9 - _`. Every BSTY address fits.
pub fn is_clean(room: &str) -> bool {
    !room.is_empty()
        && room.len() <= MAX_ROOM_LEN
        && room.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

// No 0/o, 1/l/i: easy to read aloud and to type.
const ALPHABET: &[u8; 31] = b"abcdefghjkmnpqrstuvwxyz23456789";
const PRIVATE_LEN: usize = 22;

/// A private room name such as `gb-k3v9q2m7xatpw4n8c2hs5d` (about 109 bits of randomness).
///
/// The name is the first thing that keeps strangers out of a room: whoever has it can
/// knock. Private rooms add a lobby and a password on top (see `launch`).
pub fn random_private() -> String {
    let mut out = String::with_capacity(3 + PRIVATE_LEN);
    out.push_str("gb-");
    let mut buf = [0u8; 64];
    while out.len() < 3 + PRIVATE_LEN {
        crate::random(&mut buf);
        for b in buf {
            // Skip values that would make some letters more likely than others (248 = 8 * 31).
            if b < 248 && out.len() < 3 + PRIVATE_LEN {
                out.push(ALPHABET[(b % 31) as usize] as char);
            }
        }
    }
    out
}

/// A room password for a private room: 20 characters of the same alphabet (about 99 bits).
/// It is never typed by anyone: it travels inside invitations.
pub fn random_password() -> String {
    let mut out = String::with_capacity(20);
    let mut buf = [0u8; 64];
    while out.len() < 20 {
        crate::random(&mut buf);
        for b in buf {
            if b < 248 && out.len() < 20 {
                out.push(ALPHABET[(b % 31) as usize] as char);
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clean_names() {
        for ok in ["a", "Team-Sync", "team_sync", "gb1qw508d6qejxtdg4y5r3zarvary0c5xw7k2j3wsu", &"a".repeat(80)] {
            assert!(is_clean(ok), "{ok}");
        }
        for bad in [
            "",
            "a/b",
            "a.b",
            "..",
            "a?b=c",
            "a#b",
            "a%2Fb",
            "a b",
            "a\nb",
            "é",
            "@evil.example",
            "a\\b",
            &"a".repeat(81),
        ] {
            assert!(!is_clean(bad), "{bad:?}");
        }
    }

    #[test]
    fn private_names_are_clean_long_and_different() {
        let a = random_private();
        let b = random_private();
        assert!(a.starts_with("gb-") && a.len() == 25, "{a}");
        assert!(is_clean(&a));
        assert_ne!(a, b);
        assert!(a[3..].bytes().all(|c| ALPHABET.contains(&c)));
        let p = random_password();
        assert_eq!(p.len(), 20);
        assert!(is_clean(&p));
        assert_ne!(p, random_password());
    }
}
