"""Accessibility audit (axe-core, WCAG 2.0/2.1/2.2 A+AA) of every screen in dark and light mode.

npm run build:mock && npx vite preview --port 4173 &
python3 tools/e2e/a11y_audit.py      # exits non-zero on violations or uncaught script errors
"""
import asyncio, base64, json, re
from playwright.async_api import async_playwright
import os
AXE = open(os.path.join(os.path.dirname(__file__), '../../node_modules/axe-core/axe.min.js')).read()
URL = os.environ.get('GBW_URL', 'http://127.0.0.1:4173/')
CHROME = os.environ.get('CHROME')
PAGES = ["Overview","Send","Receive","Coins","History","Transaction editor","Multisig","Wallets","Node","Miner","Ordinals","Paper wallet","Private AI Studio","Meet on Boostr","Settings","Help and guides"]
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path=CHROME) if CHROME else await p.chromium.launch()
        results = {}
        errors = []
        for theme in ["dark","light"]:
            page = await (await b.new_context(viewport={"width":1440,"height":960})).new_page()
            # A screen that throws can still draw its frame, and an empty frame has no
            # violations, so script errors fail the audit too.
            page.on("pageerror", lambda e, theme=theme: errors.append(f"{theme}: {e}"))
            await page.goto(URL); await page.wait_for_timeout(1500)
            if theme == "light":
                await page.get_by_role("button", name="Light mode").click(); await page.wait_for_timeout(300)
            for name in PAGES:
                await page.locator("nav.nav, .sidebar-foot").get_by_role("button", name=re.compile("^"+re.escape(name))).first.click()
                await page.wait_for_timeout(900)
                await page.add_script_tag(content=AXE)
                r = await page.evaluate("""async () => { const r = await axe.run(document, {runOnly: {type:'tag', values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}}); return r.violations.map(v => ({id: v.id, impact: v.impact, n: v.nodes.length, help: v.help, sample: v.nodes.slice(0,2).map(n=>n.target.join(' ')+' :: '+(n.failureSummary||'').slice(0,160))})) }""")
                results[f"{theme}:{name}"] = r
            # The Miner screen's pool mode and payout choices.
            await page.locator("nav.nav").get_by_role("button", name=re.compile("^Miner$")).click()
            await page.wait_for_timeout(500)
            await page.get_by_role("radio", name="Address in this wallet").click()
            await page.get_by_role("radio", name=re.compile("^Pool")).click()
            await page.wait_for_timeout(500)
            await page.add_script_tag(content=AXE)
            results[f"{theme}:Miner pool"] = await page.evaluate("""async () => { const r = await axe.run(document, {runOnly: {type:'tag', values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}}); return r.violations.map(v => ({id: v.id, impact: v.impact, n: v.nodes.length, help: v.help, sample: v.nodes.slice(0,2).map(n=>n.target.join(' ')+' :: '+(n.failureSummary||'').slice(0,160))})) }""")
            # The Boostr explanation dialog, opened from the Meet screen.
            await page.locator("nav.nav").get_by_role("button", name=re.compile("^Meet on Boostr")).click()
            await page.wait_for_timeout(500)
            await page.locator("#meet-addr").fill("gb1qw508d6qejxtdg4y5r3zarvary0c5xw7k2j3wsu")
            await page.get_by_role("button", name="Meet at this address").click()
            await page.wait_for_timeout(700)
            await page.add_script_tag(content=AXE)
            results[f"{theme}:Boostr dialog"] = await page.evaluate("""async () => { const r = await axe.run(document, {runOnly: {type:'tag', values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}}); return r.violations.map(v => ({id: v.id, impact: v.impact, n: v.nodes.length, help: v.help, sample: v.nodes.slice(0,2).map(n=>n.target.join(' ')+' :: '+(n.failureSummary||'').slice(0,160))})) }""")
            await page.keyboard.press("Escape")
            # Ordinals > Inscribe: composer with private-note options, review (all details
            # open), signed review, the broadcast dialog, Created by me, and a private note.
            AXE_RUN = """async () => { const r = await axe.run(document, {runOnly: {type:'tag', values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}}); return r.violations.map(v => ({id: v.id, impact: v.impact, n: v.nodes.length, help: v.help, sample: v.nodes.slice(0,2).map(n=>n.target.join(' ')+' :: '+(n.failureSummary||'').slice(0,160))})) }"""
            async def audit(key):
                await page.add_script_tag(content=AXE)
                results[f"{theme}:{key}"] = await page.evaluate(AXE_RUN)
            await page.locator("nav.nav").get_by_role("button", name=re.compile("^Ordinals")).click()
            await page.wait_for_timeout(500)
            await page.get_by_role("tab", name="Inscribe").click()
            await page.wait_for_timeout(500)
            await page.get_by_label("Text", exact=True).fill("Ownership. Liberty. Privacy.")
            await page.get_by_role("radio", name="Private note").click()
            await page.evaluate("document.querySelectorAll('details').forEach(d => d.open = true)")
            await page.wait_for_timeout(300)
            await audit("Inscribe composer")
            await page.get_by_role("radio", name="Public").click()
            await page.get_by_role("button", name="Prepare and review").click()
            await page.get_by_role("heading", name="Your inscription").wait_for()
            await page.evaluate("document.querySelectorAll('details').forEach(d => d.open = true)")
            await page.wait_for_timeout(300)
            await audit("Inscribe review")
            await page.get_by_role("button", name="Sign", exact=True).click()
            await page.get_by_label("Wallet password").fill("demo password")
            await page.get_by_role("button", name="Unlock for 5 minutes").click()
            await page.get_by_text("Signed, not sent yet").first.wait_for()
            await page.wait_for_timeout(300)
            await audit("Inscribe signed")
            await page.get_by_role("button", name="Broadcast later").click()
            await page.wait_for_timeout(300)
            await audit("Broadcast later dialog")
            await page.get_by_role("button", name="Schedule").click()
            await page.wait_for_timeout(800)
            await audit("Created by me")
            await page.get_by_role("tab", name="My inscriptions").click()
            await page.wait_for_timeout(500)
            await page.get_by_role("button", name=re.compile("Open inscription New")).click()
            await page.wait_for_timeout(500)
            await audit("Private note dialog")
            await page.keyboard.press("Escape")
            # Buying and selling: the lists with their buttons, both flows up to the review.
            await audit("My inscriptions")
            await page.get_by_role("button", name=re.compile("^List for sale: inscription #")).first.click()
            await page.get_by_label("Offer from the marketplace").fill('walletprocesspsbt "cHNidP8BAA==" true "SINGLE|ANYONECANPAY"')
            await page.get_by_role("button", name="Review offer").click()
            await page.get_by_role("heading", name="What you are selling").wait_for()
            await audit("List for sale review")
            await page.get_by_role("tab", name="Buy").click()
            await page.get_by_label("Purchase from the marketplace").fill('walletprocesspsbt "cHNidP8BAA=="')
            await page.get_by_role("button", name="Review purchase").click()
            await page.get_by_role("heading", name="What you are buying").wait_for()
            await page.evaluate("document.querySelectorAll('details').forEach(d => d.open = true)")
            await page.wait_for_timeout(500)
            await audit("Buy review")
            await page.get_by_role("tab", name="Gallery").click()
            await page.locator(".ins-still").first.wait_for()
            await audit("Gallery")
            await page.get_by_role("button", name=re.compile("Open inscription #2,150")).click()
            await page.locator("[role=dialog] iframe.page").wait_for()
            await audit("HTML inscription")
            await page.keyboard.press("Escape")
            # A picture that is resized when chosen, for an inscription and for paper wallets.
            # It has grain like a photo: flat colours make a small PNG, which is kept as it is.
            big = base64.b64decode(await page.evaluate("""() => { const c = document.createElement('canvas'); c.width = 2400; c.height = 1200; const x = c.getContext('2d'); for (let i = 0; i < 4000; i++) { x.fillStyle = `hsl(${i * 47 % 360} 80% 50%)`; x.fillRect(i * 97 % 2400, i * 61 % 1200, 40, 30); } const d = x.getImageData(0, 0, 2400, 1200); let r = 1; for (let i = 0; i < d.data.length; i++) { if (i % 4 === 3) continue; r = Math.imul(r, 1103515245) + 12345 | 0; d.data[i] += (r >>> 16) % 24 - 12; } x.putImageData(d, 0, 0); return c.toDataURL('image/png').split(',')[1]; }"""))
            photo = {"name": "photo.png", "mimeType": "image/png", "buffer": big}
            await page.get_by_role("tab", name="Inscribe").click()
            await page.get_by_role("radio", name="Image or file").click()
            await page.locator("[role=tabpanel] input[type=file]").set_input_files(photo)
            # Exact, because the hint beside the button also says "resized to fit" for a moment.
            await page.get_by_role("group", name="Picture size").get_by_text("Resized to fit", exact=True).wait_for()
            await page.evaluate("document.querySelectorAll('details').forEach(d => d.open = true)")
            await page.wait_for_timeout(300)
            await audit("Resized picture")
            await page.locator("nav.nav").get_by_role("button", name=re.compile("^Paper wallet")).click()
            await page.get_by_role("tab", name="Print wallets").click()
            await page.get_by_label("Picture for the paper wallet").set_input_files(photo)
            await page.get_by_role("button", name="Generate").click()
            await page.locator(".paper-preview img.art").first.wait_for()
            await audit("Paper wallet with a picture")
            # Video rooms inside the wallet: an opened invitation that asks for a payment, the
            # open room with its invitation form and the list of invited people, and the two
            # questions the room window can raise (a tip, a chat message to keep).
            async def unlock_if_asked():
                try:
                    await page.get_by_role("dialog", name="Unlock your wallet").wait_for(timeout=1500)
                except Exception:
                    return
                await page.get_by_label("Wallet password").fill("demo password")
                await page.get_by_role("button", name="Unlock for 5 minutes").click()
            PAY = "gb1qw508d6qejxtdg4y5r3zarvary0c5xw7k2j3wsu"
            await page.locator("nav.nav").get_by_role("button", name=re.compile("^Meet on Boostr")).click()
            await page.wait_for_timeout(500)
            sealed = await page.evaluate("(pay) => window.__gbwMock.sealedInvite({ note: 'About the invoice', pay: { address: pay, amount: 500000000 } })", PAY)
            await page.locator("#invite-text").fill(sealed)
            await page.get_by_role("button", name="Open invitation").click()
            await unlock_if_asked()
            await page.get_by_role("article", name="Invitation from Dana").wait_for()
            await page.wait_for_timeout(300)
            await audit("Room invitation")
            await page.get_by_role("button", name="Start a private room").click()
            await page.get_by_role("button", name="Open in the wallet").click()
            await page.get_by_role("heading", name="Your room is open").wait_for()
            await page.locator("#invite-key").fill("gbmsg1q" + "a" * 58)
            await page.locator("#invite-label").fill("Alice")
            await page.locator("#invite-ask").fill("5")
            await page.get_by_role("button", name="Make invitation").click()
            await unlock_if_asked()
            await page.get_by_text("The invitation for Alice is ready").wait_for()
            await page.get_by_role("button", name="Check payments").click()
            await page.wait_for_timeout(500)
            await audit("Room open with invitation")
            await page.evaluate("(pay) => window.__gbwMock.roomRequest({ kind: 'tip', name: 'Dana', address: pay, amount: 0 })", PAY)
            await page.get_by_role("dialog", name="Send a private tip to Dana?").wait_for()
            await page.wait_for_timeout(300)
            await audit("Tip question")
            await page.keyboard.press("Escape")
            await page.evaluate("window.__gbwMock.roomRequest({ kind: 'pin', text: 'The invoice is 5 BSTY. Pay by Friday.', from: 'Dana' })")
            await page.get_by_role("dialog", name="Keep this chat message as a private note?").wait_for()
            await page.wait_for_timeout(300)
            await audit("Keep message question")
            await page.keyboard.press("Escape")
            await page.get_by_role("button", name="Leave the room").click()
            await page.wait_for_timeout(300)
            # Miner > Performance tuning: a finished bench sweep and the huge page steps.
            await page.locator("nav.nav").get_by_role("button", name=re.compile("^Miner$")).click()
            await page.get_by_role("button", name="Run bench sweep").click()
            await page.get_by_text(re.compile("^Recommended: ")).first.wait_for()
            await page.get_by_role("button", name="Huge page setup").click()
            await page.get_by_label("Huge page setup steps").wait_for()
            await page.evaluate("document.querySelectorAll('details').forEach(d => d.open = true)")
            await page.wait_for_timeout(300)
            await audit("Miner tuning")
            # Settings > Privacy and Tor, with Sending privately.
            await page.locator("nav.nav, .sidebar-foot").get_by_role("button", name=re.compile("^Settings")).first.click()
            await page.get_by_role("tab", name="Privacy and Tor").click()
            await page.wait_for_timeout(300)
            await audit("Settings privacy")
            # A payment link with PayJoin, up to the send dialog (the wallet is unlocked by now).
            await page.locator("nav.nav").get_by_role("button", name=re.compile("^Send")).click()
            await page.get_by_label("Pay to address").fill("globalboost:YEttXw73ax47DKexuaa5CB4vSoPWYAcHZB?amount=1&pj=https%3A%2F%2Fpay.example%2Fpj")
            await page.get_by_text("PayJoin offered").wait_for()
            await page.get_by_role("button", name=re.compile("^Review transaction")).click()
            await page.get_by_role("button", name=re.compile("^Sign")).click()
            await page.get_by_role("button", name=re.compile("^Broadcast")).click()
            await page.get_by_role("dialog").wait_for()
            await page.wait_for_timeout(400)
            await audit("Send dialog with PayJoin")
            await page.keyboard.press("Escape")
            # The first-launch welcome (the pretend app shows it for ?firstrun). The page
            # reloads in dark mode, so the light pass sets the theme directly.
            await page.goto(URL + "?firstrun"); await page.wait_for_timeout(1500)
            if theme == "light":
                await page.evaluate("document.documentElement.dataset.theme = 'light'")
            await page.get_by_role("dialog", name="Welcome to GlobalBoost Wallet").wait_for()
            await page.add_script_tag(content=AXE)
            results[f"{theme}:Welcome"] = await page.evaluate("""async () => { const r = await axe.run(document, {runOnly: {type:'tag', values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}}); return r.violations.map(v => ({id: v.id, impact: v.impact, n: v.nodes.length, help: v.help, sample: v.nodes.slice(0,2).map(n=>n.target.join(' ')+' :: '+(n.failureSummary||'').slice(0,160))})) }""")
        await b.close()
        print("Page checks:", len(results))
        total = 0
        for k,v in results.items():
            if v:
                for x in v:
                    total += x['n']
                    print(k, x['id'], x['impact'], x['n'], '|', x['help'], '|', x['sample'][0][:220])
        print("TOTAL violations nodes:", total)
        for e in errors:
            print("SCRIPT ERROR", e)
        print("TOTAL script errors:", len(errors))
        raise SystemExit(1 if total or errors else 0)
asyncio.run(main())
