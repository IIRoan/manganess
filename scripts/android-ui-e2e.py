#!/usr/bin/env python3
"""Exercise settings persistence on a disposable Android device running Expo Go.

Install scripts/android-e2e-requirements.txt in a Python virtual environment.
Start Expo on port 8081, install SDK-compatible Expo Go, then run:
  bun run test:e2e:android --serial emulator-5554
Complete onboarding and close the Expo developer menu before running.
The test changes reader settings and restarts Expo Go. Use a test device.
Screenshots and a JSON result are written outside the checkout by default.
"""

import argparse
import json
import re
import subprocess
import time
import xml.etree.ElementTree as ET
from pathlib import Path
import uiautomator2 as u2


class AndroidUi:
    def __init__(self, serial, output):
        self.command = ["adb"] + (["-s", serial] if serial else [])
        self.output = output
        self.warnings = set()
        self.device = u2.connect(serial) if serial else u2.connect()
        # Reader/loading animations can keep the screen active indefinitely.
        self.device.jsonrpc.setConfigurator({"waitForIdleTimeout": 0, "waitForSelectorTimeout": 0})
        size = self.adb("shell", "wm", "size")
        self.width, self.height = map(int, re.findall(r"(\d+)x(\d+)", size)[-1])

    def adb(self, *args):
        return subprocess.check_output(self.command + list(args), timeout=30).decode()

    def snapshot(self, dismiss_warning=True):
        raw = self.device.dump_hierarchy()
        root = ET.fromstring(raw)

        def native_nodes(node):
            # The hidden provider WebView is not part of the app's native UI.
            if node.get("class") == "android.webkit.WebView":
                return
            yield node
            for child in node:
                yield from native_nodes(child)

        nodes = list(native_nodes(root))
        if dismiss_warning:
            known = ("SafeAreaView has been deprecated", "Deprecated: prop 'getId'", "[Reanimated] Reduced motion setting is enabled")
            warnings = [node for node in nodes if any(
                warning in (node.get("text", "") + node.get("content-desc", ""))
                for warning in known
            )]
            if warnings:
                self.warnings.update(node.get("text") or node.get("content-desc") for node in warnings)
                dismiss = next((node for node in nodes if node.get("text") == "Dismiss"), None)
                target = dismiss if dismiss is not None else warnings[0]
                bounds = self.bounds(target)
                if len(bounds) == 4:
                    x1, y1, x2, y2 = bounds
                    self.adb("shell", "input", "tap", str((x1+x2)//2), str((y1+y2)//2))
                    time.sleep(.3)
                    if dismiss is None:
                        inspection = self.snapshot(dismiss_warning=False)
                        dismiss = next((node for node in inspection if node.get("text") == "Dismiss"), None)
                        if dismiss is not None:
                            x1, y1, x2, y2 = self.bounds(dismiss)
                            self.adb("shell", "input", "tap", str((x1+x2)//2), str((y1+y2)//2))
                            time.sleep(.3)
                    return self.snapshot(dismiss_warning=False)
        return nodes

    def bounds(self, node):
        return list(map(int, re.findall(r"\d+", node.get("bounds", ""))))

    def find(self, label, nodes, bottom=False):
        matches = []
        for node in nodes:
            if label not in (node.get("text"), node.get("content-desc")):
                continue
            bounds = self.bounds(node)
            if len(bounds) != 4:
                continue
            x1, y1, x2, y2 = bounds
            cy = (y1 + y2) // 2
            if x2 > x1 and y2 > y1 and x1 < self.width and (
                cy > self.height * .86 if bottom else 160 < cy < self.height * .85
            ):
                matches.append(node)
        return matches[-1] if matches else None

    def locate(self, label, direction="down", bottom=False):
        for _ in range(12):
            node = self.find(label, self.snapshot(), bottom)
            if node is not None:
                return node
            if bottom:
                time.sleep(.5)
                continue
            start, end = (.76, .36) if direction == "down" else (.35, .77)
            self.adb("shell", "input", "swipe", str(self.width // 2),
                     str(int(self.height * start)), str(self.width // 2),
                     str(int(self.height * end)), "300")
        raise AssertionError("Native control not visible: " + label)

    def tap(self, label, **options):
        node = self.locate(label, **options)
        x1, y1, x2, y2 = self.bounds(node)
        self.adb("shell", "input", "tap", str((x1 + x2) // 2), str((y1 + y2) // 2))
        time.sleep(.4)

    def selected(self, label, **options):
        node = self.locate(label, **options)
        assert node.get("selected") == "true", label + " lost its saved selection"

    def screenshot(self, name):
        data = subprocess.check_output(self.command + ["exec-out", "screencap", "-p"], timeout=30)
        (self.output / (name + ".png")).write_bytes(data)

    def wait_for_app(self):
        self.adb("shell", "cmd", "statusbar", "collapse")
        deadline = time.monotonic() + 120
        while time.monotonic() < deadline:
            nodes = self.snapshot()
            if self.find("Settings", nodes, bottom=True) is not None:
                return
            if any(node.get("text") == "Get Started" for node in nodes):
                self.tap("Get Started")
            elif any(node.get("text") == "SDK version: 57.0.0" for node in nodes):
                label = "Continue" if any(node.get("text") == "Continue" for node in nodes) else "Close"
                target = next((node for node in nodes if label in (node.get("text"), node.get("content-desc"))), None)
                if target is not None:
                    x1, y1, x2, y2 = self.bounds(target)
                    self.adb("shell", "input", "tap", str((x1+x2)//2), str((y1+y2)//2))
            time.sleep(1)
        raise AssertionError("Android app did not reach its tab navigation")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--serial")
    parser.add_argument("--url", default="exp://127.0.0.1:8081")
    parser.add_argument("--output", type=Path, default=Path("/tmp/manganess-android-e2e"))
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    ui = AndroidUi(args.serial, args.output)
    results = []

    def passed(name):
        results.append({"test": name, "status": "passed"})
        print("PASS " + name, flush=True)

    try:
        ui.adb("reverse", "tcp:8081", "tcp:8081")
        ui.adb("shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", args.url, "host.exp.exponent")
        ui.wait_for_app()
        ui.tap("Settings", bottom=True)
        ui.tap("Grid", direction="up")
        ui.tap("Manga reading settings", direction="up")
        ui.tap("Set manga page dim to 45 percent")
        ui.selected("Set manga page dim to 45 percent")
        ui.tap("Manhwa reading settings", direction="up")
        ui.tap("Set manhwa page dim to 15 percent")
        ui.selected("Set manhwa page dim to 15 percent")
        ui.tap("Dark")
        ui.screenshot("dark-theme")

        ui.tap("Home", bottom=True)
        ui.tap("Settings", bottom=True)
        ui.tap("Manga reading settings", direction="up")
        ui.selected("Set manga page dim to 45 percent")
        passed("manga profile survives theme change and navigation")
        ui.screenshot("manga-dim-after-theme")
        ui.tap("Manhwa reading settings", direction="up")
        ui.selected("Set manhwa page dim to 15 percent")
        passed("manhwa profile is independent and survives theme change")

        ui.adb("shell", "am", "force-stop", "host.exp.exponent")
        ui.adb("shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", args.url, "host.exp.exponent")
        ui.wait_for_app()
        ui.tap("Settings", bottom=True)
        ui.locate("Show manga as a compact cover grid.", direction="up")
        passed("default grid layout survives theme change and process restart")
        ui.tap("Manga reading settings", direction="up")
        ui.selected("Set manga page dim to 45 percent")
        ui.tap("Manhwa reading settings", direction="up")
        ui.selected("Set manhwa page dim to 15 percent")
        passed("both reader profiles survive process restart")
        ui.screenshot("profiles-after-restart")
    except Exception as error:
        results.append({"test": "android settings E2E", "status": "failed", "error": str(error)})
        ui.screenshot("failure")
        raise
    finally:
        (args.output / "results.json").write_text(json.dumps(results, indent=2) + "\n")
        (args.output / "development-warnings.json").write_text(json.dumps(sorted(ui.warnings), indent=2) + "\n")


if __name__ == "__main__":
    main()
