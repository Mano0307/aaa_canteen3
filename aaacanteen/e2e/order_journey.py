import asyncio, re
from playwright.async_api import async_playwright, expect
import os
B = os.environ.get("BASE_URL", "http://127.0.0.1:5173"); PW = "Demo@1234"

async def login(b, email):
    ctx = await b.new_context(viewport={"width": 1280, "height": 900})
    pg = await ctx.new_page()
    await pg.goto(B + "/login"); await pg.fill("input[type=email]", email); await pg.fill("input[type=password]", PW)
    await pg.click("button.btn.block"); await pg.wait_for_timeout(1200)
    return ctx, pg

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(args=["--no-sandbox"])
        # 1. Guest opens Oxford menu directly and checks the top bar
        g_ctx = await b.new_context(viewport={"width": 1280, "height": 900}); g = await g_ctx.new_page()
        errs = []; g.on("pageerror", lambda e: errs.append(str(e)))
        await g.goto(B + "/"); await g.wait_for_timeout(800)
        await g.get_by_role("button", name="Explore college").click(); await g.wait_for_timeout(800)
        await g.get_by_role("link", name=re.compile("Explore menu, Oxford")).click(); await g.wait_for_timeout(1200)
        await expect(g.locator(".collegebar")).to_contain_text("AAA College of Engineering", timeout=5000)
        print("1 top bar shows college on menu: OK")
        await g.goto(B + "/c/" + g.url.split("/c/")[-1] if "/c/" in g.url else B); await g.wait_for_timeout(300)
        # 2. Add two items, checkout as guest
        await g.get_by_label("Add Idli to cart").click(); await g.get_by_label("Add Idli to cart").click()
        await g.get_by_label("Add Masala Dosa to cart").click() if await g.get_by_label("Add Masala Dosa to cart").count() else None
        await g.goto(B + "/checkout"); await g.wait_for_timeout(600)
        await g.locator("form input").nth(0).fill("Test Guest"); await g.locator("input[type=tel]").fill("9000000777")
        await g.locator("form button.btn").click(); await g.wait_for_url(re.compile(r"/orders/")); await g.wait_for_timeout(1000)
        order_no = (await g.locator("h1").first.inner_text()).replace("Order ", "").strip()
        token = (await g.locator(".token .code").inner_text()).strip()
        print("2 guest order placed:", order_no, "token", token)
        await g.screenshot(path="/tmp/j_order_placed.png", full_page=True)
        # 3. Counter records cash payment
        c_ctx, c = await login(b, "counter.oxford@aaacet.ac.in"); await c.goto(B + "/counter"); await c.wait_for_timeout(1500)
        card = c.locator(".ordercard", has_text=order_no)
        await card.get_by_role("button", name=re.compile("Record cash paid")).click(); await c.wait_for_timeout(1000)
        print("3 counter recorded cash payment: OK")
        # 4. Kitchen cooks it
        k_ctx, k = await login(b, "kitchen.oxford@aaacet.ac.in"); await k.goto(B + "/kitchen"); await k.wait_for_timeout(1500)
        for tab, btn in [(r"New", "Accept order"), (r"Accepted", "Start preparing"), (r"Preparing", "Mark ready")]:
            await k.get_by_role("tab", name=re.compile(tab)).click(); await k.wait_for_timeout(500)
            await k.locator(".kcard", has_text=order_no).get_by_role("button", name=btn).click(); await k.wait_for_timeout(1000)
        print("4 kitchen accepted, prepared, marked ready: OK")
        # 5. Customer sees ready
        await g.reload(); await g.wait_for_timeout(1000)
        await expect(g.locator(".badge").first).to_contain_text(re.compile("Ready"), timeout=5000)
        print("5 guest sees 'Ready for pickup': OK")
        # 6. Collection staff verifies then confirms
        col_ctx, col = await login(b, "collect.oxford@aaacet.ac.in"); await col.goto(B + "/collect"); await col.wait_for_timeout(1500)
        await col.get_by_label("Token").fill(token); await col.locator("form").get_by_role("button", name="Verify").click(); await col.wait_for_timeout(1000)
        await col.get_by_role("button", name="Confirm collection").click(); await col.wait_for_timeout(1000)
        await expect(col.locator(".result")).to_contain_text("Valid token", timeout=5000)  # verify result shown before confirm
        print("6 collection verify + confirm: OK")
        # 7. Reusing the token is rejected
        await col.get_by_label("Token").fill(token); await col.locator("form").get_by_role("button", name="Verify").click(); await col.wait_for_timeout(1000)
        await expect(col.locator(".result")).to_contain_text("Already collected", timeout=5000)
        print("7 second use of token rejected: OK")
        # 8. Guest order shows Collected
        await g.reload(); await g.wait_for_timeout(1000)
        await expect(g.locator(".badge").first).to_contain_text("Collected", timeout=5000)
        await g.screenshot(path="/tmp/j_collected.png", full_page=True)
        print("8 guest sees 'Collected': OK")
        print("page errors:", errs or "none")
        await b.close()
asyncio.run(main())
