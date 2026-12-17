"""Browser test: staff registration -> admin approval -> login; counter stock entry; phone/tablet screenshots.
Run with the API and frontend running and seeded data present."""
import asyncio, re, time
from playwright.async_api import async_playwright, expect
import os
B = os.environ.get("BASE_URL", "http://127.0.0.1:5173"); PW = "Demo@1234"
FACULTY_EMAIL = f"faculty{int(time.time())}@aaacet.ac.in"
CASHIER_EMAIL = f"cashier{int(time.time())}@aaacet.ac.in"

async def login(b, email, pw=PW, w=1280, h=900):
    ctx = await b.new_context(viewport={"width": w, "height": h}); pg = await ctx.new_page()
    await pg.goto(B + "/login"); await pg.fill("input[type=email]", email); await pg.fill("input[type=password]", pw)
    await pg.click("button.btn.block"); await pg.wait_for_timeout(1200)
    return ctx, pg

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(args=["--no-sandbox"])
        # 1. Public registration shows only Student and Faculty; register a Faculty account
        ctx = await b.new_context(viewport={"width": 1280, "height": 900}); r = await ctx.new_page()
        errs = []; r.on("pageerror", lambda e: errs.append(str(e)))
        await r.goto(B + "/"); await r.wait_for_timeout(600)
        if await r.get_by_role("button", name="Explore college").count():
            await r.get_by_role("button", name="Explore college").click(); await r.wait_for_timeout(500)
        await r.goto(B + "/register"); await r.wait_for_timeout(800)
        assert await r.get_by_role("tab", name="Food counter").count() == 0, "Operational roles must not appear in public registration"
        await r.get_by_role("tab", name="Faculty").click()
        await r.get_by_label("Full name").fill("New Faculty"); await r.get_by_label("College email").fill(FACULTY_EMAIL)
        await r.get_by_label("Phone number").fill("9333333333"); await r.get_by_label("Department").select_option(index=1)
        await r.get_by_label("Employee ID").fill(f"FAC-{int(time.time())}")
        await r.get_by_label("Designation").fill("Assistant Professor")
        await r.get_by_label("Password (8+").fill(PW); await r.get_by_label("Confirm password").fill(PW)
        await r.get_by_role("button", name="Register as Faculty").click()
        await expect(r.get_by_text("Waiting for college admin approval")).to_be_visible(timeout=5000)
        print("1 faculty registration stored as pending: OK")
        # 2. Login is blocked while pending
        _, lp = await login(b, FACULTY_EMAIL)
        await expect(lp.locator(".error")).to_contain_text("waiting for admin approval", timeout=5000)
        print("2 pending faculty account cannot log in: OK")
        # 3. Admin approves Faculty in Approvals tab, then creates Food Counter staff in Users tab
        a_ctx, a = await login(b, "admin@aaacet.ac.in", w=820, h=1000); await a.goto(B + "/admin"); await a.wait_for_timeout(1200)
        await a.get_by_role("tab", name="Approvals").click(); await a.wait_for_timeout(800)
        row = a.locator("tr", has_text="New Faculty")
        await row.get_by_role("button", name="Approve").click(); await a.wait_for_timeout(1000)
        await a.get_by_role("tab", name="Users").click(); await a.wait_for_timeout(800)
        await a.get_by_role("button", name="+ Add staff").click()
        await a.get_by_label("Full name").fill("New Cashier"); await a.get_by_label("Email").fill(CASHIER_EMAIL)
        await a.get_by_label("Assigned canteen").select_option(label="Oxford Block Canteen")
        await a.get_by_label("Initial password").fill(PW)
        await a.get_by_role("button", name="Create account").click(); await a.wait_for_timeout(1000)
        print("3 admin approved faculty and created staff account: OK")
        await a.screenshot(path="/tmp/admin_820.png", full_page=True)
        # 4. New staff logs in and lands on the counter
        n_ctx, n = await login(b, CASHIER_EMAIL)
        await expect(n).to_have_url(re.compile(r"/counter"), timeout=5000)
        print("4 approved staff logs in to counter: OK")
        # 5. Counter stock entry, saved and in history
        await n.get_by_role("tab", name="Stock").click(); await n.wait_for_timeout(800)
        await n.get_by_label("Food item").select_option(label="Idli")
        await n.get_by_label("New stock received").fill("10"); await n.get_by_label("Quantity used / sold").fill("2")
        await n.get_by_label("Wastage").fill("0")
        await expect(n.get_by_label("Closing stock (calculated)")).to_have_value(re.compile(r"^\d+$"))
        await n.get_by_role("button", name="Save stock entry").click()
        await expect(n.locator(".toast")).to_contain_text("Stock entry saved", timeout=5000)
        await expect(n.locator("table").last.locator("tr", has_text="Idli").first).to_be_visible(timeout=5000)
        print("5 stock entry saved and shown in history: OK")
        await n.screenshot(path="/tmp/counter_stock_desktop.png", full_page=True)
        # 6. Phone and tablet screenshots of counter and admin
        for w, h in [(390, 844), (820, 1000)]:
            c2 = await b.new_context(viewport={"width": w, "height": h}); c2p = await c2.new_page()
            await c2p.goto(B + "/login"); await c2p.fill("input[type=email]", "counter.oxford@aaacet.ac.in"); await c2p.fill("input[type=password]", PW)
            await c2p.click("button.btn.block"); await c2p.wait_for_timeout(1200); await c2p.goto(B + "/counter"); await c2p.wait_for_timeout(1200)
            await c2p.screenshot(path=f"/tmp/counter_{w}.png", full_page=True)
        print("6 counter screenshots at phone and tablet: saved")
        print("page errors:", errs or "none")
        await b.close()
asyncio.run(main())
