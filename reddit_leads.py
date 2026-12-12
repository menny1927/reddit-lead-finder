#!/usr/bin/env python3
"""Reddit lead finder.

Reads new posts from chosen subreddits and Reddit-wide searches (public RSS, no
Reddit API key), keeps the ones where someone is asking for software help,
scores them with a free LLM, and sends the good ones to Discord (and/or
Telegram) with a draft reply, logging each lead to a Google Sheet. You post the
reply yourself.

Usage:
  python reddit_leads.py              # normal run
  python reddit_leads.py --dry-run    # print leads, send nothing, save nothing
  python reddit_leads.py --no-ai      # skip the AI step, send every keyword match

Environment variables (all optional; missing ones disable that feature):
  LLM_API_KEY          key for any OpenAI-compatible endpoint (Gemini, Groq, ...)
  LLM_BASE_URL         default: Gemini's OpenAI-compatible endpoint
  LLM_MODEL            default: gemini-3.5-flash-lite
  DISCORD_WEBHOOK_URL  Discord channel webhook URL
  SHEETS_WEBHOOK_URL   Google Apps Script web app URL (see sheets_webhook.gs)
  TELEGRAM_BOT_TOKEN   optional, from @BotFather
  TELEGRAM_CHAT_ID     optional, your chat id
"""

from __future__ import annotations

import argparse
import html
import json
import os
import re
import sys
import time
import tomllib
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import quote_plus

import requests

ROOT = Path(__file__).resolve().parent
CONFIG_PATH = ROOT / "config.toml"
STATE_PATH = ROOT / "state" / "seen.json"
SEEN_RETENTION_DAYS = 7

# Reddit asks for a unique, descriptive User-Agent. Generic ones get blocked faster.
USER_AGENT = os.environ.get(
    "REDDIT_USER_AGENT", "python:reddit-lead-finder:v1.0 (personal RSS reader)"
)
ATOM = {"a": "http://www.w3.org/2005/Atom"}

DEFAULT_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/openai/"
DEFAULT_MODEL = "gemini-3.5-flash-lite"


@dataclass
class Post:
    id: str
    title: str
    body: str
    url: str
    subreddit: str
    author: str
    created: datetime

    @property
    def text(self) -> str:
        return f"{self.title}\n{self.body}"


def log(msg: str) -> None:
    print(msg, flush=True)


# ---------------------------------------------------------------- Reddit ----

_LIMIT_UNSUPPORTED = False  # set once Reddit 404s a ?limit= URL, to skip it after


def strip_limit(url: str) -> str:
    return re.sub(r"[?&]limit=\d+", "", url).replace(".rss&", ".rss?")


def fetch_feed(url: str, session: requests.Session) -> list[Post] | None:
    """Fetch one Atom feed. Returns None if Reddit refused it."""
    global _LIMIT_UNSUPPORTED
    if _LIMIT_UNSUPPORTED:
        url = strip_limit(url)
    rate_limited_once = False
    while True:
        try:
            r = session.get(url, timeout=20)
        except requests.RequestException as e:
            log(f"  ! network error: {e}")
            return None
        if r.status_code == 429 and not rate_limited_once:
            rate_limited_once = True
            wait = min(int(r.headers.get("Retry-After", "30") or 30), 60)
            log(f"  ! rate limited, waiting {wait}s")
            time.sleep(wait)
            continue
        if r.status_code == 404 and "limit=" in url:
            # Reddit's RSS service has answered "Not Found" to ?limit=; retry without it.
            _LIMIT_UNSUPPORTED = True
            url = strip_limit(url)
            log("  ! 404 with limit=, retrying without it (and for the rest of this run)")
            continue
        if r.status_code != 200:
            log(f"  ! HTTP {r.status_code}")
            return None
        break
    try:
        root = ET.fromstring(r.content)
    except ET.ParseError:
        log("  ! response was not a valid feed")
        return None

    posts = []
    for e in root.findall("a:entry", ATOM):
        pid = (e.findtext("a:id", "", ATOM) or "").strip()
        if not pid.startswith("t3_"):  # t3_ = post; skip comments etc.
            continue
        link = e.find("a:link", ATOM)
        cat = e.find("a:category", ATOM)
        stamp = e.findtext("a:published", "", ATOM) or e.findtext("a:updated", "", ATOM)
        try:
            created = datetime.fromisoformat(stamp.replace("Z", "+00:00"))
        except ValueError:
            created = datetime.now(timezone.utc)
        posts.append(
            Post(
                id=pid,
                title=html.unescape(e.findtext("a:title", "", ATOM)).strip(),
                body=clean_html(e.findtext("a:content", "", ATOM)),
                url=link.get("href", "") if link is not None else "",
                subreddit=cat.get("term", "") if cat is not None else "",
                author=(e.findtext("a:author/a:name", "", ATOM) or "").removeprefix("/u/"),
                created=created,
            )
        )
    return posts


