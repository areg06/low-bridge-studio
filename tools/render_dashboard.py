#!/usr/bin/env python3
"""Render the studio landing page from the approved status export."""
import argparse
import json
import re
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REPO = "https://github.com/areg06/low-bridge-studio"
YEREVAN = timezone(timedelta(hours=4))
SENSITIVE = re.compile(r"(?:https?://|file://|/Users/|/private/|/home/|/tmp/|gh[pousr]_[\w]+|github_pat_|\b(?:api[_ -]?key|bearer|token|password)\s*[:=])", re.I)


def clean(value, fallback="", limit=150):
    if not isinstance(value, str):
        return fallback
    value = " ".join(value.split())[:limit].strip()
    if not value or SENSITIVE.search(value):
        return fallback
    value = value.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    return re.sub(r"([\\`*_{}\[\]()!|~#])", r"\\\1", value)


def instant(value):
    if not isinstance(value, str):
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return parsed.astimezone(timezone.utc) if parsed.tzinfo else None
    except (ValueError, OverflowError):
        return None


def local_time(value):
    return value.astimezone(YEREVAN).strftime("%d %b %Y, %H:%M") + " Yerevan"


def task_lines(items, completed=False):
    if not isinstance(items, list) or not items:
        return ["No completed tasks in this update." if completed else "No current tasks in this update."]
    result = []
    for item in items[:12]:
        if not isinstance(item, dict):
            continue
        title = clean(item.get("title"), "Studio task")
        issue = item.get("githubIssue")
        if type(issue) is int and issue > 0:
            title = f"[{title}]({REPO}/issues/{issue})"
        role = clean(item.get("role"), limit=75)
        status = clean(str(item.get("status", "")).replace("_"," ").capitalize(), limit=28)
        updated = instant(item.get("updatedAt"))
        meta = " · ".join(x for x in (role, status, local_time(updated) if updated else "") if x)
        result.append(f"- **{title}**" + ("  \n  " + meta if meta else ""))
    return result or ["No tasks to display."]


def dashboard(data, now, has_report=False):
    heartbeat = instant(data.get("heartbeatAt"))
    activity = instant(data.get("lastActivityAt"))
    interval = data.get("staleAfterSeconds", 900)
    if isinstance(interval, bool) or not isinstance(interval, int) or interval < 30:
        interval = 900
    due = heartbeat + timedelta(seconds=min(interval, 86400)) if heartbeat else None
    stale = bool(due and now > due)
    future = bool(heartbeat and heartbeat > now + timedelta(minutes=5))
    state = data.get("state")
    if state == "stopped":
        kind, headline = "IMPORTANT", "Studio stopped"
        explanation = clean(data.get("stopReason"), "The studio recorded an intentional stop.")
    elif future or not heartbeat:
        kind, headline = "NOTE", "Awaiting a reliable check-in"
        explanation = "The studio has not reported a usable heartbeat yet."
    elif stale:
        kind, headline = "WARNING", "Studio check-in is overdue"
        explanation = "The Mac has missed its check-in. Its current working state is unknown."
    elif state == "running":
        kind, headline = "TIP", "Studio is running"
        explanation = clean(data.get("phase"), "The production loop is active.")
    elif state == "idle":
        kind, headline = "NOTE", "Studio is idle"
        explanation = clean(data.get("phase"), "The studio is available for its next assignment.")
    else:
        kind, headline = "NOTE", "Studio state is unknown"
        explanation = clean(data.get("phase"), "The studio could not confirm its working state.")
    lines = ["# Low Bridge studio", "", f"> [!{kind}]", f"> **{headline}**", ">", f"> {explanation}"]
    if heartbeat:
        lines += [">", f"> Last check-in **{local_time(heartbeat)}**."]
        if state != "stopped" and due:
            lines += [f"> Next check-in due by **{local_time(due)}**."]
    lines += ["", "**[Open the live studio dashboard](https://areg06.github.io/low-bridge-studio/)**", "", f"**[Give the studio a task]({REPO}/issues/new?template=task.yml)** · [Open requests]({REPO}/issues?q=is%3Aissue%20is%3Aopen)"]
    lines += ["", "Visitor suggestions stay in GitHub for review. Only the director can send work into production or change the studio’s running state."]
    stop = f"[Stop the studio]({REPO}/issues/new?template=stop.yml)"
    resume = f"[Continue the studio]({REPO}/issues/new?template=continue.yml)"
    lines += ["", f"{resume} · {stop}" if state == "stopped" else f"{stop} · {resume}", "", "## Current work", ""]
    counts = data.get("counts") if isinstance(data.get("counts"), dict) else {}
    figures = [f"**{counts[k]}** {s}" for k, s in (("active","active"),("queued","queued"),("completed","completed")) if type(counts.get(k)) is int and counts[k]>=0]
    if figures:
        lines += [" · ".join(figures), ""]
    lines += task_lines(data.get("current"))
    lines += ["", "## Recently completed", ""]
    if activity:
        lines += [f"Latest recorded activity **{local_time(activity)}**.", ""]
    lines += task_lines(data.get("completed"), True)
    if has_report:
        lines += ["", "## Playtesting", "", "[Read the first-player journey and its iPhone evidence](https://areg06.github.io/low-bridge-studio/reports/first-player-journey.html)"]
    lines += ["", "---", "", "The Mac updates this page as work changes. GitHub checks for missed updates independently. Refresh to see the latest report.", ""]
    return "\n".join(lines)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--stdin", action="store_true", help="read status JSON from stdin")
    parser.add_argument("--has-report", action="store_true", help="the public playtest report exists")
    args = parser.parse_args()
    if args.stdin:
        data = json.load(sys.stdin)
        report = args.has_report
    else:
        source = ROOT / "data/status.json"
        data = json.loads(source.read_text()) if source.exists() else {}
        report = args.has_report or (ROOT / "reports/first-player-journey.html").is_file()
    if not isinstance(data, dict):
        parser.error("status must be an object")
    print(dashboard(data, datetime.now(timezone.utc), report), end="")


if __name__ == "__main__":
    main()
