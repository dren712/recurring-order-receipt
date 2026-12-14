# Regenerates public/og.png from public/og.html. Needs the local server running, Python Playwright and a Chrome with CDP on :29229.
import asyncio
from playwright.async_api import async_playwright
async def main():
    async with async_playwright() as p:
        b = await p.chromium.connect_over_cdp("http://localhost:29229")
        ctx = await b.new_context(viewport={"width":1200,"height":630}, device_scale_factor=1)
        pg = await ctx.new_page()
        await pg.goto("http://localhost:4173/og.html"); await pg.wait_for_selector("body[data-ready]")
        await pg.screenshot(path="public/og.png")
        await ctx.close()
asyncio.run(main())
