//! Which bundled file a request of the room window gets.
//!
//! The room window loads `gbroom://localhost/join?room=...` and then asks for scripts,
//! styles, images, sounds and translation files with paths such as `/js/client.js`. The
//! files are the `public/` folder of `vendor/mirotalk`, embedded in the app at build time
//! (see `src-tauri/build.rs`, which leaves out what only the server's web pages use).
//! Nothing is read from disk and nothing is fetched: a path either names an embedded file
//! or gets "not found".

/// Top-level folders of `public/` the room page may load from.
pub const FOLDERS: &[&str] = &["js", "css", "images", "sounds", "lang", "svg", "vendor"];

/// The room page itself, for `/join`, `/join/` and `/join/<room>`.
pub const ROOM_PAGE: &str = "views/client.html";

/// The embedded file (relative to `public/`) for a request path, or `None`.
///
/// Paths are matched literally: no `..`, no empty segments, no backslashes, no percent
/// escapes, and only characters that occur in the bundled file names.
pub fn resolve(path: &str) -> Option<String> {
    let path = path.split(['?', '#']).next().unwrap_or("");
    if path == "/join" || path.starts_with("/join/") {
        return Some(ROOM_PAGE.to_string());
    }
    let rel = path.strip_prefix('/')?;
    if rel.is_empty() || rel.len() > 300 {
        return None;
    }
    let ok_char = |b: u8| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-' | b'/' | b'@');
    if !rel.bytes().all(ok_char) {
        return None;
    }
    let mut segments = rel.split('/');
    let first = segments.next()?;
    if !FOLDERS.contains(&first) {
        return None;
    }
    let mut count = 0;
    for segment in segments {
        if segment.is_empty() || segment.starts_with('.') {
            return None;
        }
        count += 1;
    }
    (count > 0).then(|| rel.to_string())
}

