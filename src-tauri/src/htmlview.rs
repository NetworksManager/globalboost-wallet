//! HTML inscriptions as the sealed viewer shows them.
//!
//! HTML inscriptions are often built from other inscriptions, and many name them by the
//! full address of an explorer (`https://ordpool.globalboost.ai/content/<id>`). The viewer
//! may not contact any website, so such a page would show empty boxes. The address is
//! shortened to `/content/<id>` instead, which this app answers from the configured
//! Ordinals server (over Tor when Tor is on). No other host is ever contacted, and only
//! what is shown changes: *Save a copy* keeps the original bytes.
//!
//! One small script of the wallet's own (`resources/htmlview/page.js`) is added to the
//! page. It runs in the same sandbox as the inscription and has no rights beyond it.

use bsty_ordinals::client::DEFAULT_ORDPOOL_URL;
use regex::bytes::Regex;
use std::borrow::Cow;
use std::sync::LazyLock;

pub const SCRIPT: &str = include_str!("../resources/htmlview/page.js");
pub const SCRIPT_PATH: &str = "/viewer/page.js";
const TAG: &[u8] = b"<script src=\"/viewer/page.js\"></script>";

/// GlobalBoost's ord explorer. Its inscriptions are the ones Ordpool serves.
const ORD_HOST: &str = "ordinals.globalboost.info";

/// Where an address can start: after a quote, `(` or `=`, plain or escaped as in JSON.
const BEFORE: &str = r#"((?:["'`(=]|&quot;|&#39;)\s*)"#;
const SLASH: &str = r"\\?/";

/// An inscription's content on any explorer: the id says exactly which content is meant.
static ANY_HOST: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(
        r"(?i){BEFORE}https?:{SLASH}{SLASH}[a-z0-9.\-]+(?::\d+)?({SLASH}content{SLASH}[0-9a-f]{{64}}i\d+)"
    ))
    .unwrap()
});

static HEAD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)<head(?:\s[^>]*)?>").unwrap());
static HTML: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)<html(?:\s[^>]*)?>").unwrap());
static DOCTYPE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i-u)^(?:\xEF\xBB\xBF)?\s*<!doctype[^>]*>").unwrap());

pub fn is_html(content_type: &str) -> bool {
    content_type.split(';').next().unwrap_or("").trim().eq_ignore_ascii_case("text/html")
}

/// The page to show for an HTML inscription. `server` is the configured Ordinals server.
pub fn page(body: Vec<u8>, server: &str) -> Vec<u8> {
    // UTF-16 text cannot be searched or extended byte by byte.
    if body.starts_with(&[0xFF, 0xFE]) || body.starts_with(&[0xFE, 0xFF]) {
        return body;
    }
    add_script(shorten(&body, server).as_ref())
}

fn shorten<'a>(body: &'a [u8], server: &str) -> Cow<'a, [u8]> {
    let out = ANY_HOST.replace_all(body, &b"${1}${2}"[..]);
    // On explorers of this chain also addresses a script completes ("…/content/" + id) and
    // ord's recursive endpoints.
    let hosts: Vec<String> = [server, DEFAULT_ORDPOOL_URL]
        .iter()
        .filter_map(|u| {
            let u = url::Url::parse(u).ok()?;
            Some(match u.port() {
                Some(p) => format!("{}:{p}", u.host_str()?),
                None => u.host_str()?.to_string(),
            })
        })
        .chain([ORD_HOST.to_string()])
        .map(|h| regex::escape(&h))
        .collect();
    let known =
        Regex::new(&format!(r"(?i){BEFORE}https?:{SLASH}{SLASH}(?:{})({SLASH}(?:content|r){SLASH})", hosts.join("|")));
    match known {
        Ok(known) => Cow::Owned(known.replace_all(&out, &b"${1}${2}"[..]).into_owned()),
        Err(_) => out,
    }
}

