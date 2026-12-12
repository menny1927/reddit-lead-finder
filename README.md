# Reddit lead finder

Every 20 minutes, GitHub Actions reads new Reddit posts from the subreddits and
searches in `config.toml`. It keeps posts where someone asks for software help
(websites, apps, SaaS, CRMs, custom tools) and scores them with a free AI. Good
ones get posted to a **Discord** channel with a draft reply and logged as a row
in a **Google Sheet** you can use as a mini CRM. **You post the reply yourself**:
Reddit bans posting bots.

Cost: $0. It uses Reddit's public RSS feeds (no Reddit API key), a free LLM tier,
a Discord webhook, a Google Apps Script web app, and free GitHub Actions minutes.

```
Reddit RSS ──► keyword filter ──► AI score + draft reply ──┬─► Discord ping ──► you reply by hand
  (16 feeds)    (free, cuts ~90%)   (Gemini/Groq free tier)  └─► Google Sheet row (status: new → replied → won)
```

## Setup (about 15 minutes)

### 1. Discord webhook (1 min)
1. In your Discord server, pick or create a channel like `#reddit-leads`.
2. Channel settings (gear) → **Integrations** → **Webhooks** → **New Webhook** →
   **Copy Webhook URL**. That URL is the secret `DISCORD_WEBHOOK_URL`.

Each lead arrives as a card: green = score 8+, yellow = 6–7. React ✅ on the ones
you've answered so your team doesn't double-reply.

### 2. Google Sheet (3 min)
1. Create a new Google Sheet. Menu **Extensions → Apps Script**.
2. Delete the sample code, paste all of [`sheets_webhook.gs`](sheets_webhook.gs), Save.
3. **Deploy → New deployment** → gear icon → **Web app**.
   Execute as: **Me**. Who has access: **Anyone**. Click **Deploy** and allow the
   permissions (Google warns because it's your own unverified script: *Advanced →
   Go to project*).
4. Copy the **Web app URL** (ends in `/exec`). That's the secret `SHEETS_WEBHOOK_URL`.
   Opening it in a browser should show `"ok": true`.

The script creates a `Leads` tab with: found at, score, subreddit, title, need,
why, author, post link, draft reply, **Status** (dropdown: new / replied / in
talks / won / lost / skip), notes, post id. Update Status as you work leads;
after a month, filter by subreddit to see which ones actually bring clients.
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

## Tuning

Everything is in `config.toml`:
- `agency.profile`: what you sell. The AI judges leads against this.
- `reddit.subreddits` / `reddit.searches`: where to look. Each entry is one request.
- `filter.intent` / `filter.topic` / `filter.exclude`: the free first filter.
  A post needs one intent phrase **and** one topic word; any exclude phrase drops it.
- `ai.min_score`: raise to 7–8 if you get too much noise, lower to 5 if too little.

After a week, look at what came through. Add the phrases real buyers used, and
drop subreddits that only ever produce sellers.

## How it behaves

- Only posts from the last 24 hours (`max_age_hours`) are considered.
- Each post is handled once. Handled post ids are kept for 7 days in the GitHub
  Actions cache (`state/seen.json`), so no commits pile up in the repo. If the
  cache is ever lost, you may get a few repeat alerts, nothing worse.
- If the AI fails for a post, or neither Discord nor the Sheet accepts it, that
  post is retried next run. If only one of them fails, the log says so and the
  post is not retried (the other already has it).
- If **every** Reddit feed fails, the run is marked failed and GitHub emails you.

## If Reddit blocks GitHub

Reddit rate-limits and sometimes blocks cloud servers. If runs keep showing
`HTTP 403` / `429` for every feed:
1. Cut the list (fewer subreddits, merge searches with `OR`) and/or move the
   schedule to every 30 minutes in `.github/workflows/leads.yml`.
2. Run it from your own machine instead (home IPs are rarely blocked), for example
   with cron: `*/20 * * * * cd /path/to/repo && python3 reddit_leads.py`.
   The `state/` folder then just lives on disk.
3. Apply for official Reddit API access and switch the fetch to OAuth. That is
   more stable, but needs Reddit's approval.

## Replying without getting banned

- Use an account with some age and karma. Brand-new accounts get filtered.
- Read each subreddit's rules: many ban self-promotion outright. There, help in
  the comment and only offer to DM.
- Answer the question first. The draft reply is a starting point; edit it so it
  sounds like you.
- Speed is the edge: a reply in the first hour gets seen; one the next day doesn't.
