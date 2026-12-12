/**
 * @OnlyCurrentDoc
 *
 * Lead finder: Google Apps Script version. Runs on Google's servers, free.
 *
 * Every 30 minutes it reads new software projects posted on Freelancer.com
 * (public API, no key), drops small budgets, scores the rest with a free AI,
 * adds good ones to the "Leads" tab and posts them to Discord with a draft bid.
 * You place the bid on Freelancer.com yourself.
 *
 * Reddit is built in but switched off (CONFIG.sources.reddit): Reddit turned
 * off its public RSS feeds in late 2026. It needs Reddit API access to come back.
 *
 * SETUP (in the Google Sheet that should hold your leads)
 *  1. Extensions → Apps Script. Replace ALL code in Code.gs with this file. Save.
 *  2. Project Settings (gear, left) → Script Properties → Add script property:
 *       LLM_API_KEY          your AI key (e.g. a Cloudflare Workers AI token)
 *       LLM_BASE_URL         the AI's OpenAI-compatible URL, e.g.
 *                            https://api.cloudflare.com/client/v4/accounts/<ACCOUNT_ID>/ai/v1
 *       LLM_MODEL            e.g. @cf/meta/llama-3.3-70b-instruct-fp8-fast
 *       DISCORD_WEBHOOK_URL  your Discord channel webhook URL
 *  3. Reload the Sheet. A "Lead finder" menu appears. Click:
 *       Lead finder → Test Discord and AI      (allow the permissions once)
 *       Lead finder → Run now                  (check the Runs tab)
 *       Lead finder → Start schedule           (then it runs by itself)
 *
 * Edit CONFIG below to change sources, budgets, keywords and your agency profile.
 * The "Runs" tab shows what each run did. "Seen" (hidden) remembers handled posts.
 */

const CONFIG = {
  // Where to look. Reddit stays off until you have Reddit API access.
  sources: { freelancer: true, reddit: false },

  // Freelancer.com: newest open projects with these skills (Freelancer "job" ids).
  freelancer: {
    jobIds: [
      1031, // Web Development
      2382, // Web Application
      613,  // Software Development
      1088, // Full Stack Development
      116,  // Software Architecture
      44,   // Mobile App Development
      58,   // iPhone
      59,   // Android
      1315, // Flutter
      2695, // SaaS
      147,  // CRM
      272,  // ERP
      502,  // Shopify
      69,   // WordPress
      137,  // eCommerce
      17,   // Website Design
      3,    // PHP
      669,  // Laravel
      759,  // React.js
      500,  // Node.js
      2376, // Next.js
      1087, // API
      709,  // Database Development
      1977, // Automation
      2050, // Zapier
    ],
    languages: ['en'],
    minBudgetUsd: 500,   // fixed-price projects: skip if the top of the budget is lower
    minHourlyUsd: 20,    // hourly projects: skip if the top hourly rate is lower
    maxBids: 0,          // skip projects that already have more bids (0 = no limit)
  },

  // Fed to the AI so it knows what you sell. Keep it concrete.
  agencyProfile: `We are a software development agency. We build:
- websites and landing pages, e-commerce stores
- custom web apps and mobile apps
- SaaS products and MVPs for founders
- CRMs, ERPs, dashboards and internal tools tailored to a company or vertical
- automations and integrations between existing tools (APIs, Zapier/n8n replacements, data sync)
We work with small businesses, startups and companies that need custom software.`,

  // Reddit only (off for now). Subreddits where buyers ask for help.
  subreddits: [
    'smallbusiness', 'Entrepreneur', 'startups', 'SaaS', 'sweatystartup',
    'EntrepreneurRideAlong', 'ecommerce', 'nocode', 'forhire', 'hireaprogrammer',
    'CRM', 'Business_Ideas',
  ],

  // Reddit only. Reddit-wide searches, newest first.
  searches: [
    '"looking for a developer" OR "need a developer" OR "hire a developer"',
    '"recommend a CRM" OR "custom CRM" OR "build a CRM"',
    '"build an app" OR "build my app" OR "develop an app" OR "app developer"',
    '"web developer" OR "website developer" OR "need a website"',
  ],

  maxAgeHours: 24,        // ignore older posts: fresh posts are the whole point
  requestDelayMs: 3000,   // pause between Reddit requests (Reddit rate-limits)

  // Keyword filter (free). A Reddit post passes with at least one "intent" phrase
  // AND one "topic" word (whole words, case-insensitive). Freelancer.com projects
  // are buyers by definition, so they only need to pass the budget and "exclude".
  // Any "exclude" phrase drops a post from either source.
  intent: [
    'looking for', 'recommend', 'recommendation', 'recommendations', 'recommended',
    'suggestion', 'suggestions', 'anyone know', 'anyone used', 'any advice',
    'need a', 'need an', 'need someone', 'need help', 'hire', 'hiring', 'who can',
    'where can i find', 'where do i find', 'how do i find', 'best way to',
    'should i use', 'what do you use', 'budget', 'quote', '[hiring]',
    'willing to pay', 'paid', 'outsource',
  ],
  topic: [
    'developer', 'developers', 'dev', 'programmer', 'agency', 'freelancer',
    'freelancers', 'website', 'websites', 'web site', 'web app', 'webapp', 'app',
    'apps', 'mobile app', 'ios', 'android', 'saas', 'mvp', 'software', 'crm', 'erp',
    'dashboard', 'internal tool', 'automation', 'automate', 'integration', 'api',
    'shopify', 'wordpress', 'e-commerce', 'ecommerce', 'platform', 'portal',
    'booking system', 'inventory system', 'database',
  ],
  exclude: [
    '[for hire]', 'for hire]', 'i built', 'i made', 'i created', 'we built',
    'my agency', 'our agency', "i'm a developer", 'i am a developer', 'dm me for',
    'hire me', 'my portfolio', 'check out my', 'i launched', 'we launched',
    'show off', 'feedback on my', 'looking for a job', 'looking for new job',
    'looking for job', 'job seeker', 'my resume', 'my cv',
  ],

  minScore: 6,            // AI score (1-10) needed to count as a lead
  maxPostsPerRun: 20,     // cap on AI calls per run (free quota + run time)
  aiDelayMs: 4000,        // pause between AI calls (free-tier rate limit)
  scheduleMinutes: 30,    // 5, 10, 15 or 30. Free Google accounts get 90 min of
                          // scheduled run time a day; 30 keeps well under it.
};

