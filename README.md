# Lead finder

Finds people who want software built (websites, apps, SaaS, CRMs, custom tools),
scores them with a free AI, posts good ones to a **Discord** channel with a draft
reply or bid, and logs each one in a **Google Sheet** you can use as a mini CRM.
**You reply or bid yourself.**

```
Freelancer.com API ──► budget filter ──► AI score + draft bid ──┬─► Discord ping ──► you bid by hand
 (software projects)    ($500+ / $20/h+)   (Cloudflare free tier)  └─► Google Sheet row (status: new → replied → won)
```

Cost: $0, no card anywhere: Freelancer.com's public project API (no key), the
Cloudflare Workers AI free tier, a Discord webhook, and Google Apps Script.

> **Reddit status (Dec 2026):** Reddit has turned off its public RSS feeds. Every
> feed URL now answers `404 Not Found`, from servers and home connections alike.
> The Reddit code is still in both versions but switched off in the Apps Script one
> (`CONFIG.sources.reddit = false`). Getting Reddit back needs official Reddit
> API access (apply at reddit.com/prefs/apps, type *script*) and a switch to OAuth.

**Two ways to run it.** Option A is the one that works today:

| | **A. Google Apps Script** (recommended) | **B. GitHub Actions + Python** |
|---|---|---|
| Sources | Freelancer.com (Reddit off) | Reddit only, so **not working** until Reddit API access |
| Runs on | Google's servers, inside your Sheet | GitHub's servers |
| Every | 30 min | 20 min |
| Needs | A Google account | A GitHub account in good billing standing |
| Code | [`apps_script/LeadFinder.gs`](apps_script/LeadFinder.gs) | [`reddit_leads.py`](reddit_leads.py) + [`config.toml`](config.toml) |

---

## A. Google Apps Script setup (about 15 minutes)

### 1. Discord webhook (1 min)
1. In your Discord server, pick or create a channel like `#leads`.
2. Channel settings (gear) → **Integrations** → **Webhooks** → **New Webhook** →
   **Copy Webhook URL**. Keep it secret: anyone with it can post in the channel.

Each lead arrives as a card: green = score 8+, yellow = 6–7. React ✅ on the ones
you've bid on so your team doesn't double up.

### 2. Free AI: Cloudflare Workers AI (5 min, no card)
1. Sign up at https://dash.cloudflare.com/sign-up (email only).
2. Copy your **Account ID**: it's the long id in the address bar after
   `dash.cloudflare.com/`.
3. Profile (top right) → **API Tokens** → **Create Token** → template
   **Workers AI** → **Continue to summary** → **Create Token** → copy it.

Free allowance: 10,000 "neurons" a day. Past that, requests fail; nothing is
billed. Gemini's free tier also works where Google offers it (not Hong Kong).

### 3. The Sheet and the script (5 min)
1. Create a Google Sheet (go to `sheets.new`), name it "Leads".
2. Menu **Extensions → Apps Script**. Delete everything in `Code.gs`.
3. Copy the script to your clipboard and paste it into `Code.gs`, then **Save**:
   ```bash
   gh api repos/menny1927/reddit-lead-finder/contents/apps_script/LeadFinder.gs -H "Accept: application/vnd.github.raw" | pbcopy
   ```
4. Left sidebar **Project Settings** (gear) → scroll to **Script Properties** →
   **Add script property**, add these four, then **Save script properties**:
   - `LLM_API_KEY` = your Cloudflare token
   - `LLM_BASE_URL` = `https://api.cloudflare.com/client/v4/accounts/<ACCOUNT_ID>/ai/v1`
   - `LLM_MODEL` = `@cf/meta/llama-3.3-70b-instruct-fp8-fast`
   - `DISCORD_WEBHOOK_URL` = your Discord webhook URL
5. Go back to the Sheet and **reload the page**. A **Lead finder** menu appears.
   (No menu? Run the same functions from the editor's function dropdown:
   `testSetup`, `runLeadFinder`, `startSchedule`, `stopSchedule`.)
