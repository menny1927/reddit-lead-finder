# Reddit lead finder

Finds people on Reddit asking for software help (websites, apps, SaaS, CRMs,
custom tools), scores them with a free AI, posts good ones to a **Discord**
channel with a draft reply, and logs each one in a **Google Sheet** you can use
as a mini CRM. **You post the reply yourself**: Reddit bans posting bots.

```
Reddit RSS ──► keyword filter ──► AI score + draft reply ──┬─► Discord ping ──► you reply by hand
  (16 feeds)    (free, cuts ~90%)   (Gemini/Groq free tier)  └─► Google Sheet row (status: new → replied → won)
```

Cost: $0, no card anywhere. Reddit's public RSS feeds (no Reddit API key), the
Gemini free tier, a Discord webhook, and either Google Apps Script or GitHub Actions.

**Two ways to run it. Pick one, not both** (both would send every lead twice):

| | **A. Google Apps Script** (recommended) | **B. GitHub Actions + Python** |
|---|---|---|
| Runs on | Google's servers, inside your Sheet | GitHub's servers |
| Every | 30 min | 20 min |
| Needs | A Google account | A GitHub account in good billing standing |
| Code | [`apps_script/LeadFinder.gs`](apps_script/LeadFinder.gs) | [`reddit_leads.py`](reddit_leads.py) + [`config.toml`](config.toml) |

---

## A. Google Apps Script setup (about 10 minutes)

### 1. Discord webhook (1 min)
1. In your Discord server, pick or create a channel like `#reddit-leads`.
2. Channel settings (gear) → **Integrations** → **Webhooks** → **New Webhook** →
   **Copy Webhook URL**. Keep it secret: anyone with it can post in the channel.

Each lead arrives as a card: green = score 8+, yellow = 6–7. React ✅ on the ones
you've answered so your team doesn't double-reply.

### 2. Gemini key (1 min)
https://aistudio.google.com/app/apikey → **Create API key** → copy it.

### 3. The Sheet and the script (5 min)
1. Create a Google Sheet (go to `sheets.new`), name it "Reddit Leads".
2. Menu **Extensions → Apps Script**. Delete everything in `Code.gs`.
3. Copy the script to your clipboard and paste it into `Code.gs`, then **Save**:
   ```bash
   gh api repos/menny1927/reddit-lead-finder/contents/apps_script/LeadFinder.gs -H "Accept: application/vnd.github.raw" | pbcopy
   ```
4. Left sidebar **Project Settings** (gear) → scroll to **Script Properties** →
   **Add script property**, add two, then **Save script properties**:
   - `LLM_API_KEY` = your Gemini key
   - `DISCORD_WEBHOOK_URL` = your Discord webhook URL
5. Go back to the Sheet and **reload the page**. A **Lead finder** menu appears.
6. **Lead finder → Test Discord and AI.** Google asks for permission the first
   time: **Continue** → your account → "Google hasn't verified this app" →
   **Advanced** → **Go to (project) (unsafe)** → **Allow**. (It's your own script.)
   Run the test again: you should get a ✅ in Discord and an AI score.
7. **Lead finder → Run now.** A **Runs** tab appears. `16/16` in *Feeds ok* means
   Reddit lets Google's servers in. Any leads land in the **Leads** tab and Discord.
8. **Lead finder → Start schedule.** Done: it now runs every 30 minutes by itself,
   even with the Sheet closed.

**Tabs:** *Leads* has found at, score, subreddit, title, need, why, author, post
link, draft reply, **Status** (dropdown: new / replied / in talks / won / lost /
skip), notes, post id. *Runs* shows what each run did (feeds ok, posts, matches,
leads, errors). *Seen* is hidden and remembers handled posts.

**Change subreddits, keywords or your agency profile:** edit the `CONFIG` block
at the top of the script and Save. The next run uses it.

**If Feeds ok shows 0/16 (HTTP 403 or 429):** Reddit is blocking Google's
servers. Google emails you a failure summary when this happens. Then use option B,
or run the Python version from your own computer (see "If Reddit blocks" below).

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

- Only posts from the last 24 hours (`max_age_hours`) are considered.
- Each post is handled once. Handled post ids are remembered in the GitHub
  Actions cache (`state/seen.json`), or the hidden *Seen* tab in Apps Script.
  If that is ever lost, you may get a few repeat alerts, nothing worse.
- If the AI fails for a post, or neither Discord nor the Sheet accepts it, that
  post is retried next run. If only one of them fails, the log says so and the
  post is not retried (the other already has it).
- If **every** Reddit feed fails, the run is marked failed and GitHub or Google
  emails you.

## If Reddit blocks GitHub or Google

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