const DEFAULT_LLM_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/openai/';
const DEFAULT_LLM_MODEL = 'gemini-3.5-flash-lite';
const USER_AGENT = 'google-apps-script:lead-finder:v1.1 (personal reader)';
const MAX_RUNTIME_MS = 4.5 * 60 * 1000; // Apps Script stops a run at 6 minutes
const SEEN_KEEP_HOURS = 72;
const ATOM_NS = 'http://www.w3.org/2005/Atom';

const LEADS_SHEET = 'Leads';
const LEADS_HEADERS = [
  'Found at', 'Score', 'Source', 'Title', 'Need', 'Why', 'Details',
  'Post', 'Draft reply', 'Status', 'Notes', 'Post ID',
];
const STATUSES = ['new', 'replied', 'in talks', 'won', 'lost', 'skip'];
const RUNS_SHEET = 'Runs';
const RUNS_HEADERS = ['Run at', 'Requests ok', 'Posts', 'New & fresh', 'Keyword matches',
  'AI scored', 'Leads', 'Seconds', 'Notes'];
const SEEN_SHEET = 'Seen';

// =================================================================== Menu ===

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Lead finder')
    .addItem('Run now', 'runLeadFinder')
    .addItem('Start schedule (every ' + CONFIG.scheduleMinutes + ' min)', 'startSchedule')
    .addItem('Stop schedule', 'stopSchedule')
    .addSeparator()
    .addItem('Test Discord and AI', 'testSetup')
    .addToUi();
}

function startSchedule() {
  removeTriggers_();
  ScriptApp.newTrigger('runLeadFinder').timeBased()
    .everyMinutes(CONFIG.scheduleMinutes).create();
  toast_('Scheduled: runs every ' + CONFIG.scheduleMinutes + ' minutes.');
}

function stopSchedule() {
  const n = removeTriggers_();
  toast_(n ? 'Schedule stopped.' : 'No schedule was running.');
}

function removeTriggers_() {
  let n = 0;
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'runLeadFinder') {
      ScriptApp.deleteTrigger(t);
      n++;
    }
  });
  return n;
}

