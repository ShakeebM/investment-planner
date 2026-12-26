# Investment Planner

**Live:** https://planner-production-cef79f3b.up.railway.app

A web app where anyone can create an account, connect their own investment sources, and plan toward goals:

- **Tickertape**: each person signs in on Tickertape's own page (OAuth). The app asks only for read access
  (`market_data portfolio`), never `trade`.
- **Any other MCP server**: add its HTTPS address with OAuth sign-in, an access token, or no sign-in, then pick
  the tool that lists holdings and which fields hold the name, value, cost and so on. Tools that look like they
  change data (place orders, delete…) are refused.
- **Holdings typed in or imported from CSV**: gold bonds, FDs, PPF, insurance plans, property, anything else.
  Monthly instalments roll forward automatically. Equity holdings can carry a sector and company size, so they
  count in the dashboard's sector and company-size breakdowns alongside Tickertape and other MCP servers.
- **Mutual fund statements**: the detailed CAS PDF from CAMS or KFintech (password usually your PAN). The PDF and
  password are read once and never stored.
- **Goals**: target in today's money with inflation, a date or a number of years, and either an amount set aside
  for the goal or all current holdings. Each goal shows the path chart, milestones, scenarios, the monthly amount
  needed and an optional "each month into" split across funds. The Goals page totals the monthly amount across
  goals and warns when several goals count the same money.
- **Next steps** checklist, long-term projection, data export and account deletion.
- Installable as a phone or desktop app (PWA).

## Run it on your computer

```sh
npm install
npm start            # http://localhost:8780
npm test             # 24 tests: accounts, data isolation, CSV and CAS import, goals, MCP, address blocking
```

Locally, the app keeps its database and a generated secret key in `var/` (git-ignored). Tickertape sign-in
works on `http://localhost:8780` because the sign-in page sends you back to the same address.

To try an MCP server running on your own machine, start with `ALLOW_PRIVATE_MCP=1 npm start`.
**Never set that on a public server**: it would let any user make the server call internal addresses.

## Move the old single-page planner in

Sign up in the app, then:

```sh
node scripts/import-old-planner.js --email you@example.com --file ../data/portfolio.js [--browser planner-browser-data.json]
```

It copies the goal plans (with their "each month into" tables), the holdings Tickertape cannot see and the
"Next steps" list. Goals added on the old planner's Goals card and ticked steps were kept only in that browser:
press **Export browser data** under the old Goals card to save them, and pass the file with `--browser`.
Running it twice adds nothing twice. Tickertape figures are not copied: connect Tickertape in the app.

## Put it online

### Railway

1. Create a project from this repository (or run `railway up` from a clone). Railway builds the `Dockerfile`.
2. Add a **volume** mounted at `/data`, and the variables `APP_SECRET` (see `.env.example`), `TRUST_PROXY=1` and
   `RAILWAY_RUN_UID=0` (Railway volumes are owned by root, so the app needs root to write its database).
3. Generate a domain under **Networking**, then set `APP_URL` to it, e.g. `https://your-app.up.railway.app`.
   Railway sets `PORT` itself; `railway.json` points its health check at `/healthz`.

### Anywhere else

Any host that runs a Docker container with a persistent disk works (Render, Fly.io, Railway, a VPS).

1. Build and run the image with a disk mounted at `/data`:
   `docker build -t planner . && docker run -p 8780:8780 -v planner-data:/data --env-file .env planner`
2. Set the variables in `.env.example`. `APP_URL` must be the public `https://` address and `APP_SECRET` a long
   random string that never changes.
3. Put it behind HTTPS (most hosts do this for you) and set `TRUST_PROXY=1`.
4. Back up `/data/app.db`. It holds every user's data; the tokens and snapshots inside are encrypted with `APP_SECRET`,
   so keep the secret separate from the backups.

Run a single instance: the database is SQLite and the login rate limits are kept in memory.

## How data is protected

- Passwords: scrypt. Sessions: random tokens, stored hashed, in `HttpOnly`, `SameSite=Lax` (and `Secure` on https) cookies.
- Requests that change data must come from the app's own pages (Origin check).
- Sign-in tokens, API keys and portfolio snapshots are encrypted (AES-256-GCM) in the database. Tokens are never sent to the browser.
- MCP server addresses must be `https://` and may not resolve to private, local or cloud-metadata addresses; each
  connection and redirect is checked when it is made.
- Every query is scoped to the logged-in user; tests check that one user cannot read or change another's data.
- Strict Content-Security-Policy; values from connected servers are only ever shown as text.
- Logging out removes the session; changing the password signs out other devices; deleting the account deletes everything.

## Not built yet

- **Password reset by email.** There is no email sending, so a forgotten password cannot be recovered yet.
  Add an email provider (e.g. Postmark, SES) before opening sign-up widely.
- **Email verification** and **two-factor login**.
- **NSDL/CDSL statements** (demat CAS) and the CAMS summary CAS: only the detailed CAMS/KFintech CAS is read.
  For demat holdings, connect Tickertape or import your broker's CSV.
- One Tickertape connection per account.

Nothing in the app gives investment advice or places orders.

## License

MIT, see [LICENSE](LICENSE). This app is not investment advice.
