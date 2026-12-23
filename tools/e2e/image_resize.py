"""Pictures in the wallet, in a real browser: paper wallet art and inscriptions.

npm run build:mock && npx vite preview --port 4173 &
python3 tools/e2e/image_resize.py      # exits non-zero when a check fails

The page gets the content security policy of the real app (src-tauri/tauri.conf.json), so a
picture that only works without it fails here too. The test pictures are made in the browser.
"""
import asyncio, base64, json, os, re, struct
from playwright.async_api import async_playwright
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "../..")
URL = os.environ.get("GBW_URL", "http://127.0.0.1:4173/")
CHROME = os.environ.get("CHROME")
CSP = "; ".join(f"{k} {v}" for k, v in json.load(open(os.path.join(ROOT, "src-tauri/tauri.conf.json")))["app"]["security"]["csp"].items())
LIMIT = 390_000
MAKE = """async ([w, h, type, look]) => {
  const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d');
  if (look !== 'clear') { const g = x.createLinearGradient(0, 0, w, h); g.addColorStop(0, '#f60'); g.addColorStop(1, '#06f'); x.fillStyle = g; x.fillRect(0, 0, w, h); }
  // Detail, so that it takes as many bytes as a photo does.
  if (look !== 'flat') for (let i = 0; i < 60000; i++) { x.fillStyle = `hsl(${(i * 47) % 360} 70% ${20 + (i * 13) % 60}%)`; x.fillRect((i * 7919) % w, (i * 104729) % h, w / 160, h / 160); }
  return c.toDataURL(type, 0.95).split(',')[1];
}"""
failed = 0
def check(name, ok, detail=""):
    global failed
    failed += not ok
    print(("ok    " if ok else "FAIL  ") + name + (f"  ({detail})" if detail else ""))

def rotated(jpeg):
    """The same JPEG as a phone held upright writes it: stored sideways, with a note to turn it."""
    tiff = b"MM\0*\0\0\0\x08" + struct.pack(">HHHIHHI", 1, 0x0112, 3, 1, 6, 0, 0)
    exif = b"Exif\0\0" + tiff
    return jpeg[:2] + b"\xff\xe1" + struct.pack(">H", len(exif) + 2) + exif + jpeg[2:]

def animated(png):
    """The same PNG, announced as an animation (APNG)."""
    return png[:33] + b"\0\0\0\x08acTL" + bytes(12) + png[33:]