function testSetup() {
  const s = settings_();
  const lines = [];
  if (!s.discordUrl) {
    lines.push('Discord: DISCORD_WEBHOOK_URL is not set in Script Properties.');
  } else {
    const r = UrlFetchApp.fetch(s.discordUrl, {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      payload: JSON.stringify({ content: '✅ Lead finder connected.', allowed_mentions: { parse: [] } }),
    });
    const code = r.getResponseCode();
    lines.push(code === 200 || code === 204
      ? 'Discord: OK, check the channel.'
      : 'Discord: failed (HTTP ' + code + '). Check the webhook URL.');
  }
  if (!s.llmKey) {
    lines.push('AI: LLM_API_KEY is not set, so every keyword match will be sent unscored.');
  } else {
    const v = classify_({
      source: 'freelancer', where: 'Freelancer.com', details: '$3,000–5,000 USD fixed · 4 bids',
      title: 'Booking app for my 2 hair salons',
      body: 'Paper calendar is killing us. Need online booking, staff calendars and SMS ' +
        'reminders. Web first, mobile later. Budget about $4k, start this month.',
    }, s);
    lines.push(v
      ? 'AI: OK (' + s.model + ' scored a test post ' + v.score + '/10).'
      : 'AI: failed. Open Extensions → Apps Script → Executions to see the error.');
  }
  showMessage_(lines.join('\n'));
}

// ==================================================================== Run ===

function runLeadFinder() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) {
    console.log('Another run is in progress; skipping this one.');
    return;
  }
  const started = Date.now();
  try {
    const s = settings_();
    const words = {
      intent: compileWords_(CONFIG.intent),
      topic: compileWords_(CONFIG.topic),
      exclude: compileWords_(CONFIG.exclude),
    };
    const seen = loadSeen_();
    const now = new Date();
    const nowIso = now.toISOString();
    const maxAgeMs = CONFIG.maxAgeHours * 3600 * 1000;

    const fetched = collectPosts_();
    const fresh = fetched.posts
      .filter(function (p) { return !seen[p.id] && now - p.created <= maxAgeMs; })
      .sort(function (a, b) { return b.created - a.created; });
    const matches = fresh.filter(function (p) { return passesFilter_(p, words); });
    const matchIds = {};
    matches.forEach(function (p) { matchIds[p.id] = true; });
    // Posts that failed the keyword filter are done with: never look again.
    fresh.forEach(function (p) { if (!matchIds[p.id]) seen[p.id] = nowIso; });

    const notes = fetched.notes.slice();
    let scored = 0;
    let leads = 0;
    for (let i = 0; i < matches.length; i++) {
      const p = matches[i];
      if (Date.now() - started > MAX_RUNTIME_MS) {
        notes.push('time limit hit, rest next run');
        break;
      }
      if (i >= CONFIG.maxPostsPerRun) {
        notes.push('maxPostsPerRun hit, rest next run');
        break;
      }
      let verdict = null;
      if (s.llmKey) {
        if (scored) Utilities.sleep(CONFIG.aiDelayMs);
        verdict = classify_(p, s);
        scored++;
        if (!verdict) continue; // AI failed: leave unseen so the next run retries
        console.log('[' + verdict.score + '/10] ' + p.where + ': ' + p.title);
        if (!verdict.is_lead || verdict.score < CONFIG.minScore) {
          seen[p.id] = nowIso;
          continue;
        }
      }
      const row = leadRow_(p, verdict, nowIso);
      const inSheet = appendLead_(row);
      const inDiscord = s.discordUrl ? sendDiscord_(p, verdict, s.discordUrl) : false;
      if (!inSheet && !inDiscord) continue; // nothing got through: retry next run
      if (s.discordUrl && !inDiscord) notes.push('Discord failed for ' + p.id);
      leads++;
      seen[p.id] = nowIso;
    }

    saveSeen_(seen);
    logRun_([now, (fetched.total - fetched.failed) + '/' + fetched.total, fetched.posts.length,
      fresh.length, matches.length, scored, leads, Math.round((Date.now() - started) / 1000),
      notes.join('; ')]);
    if (leads) toast_(leads + ' new lead' + (leads > 1 ? 's' : '') + ' added.');

    if (fetched.failed === fetched.total) {
      // Throwing makes Google email you a failure summary.
      throw new Error('Every source request failed (' + fetched.notes.join('; ') +
        '). See the Runs tab.');
    }
  } finally {
    lock.releaseLock();
  }
}

function settings_() {
  const props = PropertiesService.getScriptProperties();
  const get = function (k) { return String(props.getProperty(k) || '').trim(); };
  return {
    llmKey: get('LLM_API_KEY'),
    baseUrl: get('LLM_BASE_URL') || DEFAULT_LLM_BASE_URL,
    model: get('LLM_MODEL') || DEFAULT_LLM_MODEL,
    discordUrl: get('DISCORD_WEBHOOK_URL'),
  };
}

