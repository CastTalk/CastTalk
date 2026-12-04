"""
CastTalk Meeting Participant Simulator (Standalone — Zero Core Code Changes)
===========================================================================
Mimics N real participants joining any CastTalk meeting link in isolated
headless Chrome sessions so you can test responsive grids, mobile views,
participant lists, and multi-user UI behavior live.

Setup (one-time, uses your already-installed Chrome or Edge — no Chromium download):
    pip install playwright

Usage:
    1. Make sure you (the host) are already inside the meeting room in your browser.
    2. Edit ONLY `MEETING_LINK` and `PARTICIPANTS` right below.
    3. Run:  python scripts/simulate_participants.py
    4. Press Ctrl+C when done — all simulated participants leave cleanly.
"""

# ==============================================================================
# EDIT ONLY THESE TWO VALUES
# ==============================================================================
MEETING_LINK = "https://casttalkai.vercel.app/meeting/ugu-tszx-ost"
PARTICIPANTS = 3  # Number of simulated participants to join (recommended: 1 - 9)
# ==============================================================================

# Optional tuning (leave as-is unless you want to customize)
HEADLESS = True  # True = background tabs (fast); False = show simulator windows
ENABLE_FAKE_CAMERA = True  # False = simulate camera-off avatar tiles instead
JOIN_STAGGER_SECONDS = 0.8  # Delay between each participant joining

BOT_NAMES = [
    "Alex Rivera",
    "Maya Santos",
    "Liam Cruz",
    "Sofia Reyes",
    "Noah Tan",
    "Chloe Lim",
    "Ethan Mendoza",
    "Zoe Garcia",
    "Lucas Aquino",
    "Mia Bautista",
]

import argparse
import asyncio
import json
import sys
from urllib.parse import urlparse

try:
    from playwright.async_api import async_playwright, Browser, BrowserContext, Page
except ImportError:
    print("\n[!] 'playwright' is not installed yet.")
    print("    Run this once (uses your existing Chrome/Edge, no browser download needed):")
    print("        pip install playwright\n")
    sys.exit(1)


def parse_args():
    parser = argparse.ArgumentParser(description="Simulate participants joining a CastTalk meeting.")
    parser.add_argument("--link", default=MEETING_LINK, help="Full CastTalk meeting URL")
    parser.add_argument("--count", type=int, default=PARTICIPANTS, help="Number of participants to simulate")
    parser.add_argument("--visible", action="store_true", help="Show simulator browser windows")
    parser.add_argument("--cam-off", action="store_true", help="Join with camera turned off (avatar tiles)")
    return parser.parse_args()


def get_origin(url: str) -> str:
    parsed = urlparse(url)
    if not parsed.scheme or not parsed.netloc:
        raise ValueError(f"Invalid MEETING_LINK: {url!r}. Example: http://localhost:3000/meeting/abc-defg-hij")
    return f"{parsed.scheme}://{parsed.netloc}"


async def launch_system_browser(pw, headless: bool) -> Browser:
    """Launch already-installed Chrome or Edge with fake WebRTC media devices."""
    args = [
        "--use-fake-ui-for-media-stream",
        "--use-fake-device-for-media-stream",
        "--mute-audio",
        "--autoplay-policy=no-user-gesture-required",
        "--disable-background-timer-throttling",
        "--disable-renderer-backgrounding",
    ]
    for channel in ("chrome", "msedge"):
        try:
            browser = await pw.chromium.launch(channel=channel, headless=headless, args=args)
            print(f"[Simulator] Launched system browser: {channel} (headless={headless})")
            return browser
        except Exception:
            continue
    # Fallback to Playwright's bundled Chromium if installed
    return await pw.chromium.launch(headless=headless, args=args)