def clean_html(raw: str) -> str:
    text = html.unescape(raw or "")
    text = re.sub(r"<!-- SC_OFF -->|<!-- SC_ON -->", "", text)
    text = re.sub(r"<br\s*/?>|</p>|</li>", "\n", text)
    text = re.sub(r"<[^>]+>", "", text)
    text = html.unescape(text)  # Reddit double-escapes post bodies
    # Drop Reddit's "submitted by /u/x [link] [comments]" footer.
    text = re.sub(r"\s*submitted by\s+/u/\S+.*$", "", text, flags=re.S)
    return re.sub(r"\n{3,}", "\n\n", text).strip()


def collect_posts(cfg: dict) -> tuple[list[Post], int, int]:
    rc = cfg["reddit"]
    urls = [f"https://www.reddit.com/r/{s}/new/.rss?limit=100" for s in rc["subreddits"]]
    urls += [
        f"https://www.reddit.com/search.rss?q={quote_plus(q)}&sort=new&t=day&limit=100"
        for q in rc.get("searches", [])
    ]
    session = requests.Session()
    session.headers["User-Agent"] = USER_AGENT
    delay = max(float(rc.get("request_delay_seconds", 4)), 2)

    by_id: dict[str, Post] = {}
    failed = 0
    for i, url in enumerate(urls):
        if i:
            time.sleep(delay)
        log(f"- {url}")
        posts = fetch_feed(url, session)
        if posts is None:
            failed += 1
            continue
        for p in posts:
            by_id.setdefault(p.id, p)
    return list(by_id.values()), len(urls), failed


# ---------------------------------------------------------------- Filter ----

def compile_words(words: list[str]) -> re.Pattern | None:
    if not words:
        return None
    alts = "|".join(re.escape(w.lower()) for w in words)
    return re.compile(rf"(?<!\w)(?:{alts})(?!\w)")


def keyword_match(post: Post, intent, topic, exclude) -> bool:
    t = post.text.lower()
    if exclude and exclude.search(t):
        return False
    return bool(intent and intent.search(t)) and bool(topic and topic.search(t))


# -------------------------------------------------------------------- AI ----

PROMPT = """You qualify sales leads for this business:
{profile}

Below is a fresh Reddit post. Decide if the AUTHOR is a potential client: someone
who wants to buy, hire, or get recommendations for software work this business
does (website, app, SaaS/MVP, CRM or other custom software, automation).

Not a lead: developers or agencies offering services, people promoting their own
product, students asking how to learn coding, people who want only a free/no-code
tool with no interest in hiring, pure discussion, jobs for employees (full-time
in-house roles) unless they would clearly accept an agency.

Reply with JSON only, no other text:
{{
  "is_lead": true or false,
  "score": 1-10 (10 = ready to hire now, clear need, mentions budget/timeline),
  "need": "what they need, max 12 words",
  "reason": "why this score, max 20 words",
  "reply": "a short Reddit comment to post as a human from the agency: actually
            answer their question first with one useful tip, then a light offer
            to help (e.g. 'happy to chat if you want a second opinion'). 2-4
            sentences, casual, no links, no emojis, no hard sell. Empty string if
            not a lead."
}}

Subreddit: r/{subreddit}
Title: {title}
Body:
{body}
"""