// ================================================================ Sources ===

function collectPosts_() {
  const out = { posts: [], total: 0, failed: 0, notes: [] };
  const add = function (label, res) {
    out.posts = out.posts.concat(res.posts);
    out.total += res.total;
    out.failed += res.failed;
    res.notes.forEach(function (n) { out.notes.push(label + ' ' + n); });
  };
  if (CONFIG.sources.freelancer) add('Freelancer:', collectFreelancer_());
  if (CONFIG.sources.reddit) add('Reddit:', collectReddit_());
  return out;
}

// ============================================================= Freelancer ===

const FREELANCER_API = 'https://www.freelancer.com/api/projects/0.1/projects/active/';

function collectFreelancer_() {
  const f = CONFIG.freelancer;
  const params = ['limit=100', 'full_description=true', 'job_details=true']
    .concat(f.jobIds.map(function (id) { return 'jobs[]=' + encodeURIComponent(id); }))
    .concat((f.languages || []).map(function (l) { return 'languages[]=' + encodeURIComponent(l); }));
  const url = FREELANCER_API + '?' + params.join('&');
  let r;
  try {
    r = UrlFetchApp.fetch(url, { headers: { 'User-Agent': USER_AGENT }, muteHttpExceptions: true });
  } catch (e) {
    console.log('Freelancer network error: ' + e);
    return { posts: [], total: 1, failed: 1, notes: ['network: ' + String(e.message || e).slice(0, 80)] };
  }
  const code = r.getResponseCode();
  let data = null;
  try { data = JSON.parse(r.getContentText()); } catch (e) { /* handled below */ }
  if (code !== 200 || !data || data.status !== 'success') {
    const msg = data && data.message ? ': ' + String(data.message).slice(0, 80) : '';
    console.log('Freelancer HTTP ' + code + msg);
    return { posts: [], total: 1, failed: 1, notes: ['HTTP ' + code + msg] };
  }
  const posts = [];
  let small = 0;
  (data.result.projects || []).forEach(function (pr) {
    if (pr.hireme || pr.nonpublic || pr.deleted || (pr.frontend_project_status &&
        pr.frontend_project_status !== 'open')) return;
    const p = freelancerPost_(pr);
    if (!budgetOk_(p)) { small++; return; }
    posts.push(p);
  });
  const notes = small ? [small + ' under budget'] : [];
  return { posts: posts, total: 1, failed: 0, notes: notes };
}

function freelancerPost_(pr) {
  const cur = pr.currency || {};
  const rate = Number(cur.exchange_rate) || 0;
  const b = pr.budget || {};
  const lo = Number(b.minimum) || 0;
  const hi = Number(b.maximum) || lo;
  const hourly = pr.type === 'hourly';
  const usdLo = Math.round(lo * rate);
  const usdHi = Math.round(hi * rate);
  const money = function (n) { return '$' + n.toLocaleString('en-US'); };
  let budget = rate ? money(usdLo) + (usdHi > usdLo ? '–' + money(usdHi) : '') : '?';
  budget += hourly ? '/h' : ' fixed';
  if (cur.code && cur.code !== 'USD') budget += ' (' + cur.code + ')';
  const bids = pr.bid_stats && pr.bid_stats.bid_count ? pr.bid_stats.bid_count : 0;
  const skills = (pr.jobs || []).map(function (j) { return j.name; }).filter(String);
  const created = new Date((pr.time_submitted || pr.submitdate || 0) * 1000);
  return {
    id: 'fl_' + pr.id,
    source: 'freelancer',
    where: 'Freelancer.com',
    title: String(pr.title || '').trim(),
    body: String(pr.description || pr.preview_description || '').replace(/\r/g, '').trim(),
    url: 'https://www.freelancer.com/projects/' + (pr.seo_url || pr.id),
    author: '',
    details: budget + ' · ' + bids + ' bid' + (bids === 1 ? '' : 's'),
    budgetUsd: usdHi, hourly: hourly, bids: bids, skills: skills,
    created: isNaN(created.getTime()) || !created.getTime() ? new Date() : created,
  };
}

function budgetOk_(p) {
  const f = CONFIG.freelancer;
  if (f.maxBids && p.bids > f.maxBids) return false;
  if (!p.budgetUsd) return true; // unknown budget: let the AI judge it
  return p.budgetUsd >= (p.hourly ? f.minHourlyUsd : f.minBudgetUsd);
}

// ================================================================= Reddit ===

