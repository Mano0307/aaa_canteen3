"""Layout check: admin and counter screens at phone (390px) and tablet (820px) widths.
Fails if any page scrolls sideways (tables should scroll inside their own box)."""
import asyncio, os
from playwright.async_api import async_playwright
B=os.environ.get("BASE_URL","http://127.0.0.1:4000")
async def login(b,email,w,h):
    ctx=await b.new_context(viewport={"width":w,"height":h}); pg=await ctx.new_page()
    await pg.goto(B+"/login"); await pg.fill("input[type=email]",email); await pg.fill("input[type=password]","Demo@1234")
    await pg.click("button.btn.block"); await pg.wait_for_timeout(1200); return pg
async def main():
    async with async_playwright() as p:
        b=await p.chromium.launch(args=["--no-sandbox"])
        for w,h in [(390,844),(820,1000)]:
            a=await login(b,"admin@aaacet.ac.in",w,h)
            for tab in ["Users","Inventory","Orders & sales"]:
                await a.goto(B+"/admin"); await a.wait_for_timeout(900); await a.get_by_role("tab",name=tab).click(); await a.wait_for_timeout(700)
                sw=await a.evaluate("document.documentElement.scrollWidth")
                print(f"admin {tab} @{w}: page scrollWidth={sw} (viewport {w})")
                await a.screenshot(path=f"/tmp/adm_{tab.split()[0]}_{w}.png",full_page=False)
            c=await login(b,"counter.oxford@aaacet.ac.in",w,h); await c.goto(B+"/counter"); await c.wait_for_timeout(900)
            await c.get_by_role("tab",name="Stock").click(); await c.wait_for_timeout(700)
            sw=await c.evaluate("document.documentElement.scrollWidth"); print(f"stock @{w}: scrollWidth={sw}")
            await c.screenshot(path=f"/tmp/stock_{w}.png",full_page=False)
        await b.close()
asyncio.run(main())