def classify(post: Post, profile: str, key: str, base_url: str, model: str) -> dict | None:
    prompt = PROMPT.format(
        profile=profile.strip(),
        subreddit=post.subreddit,
        title=post.title,
        body=post.body[:3000] or "(no body)",
    )
    url = base_url.rstrip("/") + "/chat/completions"
    payload = {
        "model": model,
        "messages": [{"role": "user", "content": prompt}],
        "temperature": 0.2,
    }
    for attempt in range(3):
        try:
            r = requests.post(
                url,
                json=payload,
                headers={"Authorization": f"Bearer {key}"},
                timeout=60,
            )
        except requests.RequestException as e:
            log(f"  ! AI network error: {e}")
            return None
        if r.status_code == 429 or r.status_code >= 500:
            wait = min(int(r.headers.get("Retry-After", "0") or 0) or 15 * (attempt + 1), 60)
            log(f"  ! AI HTTP {r.status_code}, retrying in {wait}s")
            time.sleep(wait)
            continue
        if r.status_code != 200:
            log(f"  ! AI HTTP {r.status_code}: {r.text[:300]}")
            return None
        try:
            content = r.json()["choices"][0]["message"]["content"] or ""
            match = re.search(r"\{.*\}", content, re.S)
            data = json.loads(match.group(0) if match else content)
            data["score"] = int(data.get("score", 0))
            return data
        except (KeyError, IndexError, ValueError, TypeError) as e:
            log(f"  ! could not read AI answer ({e}): {r.text[:300]}")
            return None
    return None


# --------------------------------------------------------- Notifications ----