function collectReddit_() {
  const urls = CONFIG.subreddits.map(function (s) {
    return 'https://www.reddit.com/r/' + encodeURIComponent(s) + '/new/.rss?limit=100';
  }).concat(CONFIG.searches.map(function (q) {
    return 'https://www.reddit.com/search.rss?q=' + encodeURIComponent(q) +
      '&sort=new&t=day&limit=100';
  }));
  const state = { noLimit: false };
  const byId = {};
  const errors = {};
  let failed = 0;
  urls.forEach(function (url, i) {
    if (i) Utilities.sleep(CONFIG.requestDelayMs);
    const res = fetchFeed_(url, state);
    if (!res.posts) {
      failed++;
      errors[res.status] = (errors[res.status] || 0) + 1;
      return;
    }
    res.posts.forEach(function (p) { if (!byId[p.id]) byId[p.id] = p; });
  });
  const notes = Object.keys(errors).map(function (k) { return 'HTTP ' + k + ' ×' + errors[k]; });
  if (state.noLimit) notes.push('limit= unsupported, used Reddit default');
  return {
    posts: Object.keys(byId).map(function (k) { return byId[k]; }),
    total: urls.length, failed: failed, notes: notes,
  };
}

function stripLimit_(url) {
  return url.replace(/[?&]limit=\d+/, '').replace('.rss&', '.rss?');
}

function fetchFeed_(url, state) {
  if (state.noLimit) url = stripLimit_(url);
  let rateLimited = false;
  for (;;) {
    let r;
    try {
      r = UrlFetchApp.fetch(url, {
        headers: { 'User-Agent': USER_AGENT }, muteHttpExceptions: true, followRedirects: true,
      });
    } catch (e) {
      console.log('Network error for ' + url + ': ' + e);
      return { posts: null, status: 'network' };
    }
    const code = r.getResponseCode();
    if (code === 429 && !rateLimited) {
      rateLimited = true;
      const h = r.getHeaders();
      const wait = Math.min(parseInt(h['Retry-After'] || h['retry-after'], 10) || 30, 60);
      console.log('Rate limited, waiting ' + wait + 's');
      Utilities.sleep(wait * 1000);
      continue;
    }
    if (code === 404 && /[?&]limit=/.test(url)) {
      // Reddit's RSS service has answered "Not Found" to ?limit=; retry without it.
      state.noLimit = true;
      url = stripLimit_(url);
      continue;
    }
    if (code !== 200) {
      console.log('HTTP ' + code + ' for ' + url);
      return { posts: null, status: code };
    }
    try {
      return { posts: parseFeed_(r.getContentText()), status: 200 };
    } catch (e) {
      console.log('Bad feed from ' + url + ': ' + e);
      return { posts: null, status: 'bad feed' };
    }
  }
}

function parseFeed_(xml) {
  const ns = XmlService.getNamespace(ATOM_NS);
  const root = XmlService.parse(xml).getRootElement();
  const posts = [];
  root.getChildren('entry', ns).forEach(function (e) {
    const id = (e.getChildText('id', ns) || '').trim();
    if (id.indexOf('t3_') !== 0) return; // t3_ = post; skip comments etc.
    const link = e.getChild('link', ns);
    const cat = e.getChild('category', ns);
    const author = e.getChild('author', ns);
    const stamp = e.getChildText('published', ns) || e.getChildText('updated', ns);
    let created = new Date(stamp);
    if (isNaN(created.getTime())) created = new Date();
    const sub = cat && cat.getAttribute('term') ? cat.getAttribute('term').getValue() : '';
    const who = (author ? author.getChildText('name', ns) || '' : '').replace(/^\/u\//, '');
    posts.push({
      id: id,
      source: 'reddit',
      where: 'r/' + sub,
      title: decodeEntities_(e.getChildText('title', ns) || '').trim(),
      body: cleanHtml_(e.getChildText('content', ns) || ''),
      url: link && link.getAttribute('href') ? link.getAttribute('href').getValue() : '',
      subreddit: sub,
      author: who,
      details: 'u/' + who,
      created: created,
    });
  });
  return posts;
}

function decodeEntities_(s) {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return String(s || '').replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi,
    function (m, g) {
      const k = g.toLowerCase();
      if (k.charAt(0) !== '#') return named[k];
      const n = k.charAt(1) === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
      try { return String.fromCodePoint(n); } catch (e) { return m; }
    });
}