async def main():
    async with async_playwright() as p:
        b = await (p.chromium.launch(executable_path=CHROME) if CHROME else p.chromium.launch())
        page = await (await b.new_context(viewport={"width": 1440, "height": 960})).new_page()
        errors, outside = [], []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("request", lambda r: outside.append(r.url[:80]) if not r.url.startswith((URL, "data:", "blob:")) else None)
        async def with_policy(route):
            r = await route.fetch()
            await route.fulfill(response=r, headers={**r.headers, "content-security-policy": CSP})
        await page.route(URL, with_policy)
        await page.goto(URL); await page.wait_for_timeout(1500)
        async def make(w, h, type="image/jpeg", look="photo"): return base64.b64decode(await page.evaluate(MAKE, [w, h, type, look]))
        async def go(name): await page.locator("nav.nav").get_by_role("button", name=re.compile("^" + name)).first.click()

        photo = await make(4032, 3024)
        # Paper wallet art
        await go("Paper wallet")
        await page.get_by_role("tab", name="Print wallets").click()
        await page.get_by_role("button", name="Generate").click()
        await page.get_by_role("heading", name="Preview").wait_for()
        async def settled():
            await page.wait_for_timeout(100)
            for _ in range(600):
                if not await page.locator("#pw-art").is_disabled(): break
                await page.wait_for_timeout(50)
            await page.wait_for_timeout(100)
        async def art(name, mime, data):
            await page.locator('input[type=file][accept="image/*"]').set_input_files({"name": name, "mimeType": mime, "buffer": data})
            await settled()
            return await page.evaluate("""() => { const all = [...document.querySelectorAll('.print-sheet .mid img')]; const i = all[0];
              return { n: all.length, same: new Set(all.map((x) => x.src)).size === 1, w: i.naturalWidth, h: i.naturalHeight, type: i.src.slice(0, 15), kb: Math.round(i.src.length * .75 / 1024) }; }""")
        async def art_check(name, got, w, h, type):
            check(f"paper wallet: {name}", (got["w"], got["h"]) == (w, h) and got["type"].startswith(f"data:image/{type}"[:15]) and got["n"] == 3 and got["same"], f"{got['w']}x{got['h']} {got['type']} {got['kb']} KB")
        await art_check(f"12 megapixel photo ({len(photo) // 1024} KB)", await art("p.jpg", "image/jpeg", photo), 1800, 1350, "jpeg")
        await art_check("photo taken upright", await art("r.jpg", "image/jpeg", rotated(photo)), 1350, 1800, "jpeg")
        await art_check("108 megapixel picture", await art("h.jpg", "image/jpeg", await make(12000, 9000, "image/jpeg", "flat")), 1800, 1350, "jpeg")
        await art_check("transparent picture", await art("t.png", "image/png", await make(3000, 2000, "image/png", "clear")), 1800, 1200, "png")
        await art_check("24 pixel art", await art("s.png", "image/png", await make(24, 24, "image/png", "flat")), 24, 24, "png")
        await art_check("SVG", await art("v.svg", "image/svg+xml", b'<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><circle cx="99" cy="99" r="80"/></svg>'), 400, 300, "png")
        got = await art("n.txt", "text/plain", b"hello")
        check("paper wallet: a text file is refused and the art stays", got["w"] == 400 and await page.get_by_role("alert").filter(has_text="not a picture").count() == 1)
        got = await art("broken.jpg", "image/jpeg", b"not really")
        check("paper wallet: a damaged file is explained", await page.get_by_role("alert").filter(has_text="could not be opened").count() == 1)
        await page.evaluate("""(b64) => { const d = new DataTransfer(); d.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], 'p.jpg', { type: 'image/jpeg' })); document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })); }""", base64.b64encode(photo).decode())
        await settled()
        check("paper wallet: a pasted photo", await page.locator(".print-sheet img.art").first.evaluate("(i) => i.naturalWidth") == 1800)

        # Inscriptions
        await go("Ordinals")
        await page.get_by_role("tab", name="Inscribe").click()
        await page.get_by_role("radio", name="Image or file").click()
        async def inscribe(name, mime, data):
            await page.locator('input[type=file]').set_input_files({"name": name, "mimeType": mime, "buffer": data})
            await page.wait_for_timeout(100)
            await page.locator(".row strong", has_text=re.compile("^" + re.escape(name) + "$")).wait_for(timeout=30000)
            size = await page.locator("section.card", has=page.get_by_label("Content type")).locator(".row .muted").first.inner_text()
            return {"type": await page.get_by_label("Content type").input_value(), "size": size, "smaller": await page.get_by_text("This picture was made smaller").count() == 1,
                    "original": await page.get_by_role("radio", name="Original").count() == 1, "too_big": await page.get_by_text("one inscription holds at most").count(),
                    "bytes": await page.locator(".ins-thumb img").evaluate("(i) => i.src.startsWith('data:') ? Math.floor((i.src.length - i.src.indexOf(',') - 1) * 3 / 4) : null") if mime.startswith("image/") else None}
        got = await inscribe("p.jpg", "image/jpeg", photo)
        check("inscribe: a 12 megapixel photo fits", got["smaller"] and not got["original"] and got["bytes"] <= LIMIT and got["type"] == "image/jpeg", json.dumps(got))
        got = await inscribe("t.png", "image/png", await make(3000, 2000, "image/png", "clear"))
        check("inscribe: a transparent picture stays transparent and fits", got["smaller"] and got["type"] == "image/png" and got["bytes"] <= LIMIT, json.dumps(got))
        flat = await make(2600, 2600, "image/jpeg", "flat")
        got = await inscribe("f.jpg", "image/jpeg", flat)
        check("inscribe: the original can be kept when it fits", got["smaller"] and got["original"], json.dumps(got))
        await page.get_by_role("radio", name="Original").click()
        kept = await page.locator(".ins-thumb img").evaluate("async (i) => { await i.decode(); return [i.naturalWidth, i.src.slice(0, 5)]; }")
        check("inscribe: choosing the original brings it back", kept == [2600, "blob:"] and await page.get_by_text("The original will be inscribed").count() == 1, str(kept))
        for name, mime, data in [("small.png", "image/png", await make(500, 500, "image/png", "flat")), ("moving.png", "image/png", animated(await make(2600, 2600, "image/png", "flat"))),
                                 ("a.gif", "image/gif", base64.b64decode("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7")), ("v.svg", "image/svg+xml", b'<svg xmlns="http://www.w3.org/2000/svg" width="4000" height="4000"/>')]:
            got = await inscribe(name, mime, data)
            check(f"inscribe: {name} is kept as it is", not got["smaller"] and got["type"] == mime and got["bytes"] is None, json.dumps(got))
        check("no script errors", not errors, "; ".join(errors))
        check("nothing was requested from outside the app", not outside, "; ".join(outside))
        await b.close()
    raise SystemExit(1 if failed else 0)
asyncio.run(main())