/// Put the wallet's script before the page's own, without moving the doctype (which would
/// change how the page is laid out).
fn add_script(body: &[u8]) -> Vec<u8> {
    let start = &body[..body.len().min(64 * 1024)];
    let at = [&HEAD, &HTML, &DOCTYPE]
        .iter()
        .find_map(|r| r.find(start).map(|m| m.end()))
        .unwrap_or(if body.starts_with(&[0xEF, 0xBB, 0xBF]) { 3 } else { 0 });
    [&body[..at], TAG, &body[at..]].concat()
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "6fb976ab49dcec017f1e201e84395983204ae1a7c2abf7ced0a85d692e442799i0";
    const SERVER: &str = "http://192.168.1.5:8080";

    fn shown(html: &str) -> String {
        String::from_utf8(shorten(html.as_bytes(), SERVER).into_owned()).unwrap()
    }

    #[test]
    fn explorer_addresses_become_local_ones() {
        let full = format!("https://ordpool.globalboost.ai/content/{ID}");
        let short = format!("/content/{ID}");
        for (before, after) in [
            (format!("<img src=\"{full}\">"), format!("<img src=\"{short}\">")),
            (format!("<video src='{full}'>"), format!("<video src='{short}'>")),
            (format!("<img src={full}>"), format!("<img src={short}>")),
            (format!("background:url({full})"), format!("background:url({short})")),
            (format!("{{\"image\": \"{full}\"}}"), format!("{{\"image\": \"{short}\"}}")),
            (format!("\"https:\\/\\/ordpool.globalboost.ai\\/content\\/{ID}\""), format!("\"\\/content\\/{ID}\"")),
            // Any explorer: the id names the content.
            (format!("<img src=\"https://example.org/content/{ID}\">"), format!("<img src=\"{short}\">")),
            ("fetch('https://ordpool.globalboost.ai/content/' + id)".into(), "fetch('/content/' + id)".into()),
            ("fetch(`https://ordinals.globalboost.info/r/blockheight`)".into(), "fetch(`/r/blockheight`)".into()),
            ("fetch(\"http://192.168.1.5:8080/r/blockheight\")".into(), "fetch(\"/r/blockheight\")".into()),
        ] {
            assert_eq!(shown(&before), after);
        }
    }

    #[test]
    fn other_addresses_and_visible_text_stay() {
        for text in [
            "<img src=\"https://example.org/photo.png\">".to_string(),
            "<script src=\"https://example.org/r/evil.js\"></script>".to_string(),
            "<img src=\"https://ordpool.globalboost.ai.example.org/content/x\">".to_string(),
            "<a href=\"https://ordpool.globalboost.ai/market\">".to_string(),
            format!("<p>See https://ordpool.globalboost.ai/content/{ID} for more.</p>"),
        ] {
            assert_eq!(shown(&text), text);
        }
    }

    #[test]
    fn the_script_goes_first_and_keeps_the_doctype() {
        let tag = std::str::from_utf8(TAG).unwrap();
        for (before, after) in [
            (
                "<!doctype html><html><head lang=en><meta charset=utf-8>",
                "<!doctype html><html><head lang=en>|<meta charset=utf-8>",
            ),
            (
                "<!DOCTYPE html>\n<html lang=\"en\"><body><header>x",
                "<!DOCTYPE html>\n<html lang=\"en\">|<body><header>x",
            ),
            ("\u{feff}<!doctype html><p>hi", "\u{feff}<!doctype html>|<p>hi"),
            ("<header>hi</header>", "|<header>hi</header>"),
            ("\u{feff}<p>hi", "\u{feff}|<p>hi"),
        ] {
            assert_eq!(String::from_utf8(add_script(before.as_bytes())).unwrap(), after.replace('|', tag));
        }
        assert_eq!(page(vec![0xFF, 0xFE, b'<', 0], SERVER), vec![0xFF, 0xFE, b'<', 0]);
    }

    #[test]
    fn knows_html() {
        for ct in ["text/html", "text/html;charset=utf-8", "Text/HTML ; charset=UTF-8"] {
            assert!(is_html(ct), "{ct}");
        }
        assert!(!is_html("text/plain") && !is_html("image/svg+xml"));
        assert!(TAG.windows(SCRIPT_PATH.len()).any(|w| w == SCRIPT_PATH.as_bytes()));
    }
}