function cleanHtml_(raw) {
  let t = decodeEntities_(raw);
  t = t.replace(/<!-- SC_OFF -->|<!-- SC_ON -->/g, '');
  t = t.replace(/<br\s*\/?>|<\/p>|<\/li>/gi, '\n');
  t = t.replace(/<[^>]+>/g, '');
  t = decodeEntities_(t); // Reddit double-escapes post bodies
  t = t.replace(/\s*submitted by\s+\/u\/\S+[\s\S]*$/, ''); // drop Reddit's footer
  return t.replace(/\n{3,}/g, '\n\n').trim();
}

// ================================================================= Filter ===

function compileWords_(words) {
  if (!words || !words.length) return null;
  const alts = words.map(function (w) {
    return w.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }).join('|');
  return new RegExp('(?<!\\w)(?:' + alts + ')(?!\\w)', 'i');
}

function passesFilter_(post, words) {
  const t = (post.title + '\n' + post.body).toLowerCase();
  if (words.exclude && words.exclude.test(t)) return false;
  if (post.source === 'freelancer') return true; // budget was checked when fetched
  return !!(words.intent && words.intent.test(t)) && !!(words.topic && words.topic.test(t));
}

// ===================================================================== AI ===

function buildPrompt_(post) {
  if (post.source === 'freelancer') return buildFreelancerPrompt_(post);
  return 'You qualify sales leads for this business:\n' + CONFIG.agencyProfile + '\n\n' +
    'Below is a fresh Reddit post. Decide if the AUTHOR is a potential client: someone\n' +
    'who wants to buy, hire, or get recommendations for software work this business\n' +
    'does (website, app, SaaS/MVP, CRM or other custom software, automation).\n\n' +
    'Not a lead: developers or agencies offering services, people promoting their own\n' +
    'product, students asking how to learn coding, people who want only a free/no-code\n' +
    'tool with no interest in hiring, pure discussion, jobs for employees (full-time\n' +
    'in-house roles) unless they would clearly accept an agency.\n\n' +
    'Reply with JSON only, no other text:\n' +
    '{\n' +
    '  "is_lead": true or false,\n' +
    '  "score": 1-10 (10 = ready to hire now, clear need, mentions budget/timeline),\n' +
    '  "need": "what they need, max 12 words",\n' +
    '  "reason": "why this score, max 20 words",\n' +
    '  "reply": "a short Reddit comment to post as a human from the agency: actually\n' +
    '            answer their question first with one useful tip, then a light offer\n' +
    '            to help (e.g. \'happy to chat if you want a second opinion\'). 2-4\n' +
    '            sentences, casual, no links, no emojis, no hard sell. Empty string if\n' +
    '            not a lead."\n' +
    '}\n\n' +
    'Subreddit: r/' + post.subreddit + '\n' +
    'Title: ' + post.title + '\n' +
    'Body:\n' + ((post.body || '').slice(0, 3000) || '(no body)') + '\n';
}

function buildFreelancerPrompt_(post) {
  return 'You qualify sales leads for this business:\n' + CONFIG.agencyProfile + '\n\n' +
    'Below is a project just posted on Freelancer.com. Decide if it is worth this\n' +
    'business placing a bid: real software work it does, a budget that fits the scope,\n' +
    'and a clear enough brief.\n\n' +
    'Not worth it: people looking for a job or posting their own CV, agencies\n' +
    'recruiting subcontractors at tiny rates, budget far too small for the scope,\n' +
    'homework or exam help, fake reviews, scraping or botting that breaks site rules,\n' +
    'work outside what the business does (pure graphic design, data entry, SEO only).\n\n' +
    'Reply with JSON only, no other text:\n' +
    '{\n' +
    '  "is_lead": true or false,\n' +
    '  "score": 1-10 (10 = clear scope, budget fits, a client this business can win),\n' +
    '  "need": "what they need, max 12 words",\n' +
    '  "reason": "why this score, max 20 words; flag budget vs scope",\n' +
    '  "reply": "a bid proposal to paste on Freelancer.com: open with their exact need\n' +
    '            in one line, then how you would approach it (2-3 concrete steps or a\n' +
    '            relevant point), then one clarifying question. 4-6 sentences, plain\n' +
    '            and confident, no generic \'I have read your project\' opener, no\n' +
    '            links, no emojis, no price. Empty string if not a lead."\n' +
    '}\n\n' +
    'Budget: ' + (post.details || '?') + '\n' +
    'Skills: ' + ((post.skills || []).join(', ') || '?') + '\n' +
    'Title: ' + post.title + '\n' +
    'Description:\n' + ((post.body || '').slice(0, 3000) || '(no description)') + '\n';
}