def age_text(post: Post) -> str:
    age_min = int((datetime.now(timezone.utc) - post.created).total_seconds() // 60)
    return f"{age_min} min ago" if age_min < 120 else f"{age_min // 60} h ago"


def format_text(post: Post, verdict: dict | None) -> str:
    """Telegram-style HTML message; also used (tags stripped) for console output."""
    e = html.escape
    lines = []
    if verdict:
        lines.append(f"🎯 <b>{verdict['score']}/10</b> · r/{e(post.subreddit)} · {age_text(post)}")
    else:
        lines.append(f"🔎 <b>keyword match</b> · r/{e(post.subreddit)} · {age_text(post)}")
    lines.append(f"<b>{e(post.title)}</b>")
    if verdict:
        lines.append(f"Need: {e(verdict.get('need', ''))}")
        lines.append(f"<i>{e(verdict.get('reason', ''))}</i>")
    else:
        snippet = post.body[:400] + ("…" if len(post.body) > 400 else "")
        if snippet:
            lines.append(e(snippet))
    lines.append(f'<a href="{e(post.url)}">Open post</a> · u/{e(post.author)}')
    if verdict and verdict.get("reply"):
        lines.append(f"\n✍️ Draft reply:\n<code>{e(verdict['reply'])}</code>")
    return "\n".join(lines)[:4000]


def send_telegram(post: Post, verdict: dict | None, token: str, chat_id: str) -> bool:
    try:
        r = requests.post(
            f"https://api.telegram.org/bot{token}/sendMessage",
            json={
                "chat_id": chat_id,
                "text": format_text(post, verdict),
                "parse_mode": "HTML",
                "disable_web_page_preview": True,
            },
            timeout=20,
        )
    except requests.RequestException as e:
        log(f"  ! Telegram error: {e}")
        return False
    if r.status_code != 200:
        log(f"  ! Telegram HTTP {r.status_code}: {r.text[:300]}")
        return False
    return True


def send_discord(post: Post, verdict: dict | None, webhook_url: str) -> bool:
    score = verdict["score"] if verdict else None
    if score is None:
        color = 0x95A5A6  # grey: keyword match only
    elif score >= 8:
        color = 0x2ECC71  # green
    else:
        color = 0xF1C40F  # yellow
    if verdict:
        desc = f"**Need:** {verdict.get('need', '')}\n*{verdict.get('reason', '')}*"
    else:
        desc = post.body[:600] + ("…" if len(post.body) > 600 else "")
    fields = [
        {"name": "Score", "value": f"{score}/10" if score is not None else "keyword match", "inline": True},
        {"name": "Subreddit", "value": f"r/{post.subreddit}", "inline": True},
        {"name": "Posted", "value": age_text(post), "inline": True},
    ]
    if verdict and verdict.get("reply"):
        reply = verdict["reply"].replace("```", "'''")[:1000]
        fields.append({"name": "✍️ Draft reply", "value": f"```\n{reply}\n```", "inline": False})
    embed = {
        "title": post.title[:256] or "(no title)",
        "url": post.url,
        "description": desc[:4000] or "(no text)",
        "color": color,
        "fields": fields,
        "footer": {"text": f"u/{post.author}"},
        "timestamp": post.created.isoformat(),
    }
    # allowed_mentions: never let a Reddit post trigger @everyone / @here pings.
    payload = {"embeds": [embed], "allowed_mentions": {"parse": []}}
    url = webhook_url + ("&" if "?" in webhook_url else "?") + "wait=true"
    for attempt in range(2):
        try:
            r = requests.post(url, json=payload, timeout=20)
        except requests.RequestException as e:
            log(f"  ! Discord error: {e}")
            return False
        if r.status_code == 429 and attempt == 0:
            try:
                wait = float(r.json().get("retry_after", 2))
            except ValueError:
                wait = 2.0
            time.sleep(min(wait, 30) + 0.5)
            continue
        if r.status_code not in (200, 204):
            log(f"  ! Discord HTTP {r.status_code}: {r.text[:300]}")
            return False
        return True
    return False


def log_to_sheet(post: Post, verdict: dict | None, webhook_url: str) -> bool:
    """Append the lead to the Google Sheet through the Apps Script web app."""
    row = {
        "id": post.id,
        "found_at": datetime.now(timezone.utc).isoformat(),
        "posted_at": post.created.isoformat(),
        "score": verdict["score"] if verdict else None,
        "subreddit": post.subreddit,
        "title": post.title,
        "need": (verdict or {}).get("need", ""),
        "reason": (verdict or {}).get("reason", ""),
        "author": post.author,
        "url": post.url,
        "reply": (verdict or {}).get("reply", ""),
    }
    try:
        # Apps Script answers with a redirect to the result; requests follows it.
        r = requests.post(webhook_url, json=row, timeout=30)
    except requests.RequestException as e:
        log(f"  ! Sheet error: {e}")
        return False
    try:
        data = r.json()
    except ValueError:
        data = {}
    if r.status_code != 200 or not data.get("ok"):
        log(f"  ! Sheet HTTP {r.status_code}: {(data.get('error') or r.text)[:300]}")
        return False
    return True


# ----------------------------------------------------------------- State ----

def load_seen() -> dict[str, str]:
    try:
        return json.loads(STATE_PATH.read_text())
    except (FileNotFoundError, ValueError):
        return {}


def save_seen(seen: dict[str, str]) -> None:
    cutoff = datetime.now(timezone.utc) - timedelta(days=SEEN_RETENTION_DAYS)
    kept = {k: v for k, v in seen.items() if datetime.fromisoformat(v) >= cutoff}
    STATE_PATH.parent.mkdir(parents=True, exist_ok=True)
    STATE_PATH.write_text(json.dumps(kept, indent=0, sort_keys=True))


# ------------------------------------------------------------------ Main ----

def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true", help="print only; send and save nothing")
    ap.add_argument("--no-ai", action="store_true", help="skip AI scoring")
    args = ap.parse_args()

    cfg = tomllib.loads(CONFIG_PATH.read_text())
    fc, ac = cfg["filter"], cfg["ai"]
    intent, topic = compile_words(fc["intent"]), compile_words(fc["topic"])
    exclude = compile_words(fc.get("exclude", []))

    llm_key = os.environ.get("LLM_API_KEY", "").strip()
    base_url = os.environ.get("LLM_BASE_URL", "").strip() or DEFAULT_BASE_URL
    model = os.environ.get("LLM_MODEL", "").strip() or DEFAULT_MODEL
    use_ai = bool(llm_key) and not args.no_ai
    env = lambda k: os.environ.get(k, "").strip()  # noqa: E731
    tg_token, tg_chat = env("TELEGRAM_BOT_TOKEN"), env("TELEGRAM_CHAT_ID")
    discord_url, sheet_url = env("DISCORD_WEBHOOK_URL"), env("SHEETS_WEBHOOK_URL")
    destinations = []  # (name, send function); a lead counts as delivered if any succeeds
    if discord_url:
        destinations.append(("Discord", lambda p, v: send_discord(p, v, discord_url)))
    if tg_token and tg_chat:
        destinations.append(("Telegram", lambda p, v: send_telegram(p, v, tg_token, tg_chat)))
    if sheet_url:
        destinations.append(("Sheet", lambda p, v: log_to_sheet(p, v, sheet_url)))
    send = bool(destinations) and not args.dry_run
    if not use_ai:
        log("AI scoring off (no LLM_API_KEY or --no-ai): every keyword match counts.")
    if send:
        log("Sending leads to: " + ", ".join(name for name, _ in destinations))
    else:
        log("Nothing will be sent (dry run or no destination set): leads are printed only.")

    seen = load_seen()
    now = datetime.now(timezone.utc)
    max_age = timedelta(hours=float(cfg["reddit"].get("max_age_hours", 24)))

    posts, n_feeds, n_failed = collect_posts(cfg)
    fresh = [p for p in posts if p.id not in seen and now - p.created <= max_age]
    fresh.sort(key=lambda p: p.created, reverse=True)  # newest first
    matches = [p for p in fresh if keyword_match(p, intent, topic, exclude)]
    log(
        f"\nFeeds: {n_feeds - n_failed}/{n_feeds} ok · posts: {len(posts)} · "
        f"new & fresh: {len(fresh)} · keyword matches: {len(matches)}"
    )

    # Posts that failed the keyword filter are done with: never look at them again.
    match_ids = {p.id for p in matches}
    for p in fresh:
        if p.id not in match_ids:
            seen[p.id] = now.isoformat()

    cap = int(ac.get("max_posts_per_run", 40))
    min_score = int(ac.get("min_score", 6))
    leads = 0
    for i, p in enumerate(matches):
        if i >= cap:
            log(f"Hit max_posts_per_run ({cap}); the rest wait for the next run.")
            break
        verdict = None
        if use_ai:
            if i:
                time.sleep(4)  # stay under free-tier requests-per-minute
            verdict = classify(p, cfg["agency"]["profile"], llm_key, base_url, model)
            if verdict is None:
                continue  # AI failed: leave unseen so the next run retries it
            tag = f"{verdict['score']}/10"
            log(f"  [{tag:>5}] r/{p.subreddit}: {p.title[:80]}")
            if not verdict.get("is_lead") or verdict["score"] < min_score:
                seen[p.id] = now.isoformat()
                continue
        if send:
            results = {name: fn(p, verdict) for name, fn in destinations}
            if not any(results.values()):
                continue  # nothing got through: retry next run
            missed = [name for name, ok in results.items() if not ok]
            if missed:
                log(f"  ! not delivered to {', '.join(missed)} (won't retry: others got it)")
        else:
            text = html.unescape(re.sub(r"<[^>]+>", "", format_text(p, verdict)))
            log("\n" + text + "\n" + "-" * 60)
        leads += 1
        seen[p.id] = now.isoformat()

    log(f"\nLeads {'sent' if send else 'found'}: {leads}")
    if not args.dry_run:
        save_seen(seen)

    if n_failed == n_feeds:
        log("ERROR: every Reddit feed failed. Reddit may be blocking this IP.")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