6. **Lead finder → Test Discord and AI.** Google asks for permission the first
   time: **Continue** → your account → "Google hasn't verified this app" →
   **Advanced** → **Go to (project) (unsafe)** → **Select all** → **Continue**.
   (It's your own script.) Run the test again: a ✅ in Discord and an AI score.
7. **Lead finder → Run now.** A **Runs** tab appears. `1/1` in *Requests ok* means
   Freelancer.com answered. Leads land in the **Leads** tab and Discord.
8. **Lead finder → Start schedule.** Done: it now runs every 30 minutes by itself,
   even with the Sheet closed.

**Tabs:** *Leads* has found at, score, source, title, need, why, details (budget
and bid count, or the Reddit author), link, draft reply/bid, **Status** (dropdown:
new / replied / in talks / won / lost / skip), notes, id. *Runs* shows what each
run did. *Seen* is hidden and remembers handled projects.

**Change budgets, skills or your agency profile:** edit the `CONFIG` block at the
top of the script and Save. The next run uses it.
- `freelancer.minBudgetUsd` / `minHourlyUsd`: the budget floor (top of the
  client's range, converted to USD).
- `freelancer.jobIds`: Freelancer.com skill ids to watch (commented by name).
- `freelancer.maxBids`: skip projects that already have this many bids (0 = off).
- `minScore`: raise to 7–8 if you get too much noise, lower to 5 if too little.

**Bidding on Freelancer.com:** bid from your own Freelancer.com account. The
platform's rules forbid taking clients off the site before a contract, so keep
the conversation there. Speed matters: the first bids get read.

---

## B. GitHub Actions setup (about 15 minutes)

### 1. Discord webhook (1 min)
Same as option A, step 1. The URL is the secret `DISCORD_WEBHOOK_URL`.

### 2. Google Sheet (3 min)
1. Do steps 1–3 of option A's "The Sheet and the script" (paste
   [`apps_script/LeadFinder.gs`](apps_script/LeadFinder.gs)). Don't start its schedule.
2. **Deploy → New deployment** → gear icon → **Web app**.
   Execute as: **Me**. Who has access: **Anyone**. Click **Deploy** and allow the
   permissions (Google warns because it's your own unverified script: *Advanced →
   Go to project*).
3. Copy the **Web app URL** (ends in `/exec`). That's the secret `SHEETS_WEBHOOK_URL`.
   Opening it in a browser should show `"ok": true`.

Anyone with the URL can add rows (nothing else), so keep it secret.

### 3. Free AI key
- **Gemini** (default): https://aistudio.google.com/app/apikey → create key.
- **Groq** (alternative, very fast): https://console.groq.com/keys. Also set the
  repo variables `LLM_BASE_URL=https://api.groq.com/openai/v1` and
  `LLM_MODEL=openai/gpt-oss-20b`.

Any OpenAI-compatible endpoint works the same way. Free-tier model names change
often; if you get a "model not found" error, set `LLM_MODEL` to a current one
from the provider's model list.

### 4. GitHub repo
1. Create a repo and push these files. **Make it public**: public repos get
   unlimited free Actions minutes, and secrets stay hidden (only the code and
   `config.toml` are visible). A private repo gets 2,000 free min/month; each run
   takes ~2 billed minutes, so every 20 min (~4,300 min/month) won't fit. There,
   change the cron to hourly (`0 * * * *`).
2. **Settings → Secrets and variables → Actions → Secrets**, add:
   - `LLM_API_KEY`
   - `DISCORD_WEBHOOK_URL`
   - `SHEETS_WEBHOOK_URL`
3. (Groq only) same page, **Variables** tab: `LLM_BASE_URL`, `LLM_MODEL`.
4. **Actions** tab → *Reddit leads* → **Run workflow**. Check the log:
   `Feeds: 16/16 ok` means Reddit is reachable from GitHub. Then it runs by itself.

### Optional: Telegram too
Also set `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` secrets (bot from
**@BotFather**; chat id from `https://api.telegram.org/bot<TOKEN>/getUpdates`
after you message the bot). Any destination you configure gets every lead.

### Run it on your machine
```bash
pip install -r requirements.txt
python reddit_leads.py --dry-run --no-ai     # just see keyword matches
LLM_API_KEY=... python reddit_leads.py --dry-run   # with AI scoring, nothing sent
```

## Tuning (GitHub version)

Everything is in `config.toml` (the Apps Script version has the same settings in `CONFIG`):
- `agency.profile`: what you sell. The AI judges leads against this.
- `reddit.subreddits` / `reddit.searches`: where to look. Each entry is one request.
- `filter.intent` / `filter.topic` / `filter.exclude`: the free first filter.
  A post needs one intent phrase **and** one topic word; any exclude phrase drops it.
- `ai.min_score`: raise to 7–8 if you get too much noise, lower to 5 if too little.

After a week, look at what came through. Add the phrases real buyers used, and
drop subreddits that only ever produce sellers.

## How it behaves (both versions)

- Only posts and projects from the last 24 hours (`max_age_hours`) are considered.
- Each post is handled once. Handled post ids are remembered in the GitHub
  Actions cache (`state/seen.json`), or the hidden *Seen* tab in Apps Script.
  If that is ever lost, you may get a few repeat alerts, nothing worse.
- If the AI fails for a post, or neither Discord nor the Sheet accepts it, that
  post is retried next run. If only one of them fails, the log says so and the
  post is not retried (the other already has it).
- If **every** source request fails, the run is marked failed and GitHub or Google
  emails you.

## If Reddit comes back

Reddit's public RSS feeds stopped working in late 2026 (see the status note at
the top). To use Reddit again:
1. Apply for official Reddit API access (reddit.com/prefs/apps, app type
   *script*). Be honest that it's a low-volume reader for your agency.
2. Once approved, the fetch step needs switching to OAuth with your app's
   id and secret; the filters, AI, Discord and Sheet stay the same.
3. Then set `CONFIG.sources.reddit = true` in the Apps Script version.

## Replying on Reddit without getting banned

- Use an account with some age and karma. Brand-new accounts get filtered.
- Read each subreddit's rules: many ban self-promotion outright. There, help in
  the comment and only offer to DM.
- Answer the question first. The draft reply is a starting point; edit it so it
  sounds like you.
- Speed is the edge: a reply in the first hour gets seen; one the next day doesn't.