function classify_(post, s) {
  const url = s.baseUrl.replace(/\/+$/, '') + '/chat/completions';
  const options = {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + s.llmKey },
    payload: JSON.stringify({
      model: s.model,
      messages: [{ role: 'user', content: buildPrompt_(post) }],
      temperature: 0.2,
    }),
  };
  for (let attempt = 0; attempt < 3; attempt++) {
    let r;
    try {
      r = UrlFetchApp.fetch(url, options);
    } catch (e) {
      console.log('AI network error: ' + e);
      return null;
    }
    const code = r.getResponseCode();
    if (code === 429 || code >= 500) {
      console.log('AI HTTP ' + code + ', retrying');
      Utilities.sleep(15000 * (attempt + 1));
      continue;
    }
    const text = r.getContentText();
    if (code !== 200) {
      console.log('AI HTTP ' + code + ': ' + text.slice(0, 300));
      return null;
    }
    try {
      const content = JSON.parse(text).choices[0].message.content || '';
      const m = content.match(/\{[\s\S]*\}/);
      const data = JSON.parse(m ? m[0] : content);
      data.score = parseInt(data.score, 10) || 0;
      return data;
    } catch (e) {
      console.log('Could not read AI answer (' + e + '): ' + text.slice(0, 300));
      return null;
    }
  }
  return null;
}

// ================================================================ Discord ===

function ageText_(post) {
  const min = Math.floor((Date.now() - post.created) / 60000);
  return min < 120 ? min + ' min ago' : Math.floor(min / 60) + ' h ago';
}

