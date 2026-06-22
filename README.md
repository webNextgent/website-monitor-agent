# Website Monitor Agent

আপনার সর্বোচ্চ ৫০০টি ওয়েবসাইট প্রতিদিন browser দিয়ে visit করে health, Desktop menu এবং Mobile menu পরীক্ষা করার জন্য একটি self-hosted monitoring system।

## কী কী আছে

- সর্বোচ্চ ৫০০টি website add করা যায়
- Single add, CSV import, XLSX import এবং line-by-line URL paste
- Import preview, invalid URL detection এবং duplicate prevention
- Website edit, pause, activate, delete এবং bulk action
- প্রতিদিন নির্দিষ্ট সময়ে automatic run
- Manual single, selected অথবা all-sites run
- Main website HTTP status, blank page, timeout, SSL/certificate এবং load-time check
- Homepage JavaScript/console error detection
- Desktop menu-তে `Contact` ও `News` আছে কি না
- Mobile hamburger menu খুলে `Contact` ও `News` আছে কি না
- Menu item থাকলে actual link click করে linked page error check
- News subdomain বানায় বা অনুমান করে না; menu-তে থাকা actual URL-ই follow করে
- Missing item হলে `Not added` report
- Error হলে HTTP code ও error detail
- Automatic retry, timeout এবং stale job recovery
- PostgreSQL queue, configurable parallel worker
- Warning/critical screenshot
- Daily combined report, Telegram, Email এবং CSV attachment
- Critical result-এর instant alert
- Run history, website history, search, pagination এবং CSV export
- Password-protected admin dashboard

## Architecture

```text
Admin Dashboard + Daily Scheduler
              |
          PostgreSQL
              |
     Monitoring Job Queue
              |
  Playwright Worker(s), Chromium
              |
Dashboard History + Telegram/Email
```

## Recommended VPS for 500 websites

Starting point:

- 8 vCPU
- 16 GB RAM
- 100 GB SSD
- Ubuntu 24.04
- Docker and Docker Compose

সব website-এর speed, anti-bot settings এবং page size এক নয়। প্রথম production run-এর পর CPU/RAM এবং total completion time দেখে worker concurrency adjust করুন।

## Quick installation

### 1. Files upload করুন

Project folder VPS-এ upload করে folder-এর ভিতরে যান।

```bash
cd website-monitor-agent
```

### 2. Environment file তৈরি করুন

```bash
cp .env.example .env
nano .env
```

অন্তত এগুলো পরিবর্তন করুন:

```env
ADMIN_USER=admin
ADMIN_PASSWORD=use-a-long-random-password
PUBLIC_BASE_URL=https://monitor.yourdomain.com
```

Telegram বা Email চাইলে `.env`-এ সংশ্লিষ্ট credentials দিন।

### 3. Start করুন

```bash
docker compose up -d --build
```

Dashboard:

```text
http://YOUR_SERVER_IP:3000
```

Browser Basic Auth prompt-এ `.env`-এর admin username/password দিন।

## 500-site worker setup

Default worker concurrency `.env` থেকে নিয়ন্ত্রিত হয়:

```env
WORKER_CONCURRENCY=4
```

একটি 8 vCPU / 16 GB VPS-এ শুরুতে দুইটি worker replica এবং প্রতি worker-এ concurrency 4 ব্যবহার করা যায়:

```bash
docker compose up -d --scale worker=2
```

অর্থাৎ প্রায় ৮টি website job parallel চলবে। RAM বেশি ব্যবহার হলে concurrency বা replica কমান।

## Daily schedule

Dashboard-এর **Settings** page থেকে:

- Daily start time
- IANA timezone, যেমন `Asia/Dhaka`
- Instant critical alerts

পরিবর্তন করা যায়। Scheduler প্রতি ৩০ সেকেন্ডে setting পড়ে, তাই app restart প্রয়োজন হয় না।

## Bulk import

Dashboard → **Bulk Import** থেকে তিনভাবে add করা যায়:

1. CSV upload
2. XLSX upload
3. প্রতি লাইনে URL paste

Paste format:

```text
https://site1.com
https://site2.com
India Daily Buzz | https://site3.com
```

CSV/XLSX headers:

```text
Website Name | Website URL
```

Import-এর আগে preview দেখাবে। Already-added, duplicate, invalid এবং 500 limit exceed করা row import হবে না।

## Contact ও News check-এর exact rule

Agent header/navigation area-এর visible menu link খোঁজে।

```text
Desktop Contact
Desktop News
Mobile Contact
Mobile News
```

প্রতিটি result:

- `Added and working`
- `Not added`
- `Added but link has error`
- `Menu could not be opened`

Agent কোনো `news.example.com` URL নিজে তৈরি করে না। Website menu-তে যে URL আছে, সেটি click করে check করে।

## Telegram configuration

BotFather থেকে bot তৈরি করে token এবং target chat ID দিন:

```env
TELEGRAM_BOT_TOKEN=123456:ABCDEF
TELEGRAM_CHAT_ID=123456789
```

Final report-এর সঙ্গে CSV file পাঠানো হয়।

## Email configuration

```env
SMTP_HOST=smtp.example.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=monitor@example.com
SMTP_PASS=your-password
EMAIL_FROM=monitor@example.com
EMAIL_TO=you@example.com
```

## Reverse proxy and HTTPS

`deploy/nginx.conf.example` কপি করে domain ও certificate path অনুযায়ী update করুন। Admin password network-এ নিরাপদ রাখতে dashboard অবশ্যই HTTPS-এর পেছনে চালান।

## Useful commands

```bash
# Status
docker compose ps

# Logs
docker compose logs -f app
docker compose logs -f worker

# Restart
docker compose restart app worker

# Update/rebuild
docker compose up -d --build

# Add another worker replica
docker compose up -d --scale worker=3
```


## Database backup

```bash
docker compose exec -T db pg_dump -U monitor website_monitor > backup-$(date +%F).sql
```

Restore করার আগে system stop করে backup যাচাই করুন।

## Important production notes

- `.env` Git বা public folder-এ upload করবেন না।
- `ADMIN_PASSWORD` অবশ্যই পরিবর্তন করুন।
- Dashboard HTTPS-এর পেছনে রাখুন।
- 500-site প্রথম run low concurrency দিয়ে শুরু করুন।
- Cloudflare/WAF automated Chromium block করলে HTTP 403 report আসতে পারে; monitoring server IP allowlist করা প্রয়োজন হতে পারে।
- Screenshot volume এবং PostgreSQL data নিয়মিত backup/cleanup করুন।
- Contact/News label ইংরেজিতে `Contact`, `Contact Us` বা `News` হিসেবে detect করা হয়।

## Local code validation

```bash
npm install
npm run check
npm audit
```

Docker image এবং project dependency উভয় জায়গায় Playwright `1.61.0` pin করা আছে, যাতে browser executable version mismatch না হয়.