/// The room page as the app serves it.
///
/// The room server rewrites this page before sending it to a browser: it fills in link
/// previews and keeps or drops optional sections. Inside the app there is no server in
/// between, so the same is done here: the sections for the installable web app and the
/// seasonal snow are dropped (their files are not embedded) and the link-preview
/// placeholders are emptied.
pub fn room_page_html(raw: &str) -> String {
    let mut html = raw.to_string();
    for (start, end) in [("<!-- PWA_START -->", "<!-- PWA_END -->"), ("<!-- SNOW_START -->", "<!-- SNOW_END -->")] {
        while let Some(a) = html.find(start) {
            match html[a..].find(end) {
                Some(len) => html.replace_range(a..a + len + end.len(), ""),
                None => break,
            }
        }
    }
    // {{OG_TITLE}} and similar: only ASCII capitals and underscores between the braces.
    let mut out = String::with_capacity(html.len());
    let mut rest = html.as_str();
    while let Some(a) = rest.find("{{") {
        out.push_str(&rest[..a]);
        let after = &rest[a + 2..];
        match after.find("}}") {
            Some(b) if b > 0 && b <= 40 && after[..b].bytes().all(|c| c.is_ascii_uppercase() || c == b'_') => {
                rest = &after[b + 2..];
            }
            _ => {
                out.push_str("{{");
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

/// Content type by file extension. Unknown types are served as bytes (with `nosniff`).
pub fn content_type(file: &str) -> &'static str {
    match file.rsplit('.').next().unwrap_or("").to_ascii_lowercase().as_str() {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "wasm" => "application/wasm",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "ttf" => "font/ttf",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "txt" | "md" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

/// Whether a file under `public/` is embedded in the app. Left out: the server's own web
/// pages (landing page, log-in, room list), their images and sponsor logos, and the files
/// of the installable web app. The room page needs none of them.
pub fn is_bundled(rel: &str) -> bool {
    if rel == ROOM_PAGE {
        return true;
    }
    let Some(first) = rel.split('/').next() else { return false };
    if !FOLDERS.contains(&first) {
        return false; // views/ (other pages), sponsors/, advertisers/, sw.js
    }
    const SERVER_PAGES_ONLY: &[&str] = &[
        "js/landing.js",
        "js/landingEffects.js",
        "js/login.js",
        "js/activeRooms.js",
        "js/customizeRoom.js",
        "js/waitingRoom.js",
        "js/testStunTurn.js",
        "js/widget.js",
        "js/iframe.js",
        "js/appSwitcher.js",
        "js/snow.js",
        "js/pwa.js",
        "css/landing.css",
        "css/activeRooms.css",
        "css/customizeRoom.css",
        "css/gbPages.css",
        "images/mirotalk-github.gif",
        "images/mirotalk-header.gif",
        "images/mirotalk-header.png",
        "images/header.png",
        "images/preview.png",
        "images/illustration-section-01.svg",
        "images/illustration-section-02.svg",
        "images/bg.svg",
        "images/stun-turn.png",
        "images/webrtc.png",
        "images/browsers.png",
        "images/self-hosting.png",
        "images/nginx.png",
        "images/admin.png",
        "images/mirotalk-mc.png",
        "images/mirotalk-railway-qr.png",
        "vendor/MANIFEST.json",
        "vendor/scrollreveal/scrollreveal.min.js",
        "vendor/animejs/anime.min.js",
        "vendor/qrcodejs/qrcode.min.js",
    ];
    if SERVER_PAGES_ONLY.contains(&rel) || rel.starts_with("images/pwa/") || rel.ends_with(".md") {
        return false;
    }
    // Fonts of the server's other pages.
    !(rel.starts_with("vendor/fonts/") && !rel.contains("atkinson-hyperlegible"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_join_route_is_the_room_page() {
        for p in ["/join", "/join/", "/join/Team-Sync", "/join?room=a&name=b", "/join/x?y=1#z"] {
            assert_eq!(resolve(p).as_deref(), Some(ROOM_PAGE), "{p}");
        }
    }

    #[test]
    fn files_resolve_only_inside_the_known_folders() {
        assert_eq!(resolve("/js/client.js").as_deref(), Some("js/client.js"));
        assert_eq!(
            resolve("/vendor/pickr/themes/nano.min.css?v=1").as_deref(),
            Some("vendor/pickr/themes/nano.min.css")
        );
        assert_eq!(resolve("/images/avatars/avatar_01.png").as_deref(), Some("images/avatars/avatar_01.png"));
        for bad in [
            "",
            "/",
            "/js",
            "/js/",
            "js/client.js",
            "/views/landing.html",
            "/views/client.html",
            "/sw.js",
            "/manifest.webmanifest",
            "/socket.io/socket.io.js",
            "/api/v1/stats",
            "/brand",
            "/js/../views/login.html",
            "/js/..%2f..%2fetc/passwd",
            "/js/%2e%2e/x",
            "/js//client.js",
            "/js/.hidden",
            "/js\\client.js",
            "/js/client.js\0",
            "/js/a b.js",
            "//evil.example/js/x.js",
        ] {
            assert_eq!(resolve(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn the_room_page_is_prepared_like_the_server_would() {
        let raw = "<head>\n<!-- PWA_START -->\n<link rel=\"manifest\" href=\"/manifest.webmanifest\" />\n<script defer src=\"../js/pwa.js\"></script>\n<!-- PWA_END -->\n<meta property=\"og:title\" content=\"{{OG_TITLE}}\" />\n<!-- SNOW_START --><script src=\"../js/snow.js\"></script><!-- SNOW_END -->\n<p>{{ not a placeholder }} {{lower}}</p></head>";
        let html = room_page_html(raw);
        assert!(!html.contains("manifest.webmanifest") && !html.contains("pwa.js") && !html.contains("snow.js"));
        assert!(html.contains("content=\"\""));
        assert!(html.contains("{{ not a placeholder }} {{lower}}"));
        assert_eq!(room_page_html("plain"), "plain");
        assert_eq!(room_page_html("<!-- PWA_START --> never closed"), "<!-- PWA_START --> never closed");
    }

    #[test]
    fn content_types() {
        assert_eq!(content_type("views/client.html"), "text/html; charset=utf-8");
        assert_eq!(content_type("js/rnnoise.wasm"), "application/wasm");
        assert_eq!(content_type("vendor/fontawesome/webfonts/fa-solid-900.woff2"), "font/woff2");
        assert_eq!(content_type("sounds/alert.MP3"), "audio/mpeg");
        assert_eq!(content_type("js/unknown.bin"), "application/octet-stream");
    }

    #[test]
    fn bundles_the_room_page_and_leaves_server_pages_out() {
        for yes in [
            ROOM_PAGE,
            "js/client.js",
            "js/gbBridge.js",
            "css/client.css",
            "lang/de.json",
            "sounds/alert.mp3",
            "vendor/socket.io/socket.io.min.js",
            "vendor/fonts/atkinson-hyperlegible.css",
            "images/globalboost-icon.png",
            "images/avatars/avatar_01.png",
        ] {
            assert!(is_bundled(yes), "{yes}");
        }
        for no in [
            "views/landing.html",
            "views/login.html",
            "sponsors/Hetzner.png",
            "sw.js",
            "js/landing.js",
            "js/pwa.js",
            "images/mirotalk-github.gif",
            "images/pwa/icon-512.png",
            "vendor/MANIFEST.json",
            "vendor/fonts/lato.css",
            "vendor/fonts/montserrat.css",
            "css/gbPages.css",
            "images/room-background/README.md",
        ] {
            assert!(!is_bundled(no), "{no}");
        }
    }
}