function sendDiscord_(post, verdict, webhookUrl) {
  const score = verdict ? verdict.score : null;
  const color = score === null ? 0x95A5A6 : score >= 8 ? 0x2ECC71 : 0xF1C40F;
  const desc = verdict
    ? '**Need:** ' + (verdict.need || '') + '\n*' + (verdict.reason || '') + '*'
    : post.body.slice(0, 600) + (post.body.length > 600 ? '…' : '');
  const fields = [
    { name: 'Score', value: score === null ? 'keyword match' : score + '/10', inline: true },
    { name: 'Source', value: post.where || '?', inline: true },
    { name: 'Posted', value: ageText_(post), inline: true },
  ];
  if (verdict && verdict.reply) {
    const reply = String(verdict.reply).replace(/```/g, "'''").slice(0, 1000);
    const label = post.source === 'freelancer' ? '✍️ Draft bid' : '✍️ Draft reply';
    fields.push({ name: label, value: '```\n' + reply + '\n```', inline: false });
  }
  const payload = {
    embeds: [{
      title: post.title.slice(0, 256) || '(no title)',
      url: post.url,
      description: desc.slice(0, 4000) || '(no text)',
      color: color,
      fields: fields,
      footer: { text: (post.details || '').slice(0, 200) || ' ' },
      timestamp: post.created.toISOString(),
    }],
    allowed_mentions: { parse: [] }, // never let a post's text ping @everyone
  };
  const url = webhookUrl + (webhookUrl.indexOf('?') >= 0 ? '&' : '?') + 'wait=true';
  for (let attempt = 0; attempt < 2; attempt++) {
    let r;
    try {
      r = UrlFetchApp.fetch(url, {
        method: 'post', contentType: 'application/json', muteHttpExceptions: true,
        payload: JSON.stringify(payload),
      });
    } catch (e) {
      console.log('Discord error: ' + e);
      return false;
    }
    const code = r.getResponseCode();
    if (code === 429 && attempt === 0) {
      let wait = 2;
      try { wait = Number(JSON.parse(r.getContentText()).retry_after) || 2; } catch (e) { /* keep 2 */ }
      Utilities.sleep(Math.min(wait, 30) * 1000 + 500);
      continue;
    }
    if (code !== 200 && code !== 204) {
      console.log('Discord HTTP ' + code + ': ' + r.getContentText().slice(0, 300));
      return false;
    }
    return true;
  }
  return false;
}

// ================================================================= Sheets ===

function leadRow_(post, verdict, foundIso) {
  return {
    id: post.id, found_at: foundIso, score: verdict ? verdict.score : null,
    source: post.where, details: post.details, title: post.title,
    need: verdict ? verdict.need || '' : '', reason: verdict ? verdict.reason || '' : '',
    url: post.url, reply: verdict ? verdict.reply || '' : '',
  };
}

function appendLead_(d) {
  try {
    const sheet = getSheet_(LEADS_SHEET, LEADS_HEADERS);
    const idCol = LEADS_HEADERS.indexOf('Post ID') + 1;
    const last = sheet.getLastRow();
    if (last > 1) {
      const dup = sheet.getRange(2, idCol, last - 1, 1)
        .createTextFinder(String(d.id)).matchEntireCell(true).findNext();
      if (dup) return true;
    }
    sheet.appendRow([
      new Date(d.found_at || Date.now()),
      d.score === null || d.score === undefined ? '' : Number(d.score),
      // The Python version sends subreddit/author instead of source/details.
      safe_(d.source || 'r/' + d.subreddit), safe_(d.title), safe_(d.need), safe_(d.reason),
      safe_(d.details || 'u/' + d.author), safe_(d.url), safe_(d.reply), 'new', '', safe_(d.id),
    ]);
    sheet.getRange(sheet.getLastRow(), LEADS_HEADERS.indexOf('Status') + 1).setDataValidation(
      SpreadsheetApp.newDataValidation().requireValueInList(STATUSES, true).build());
    return true;
  } catch (e) {
    console.log('Sheet error: ' + e);
    return false;
  }
}

function getSheet_(name, headers, hidden) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
    if (hidden) sheet.hideSheet();
  }
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(headers);
    sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold');
    sheet.setFrozenRows(1);
    if (name === LEADS_SHEET) {
      sheet.setColumnWidth(headers.indexOf('Title') + 1, 320);
      sheet.setColumnWidth(headers.indexOf('Draft reply') + 1, 420);
    }
  } else {
    // Older versions named some columns differently; same positions, new names.
    const top = sheet.getRange(1, 1, 1, headers.length).getValues()[0];
    if (top.join('|') !== headers.join('|') && top[0] === headers[0]) {
      sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    }
  }
  return sheet;
}

// Post text is untrusted: a title starting with "=" would run as a formula.
function safe_(v) {
  const s = v === null || v === undefined ? '' : String(v);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

function loadSeen_() {
  const sheet = getSheet_(SEEN_SHEET, ['Post ID', 'Seen at'], true);
  const seen = {};
  const last = sheet.getLastRow();
  if (last > 1) {
    sheet.getRange(2, 1, last - 1, 2).getValues().forEach(function (r) {
      if (r[0]) seen[r[0]] = r[1] instanceof Date ? r[1].toISOString() : String(r[1]);
    });
  }
  return seen;
}

function saveSeen_(seen) {
  const sheet = getSheet_(SEEN_SHEET, ['Post ID', 'Seen at'], true);
  const cutoff = Date.now() - SEEN_KEEP_HOURS * 3600 * 1000;
  const rows = Object.keys(seen)
    .filter(function (k) { return new Date(seen[k]).getTime() >= cutoff; })
    .map(function (k) { return [k, seen[k]]; });
  const last = sheet.getLastRow();
  if (last > 1) sheet.getRange(2, 1, last - 1, 2).clearContent();
  if (rows.length) sheet.getRange(2, 1, rows.length, 2).setNumberFormat('@').setValues(rows);
}

function logRun_(values) {
  const sheet = getSheet_(RUNS_SHEET, RUNS_HEADERS);
  sheet.insertRowAfter(1);
  sheet.getRange(2, 1, 1, values.length).setValues([values]);
  const max = 501; // keep the last 500 runs
  if (sheet.getLastRow() > max) sheet.deleteRows(max + 1, sheet.getLastRow() - max);
}

// ============================================ Webhook (for the GitHub version) ===
// The Python/GitHub Actions version can post leads here instead: deploy this
// project as a Web app (Execute as: Me, Who has access: Anyone) and put the
// /exec URL in the SHEETS_WEBHOOK_URL secret. Not needed for the Apps Script run.

function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const d = JSON.parse(e.postData.contents);
    if (!d.id || !d.url) return json_({ ok: false, error: 'missing id or url' });
    return json_({ ok: appendLead_(d) });
  } catch (err) {
    return json_({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

function doGet() {
  return json_({ ok: true, message: 'Lead sheet webhook is running.' });
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// ================================================================ Helpers ===

function toast_(msg) {
  console.log(msg);
  try { SpreadsheetApp.getActiveSpreadsheet().toast(msg, 'Lead finder', 8); } catch (e) { /* no UI */ }
}

function showMessage_(msg) {
  console.log(msg);
  try { SpreadsheetApp.getUi().alert('Lead finder', msg, SpreadsheetApp.getUi().ButtonSet.OK); } catch (e) { /* no UI */ }
}
