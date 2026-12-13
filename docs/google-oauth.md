# Connecting Muse to Google

Muse talks to Gmail and Calendar only through Google's own Workspace MCP
servers ([ADR-0003](./adr/0003-google-official-mcp-only.md)):

- `https://gmailmcp.googleapis.com/mcp/v1`
- `https://calendarmcp.googleapis.com/mcp/v1`

They authenticate with OAuth 2.0 and require an OAuth client that Google
classifies as an AI agent. There is no dynamic client registration, so this is a
one-time manual setup.

> **This step is the only one you cannot skip.** Everything else in Muse runs
> against a fake MCP server in tests; these credentials are what make it real.

---

## 0. Before you start

You need:

- A Google account (a personal `@gmail.com` account works in practice; Google
  documents Workspace accounts, so treat consumer support as "reported, not
  promised").
- A Google Cloud project you can create resources in.
- A browser on the same machine as the CLI (for the loopback redirect).

Checkpoint: `gcloud auth list` or the Cloud console opens without errors.

---

## 1. Create (or pick) a Google Cloud project

Console: <https://console.cloud.google.com/projectcreate>

Checkpoint: the project is selected in the console's project picker.

---

## 2. Enable both the product APIs and the MCP services

Gmail needs its normal API **and** its MCP service; Calendar needs only its MCP
service.

```bash
gcloud services enable \
  gmail.googleapis.com \
  gmailmcp.googleapis.com \
  calendarmcp.googleapis.com \
  --project=YOUR_PROJECT_ID
```

Checkpoint: `gcloud services list --enabled --project=YOUR_PROJECT_ID | grep -E 'gmail|calendarmcp'`
lists all three.

---

## 3. Configure the OAuth consent screen

Console: **Google Auth Platform → Branding** (or **APIs & Services → OAuth consent screen**).

- App name: `Muse`
- User support email: your address
- Audience: **External** (Internal is unavailable on personal accounts)
- Contact email: your address

Then **Audience → Test users → Add users**: add the Google account Muse will act for.

Then **Data Access → Add or Remove Scopes**, and paste this list under
"Manually add scopes":

```
https://www.googleapis.com/auth/gmail.readonly
https://www.googleapis.com/auth/gmail.compose
https://www.googleapis.com/auth/gmail.modify
https://www.googleapis.com/auth/calendar.calendarlist.readonly
https://www.googleapis.com/auth/calendar.events.freebusy
https://www.googleapis.com/auth/calendar.events.readonly
https://www.googleapis.com/auth/calendar.events
```

Checkpoint: all seven scopes appear in the Data Access table, and your address
appears under Test users.

> **Token lifetime trap.** While the publishing status is **Testing**, Google
> expires refresh tokens after **7 days**. Muse will stop mid-week with an auth
> error. For personal use, switch **Publishing status** to **In production**
> (Google shows an "unverified app" warning; you are the only user, so you can
> click through it). Re-authorize afterwards.

---

## 4. Create the OAuth clients

Two clients, because the two hosts redirect differently
([ADR-0001](./adr/0001-two-hosts-one-core.md)):

### 4a. Node host — Desktop app client

**Google Auth Platform → Clients → Create client**

- Application type: **Desktop app**
- Name: `Muse CLI`
- **Select "Use this client for an AI-powered agent".**

No redirect URI to enter: Desktop clients accept the loopback
`http://127.0.0.1:8765/callback` that Muse uses.

Copy the **Client ID** and **Client secret**.

### 4b. Worker host — Web application client (only if you deploy)

- Application type: **Web application**
- Name: `Muse Worker`
- Authorized redirect URIs:
  - `https://<your-worker-host>/oauth/callback`
  - `http://127.0.0.1:8765/callback` (used once, below, to mint the Worker's refresh token)
- **Select "Use this client for an AI-powered agent".**

> **A refresh token belongs to the client that issued it.** The token from step 5
> was issued to the Desktop client, so the Worker cannot exchange it with the
> Web client's credentials (`invalid_grant`). Mint a second one below.

Checkpoint (both): the client's row in the Clients table shows the agent flag.
A client without it is refused by the MCP servers with `403` / "caller does not
have permission", no matter which scopes were granted.

---

## 5. Authorize the Node host

```bash
export GOOGLE_CLIENT_ID="....apps.googleusercontent.com"
export GOOGLE_CLIENT_SECRET="..."
npm run muse -- auth
```

Muse prints a URL, waits on `127.0.0.1:8765`, and exchanges the code for:

- an **access token** (an hour at a time),
- a **refresh token**, written to `.mymuse/google-tokens.json` with mode `0600`.

Checkpoint: the browser says "Muse の認可が完了しました", the command prints
`トークンを保存しました`, and `.mymuse/google-tokens.json` exists.

If Google shows `invalid_grant` later, the refresh token is gone (revoked, or the
7-day Testing expiry). Remove Muse at <https://myaccount.google.com/permissions>
and run `mymuse auth` again.

---

## 6. Prove it works, end to end

```bash
npm run muse -- serve
```

In another terminal:

```bash
curl -s localhost:8787/api/motion -X POST -H 'content-type: application/json' -d '{"motion":"digest"}'
sleep 5
curl -s localhost:8787/api/transcript | head -c 600
```

Checkpoint: the transcript shows `gmail__search_threads`, a `send_digest` call,
and — because the digest goes to your own address — exactly one message in your
inbox titled `[Muse] 今日のダイジェスト`.

If instead you see `403` / "caller does not have permission":

1. The client is missing the **AI-powered agent** flag (step 4).
2. A scope is missing (step 3).
3. `gmailmcp.googleapis.com` is not enabled (step 2).

---

## 7. Deploying the Worker host

**First mint a refresh token for the Worker's own client**, using the Web
client's ID/secret (step 4b) and its loopback redirect URI:

```bash
export GOOGLE_CLIENT_ID=<Muse Worker client id>
export GOOGLE_CLIENT_SECRET=<Muse Worker client secret>
npm run muse -- auth --out .mymuse/worker-tokens.json
```

Then deploy:

```bash
npx wrangler secret put GOOGLE_CLIENT_ID        # the WEB client id
npx wrangler secret put GOOGLE_CLIENT_SECRET    # the WEB client secret
npx wrangler secret put GOOGLE_REFRESH_TOKEN    # from .mymuse/worker-tokens.json
npx wrangler secret put MYMUSE_TOKEN            # protects the dashboard/API
npx wrangler secret put MYMUSE_CALLBACK         # https://<your-worker-host>
npx wrangler deploy
```

A Worker cannot show a browser, so it cannot re-consent on its own: if the
refresh token is revoked, repeat the two commands above.

The Worker mints access tokens from the refresh token in
`src/hosts/worker/google-provider.ts` and caches them in the Durable Object's
storage.

---

## Checklist

- [ ] Project created and selected
- [ ] `gmail.googleapis.com`, `gmailmcp.googleapis.com`, `calendarmcp.googleapis.com` enabled
- [ ] Consent screen configured, your address is a test user
- [ ] Seven scopes added under Data Access
- [ ] Publishing status is **In production** (otherwise refresh tokens last 7 days)
- [ ] Desktop client created with **Use this client for an AI-powered agent**
- [ ] `mymuse auth` completed, `.mymuse/google-tokens.json` written
- [ ] `mymuse motion digest` produced one message in your inbox