async def join_one_participant(
    browser: Browser,
    meeting_url: str,
    origin: str,
    name: str,
    cam_on: bool,
) -> tuple[BrowserContext, Page]:
    """Create an isolated browser context and join the meeting exactly like a real guest."""
    context = await browser.new_context(
        viewport={"width": 1280, "height": 720},
        permissions=["camera", "microphone"],
    )

    # Pre-set display name before page scripts run
    await context.add_init_script(
        f"window.localStorage.setItem('streamDisplayName', {json.dumps(name)});"
    )

    page = await context.new_page()

    # 1. Open the meeting URL directly so Clerk finishes its browser handshake first
    await page.goto(meeting_url, wait_until="domcontentloaded", timeout=45_000)

    # 2. Complete the WelcomeGate ("Enter as guest") if shown, then wait for "Enter Meeting"
    enter_btn = page.get_by_role("button", name="Enter Meeting")
    guest_gate_btn = page.get_by_role("button", name="Enter as guest")

    deadline = asyncio.get_running_loop().time() + 45.0
    while True:
        if await enter_btn.is_visible():
            break
        if await guest_gate_btn.is_visible():
            await guest_gate_btn.click()
            name_input = page.locator("#guest-name")
            await name_input.wait_for(state="visible", timeout=15_000)
            await name_input.fill(name)
            await page.get_by_role("button", name="Continue as guest").click()
            await enter_btn.wait_for(state="visible", timeout=45_000)
            break
        if asyncio.get_running_loop().time() > deadline:
            await context.close()
            raise TimeoutError("Timed out waiting for guest gate or 'Enter Meeting' lobby.")
        await asyncio.sleep(0.3)

    # 3. Toggle lobby controls before joining:
    #    MeetingSetup starts with Mic ON (button 0) and Camera ON (button 1).
    #    Always mute simulated bots so Chrome's fake audio stream doesn't trigger STT/noise.
    lobby_toggles = enter_btn.locator("xpath=..").locator("button.rounded-full")
    if await lobby_toggles.count() >= 2:
        await lobby_toggles.nth(0).click()  # Mute mic
        if not cam_on:
            await lobby_toggles.nth(1).click()  # Turn camera off for avatar tiles

    await asyncio.sleep(0.5)
    await enter_btn.click()

    # 4. Wait until inside the meeting room (Leave Call button visible) or waiting room
    leave_btn = page.locator('button[title="Leave Call"]')
    try:
        await leave_btn.wait_for(state="visible", timeout=20_000)
        print(f"  [+] {name} joined the meeting!")
    except Exception:
        print(f"  [~] {name} clicked Enter Meeting (waiting in lobby — admit them if Secure meeting)")

    return context, page


async def leave_cleanly(name: str, context: BrowserContext, page: Page):
    try:
        leave_btn = page.locator('button[title="Leave Call"]')
        if await leave_btn.is_visible():
            await leave_btn.click()
            await asyncio.sleep(0.4)
    except Exception:
        pass
    try:
        await context.close()
        print(f"  [-] {name} left cleanly.")
    except Exception:
        pass


async def run():
    args = parse_args()
    meeting_url = args.link.strip()
    count = max(1, args.count)
    headless = False if args.visible else HEADLESS
    cam_on = False if args.cam_off else ENABLE_FAKE_CAMERA

    if count > 10:
        print(
            "[!] Note: /api/guest/session allows up to 10 new guest sessions per 10 minutes per IP.\n"
            "    Participants beyond #10 may receive HTTP 429 unless you wait for the window to reset."
        )

    if "REPLACE-WITH-YOUR-CODE" in meeting_url:
        print("\n[!] Please set MEETING_LINK at the top of scripts/simulate_participants.py first!")
        print('    Example: MEETING_LINK = "http://localhost:3000/meeting/abc-defg-hij"\n')
        sys.exit(1)

    origin = get_origin(meeting_url)
    names = [BOT_NAMES[i] if i < len(BOT_NAMES) else f"Guest {i + 1}" for i in range(count)]

    print(f"\n[Simulator] Target: {meeting_url}")
    print(f"[Simulator] Joining {count} simulated participant(s) (camera={'ON' if cam_on else 'OFF'})...\n")

    active_sessions: list[tuple[str, BrowserContext, Page]] = []

    async with async_playwright() as pw:
        browser = await launch_system_browser(pw, headless=headless)
        try:
            for name in names:
                try:
                    ctx, page = await join_one_participant(browser, meeting_url, origin, name, cam_on)
                    active_sessions.append((name, ctx, page))
                except Exception as exc:
                    print(f"  [!] Failed to join {name}: {exc}")
                await asyncio.sleep(JOIN_STAGGER_SECONDS)

            print(
                f"\n[Simulator] {len(active_sessions)}/{count} participant(s) active."
                " Resize your browser to test responsive layouts!"
            )
            print("[Simulator] Press Ctrl+C to make all simulated participants leave cleanly.\n")

            # Stay alive until Ctrl+C
            while True:
                await asyncio.sleep(1)

        except (KeyboardInterrupt, asyncio.CancelledError):
            pass
        finally:
            print("\n[Simulator] Leaving meeting cleanly...")
            await asyncio.gather(
                *(leave_cleanly(name, ctx, page) for name, ctx, page in active_sessions),
                return_exceptions=True,
            )
            await browser.close()
            print("[Simulator] Done.\n")


if __name__ == "__main__":
    try:
        asyncio.run(run())
    except KeyboardInterrupt:
        pass
