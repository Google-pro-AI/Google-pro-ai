# AI Pro Pass — Cloudflare edition

Runs entirely on **Cloudflare Pages + Pages Functions + D1** (Cloudflare's database), deployed from **GitHub**.
There's no server to manage: you push to GitHub and Cloudflare deploys.

## What customers get
- One chat assistant called **AI Pro Pass**. Customers never choose an AI and never see which one answered.
- **7 languages**: English, French, Spanish, Turkish, Portuguese, Arabic (right-to-left) and Russian.
  The language is picked from the visitor's country, and other countries get English. A language menu lets anyone switch, and the choice is remembered.
- **Pay with USDT (BEP-20)** through NOWPayments. The app unlocks by itself when the payment is confirmed.

## How the hidden routing keeps costs low (`src/ai.js`, `src/difficulty.js`)
1. **Normal questions** go to free APIs first, then the cheapest level, then the fastest.
2. **Hard questions** go to the strongest level the customer's plan still has budget for: Advanced, then Pro (Plus only).
   A question counts as hard if it contains code or math, is long, uses words like "step by step" or "analyze"
   (in all 7 languages), or the customer says the last answer was wrong.
3. When a plan's monthly Advanced/Pro budget is used up, answers quietly come from Standard/free APIs.
4. If an API fails or doesn't answer within 20 seconds, the next one answers. After 3 errors in a row it's paused for 5 minutes.
- To save more money, raise `hardQuestionScore` in `src/config.js` (default 2). Lower it for better quality.
- The AI is told to say it is "the AI Pro Pass assistant using a mix of leading models" if asked what it is.

## Account sharing (`src/sharing.js`)
- Each account's IPs and devices are recorded (a device is one browser).
- **More than 3 devices in 24 hours** sends an automatic yellow warning, in the customer's language
  (at most one every 24 hours). Change `sharing.maxDevices` in `src/config.js`.
- Only one login can be active at a time.
- In the admin panel (Account sharing tab) you can see the history and send a **yellow card** (logs them out everywhere)
  or a **red card** (suspends the account).
- Clearing cookies or private browsing also looks like a new device. Check the history before you suspend anyone.

---

## Deploy (one time, about 20 minutes)

### 1. Put the code on GitHub
Replace the old AI Pro Pass files in your repository with the contents of this folder, then commit and push.
Never commit `.dev.vars`. It's already in `.gitignore`.

### 2. Create the database
On your computer, in this folder:
```
npm install
npx wrangler login
npx wrangler d1 create aipropass
```
Copy the `database_id` it prints into `wrangler.toml`, then create the tables:
```
npm run db:init
```
Commit and push the updated `wrangler.toml`.

### 3. Connect Cloudflare Pages to GitHub
Go to Cloudflare dashboard → **Workers & Pages** → Create → **Pages** → Connect to Git → pick your repository.
- Framework preset: **None**
- Build command: *(leave empty)*
- Build output directory: **public**

If your current Pages project is already connected to this repository, it simply redeploys with the new code.
Check that **Settings → Bindings** shows the D1 database bound as `DB`. Add it there if it's missing.

### 4. Add your settings
Pages project → **Settings → Variables and Secrets**:

| Name | Type | Value |
|---|---|---|
| `ADMIN_EMAIL` | Text | the email you'll sign up with |
| `ENCRYPTION_KEY` | **Secret** | a long random password. Keep a copy: without it, saved API keys can't be read |
| `NOWPAYMENTS_API_KEY` | **Secret** | from NOWPayments |
| `NOWPAYMENTS_IPN_SECRET` | **Secret** | from NOWPayments → Settings → IPN |
| `MOCK_PAY` | Text | `0` |

Redeploy after changing variables (Deployments → ⋯ → Retry deployment).

### 5. Cloudflare plan
Use the **Workers Paid plan ($5/month)**. The free plan allows only 10 ms of CPU per request,
which secure password hashing at login can exceed. Paid also removes the 100,000 requests/day cap.

### 6. NOWPayments
Add your **USDT BEP-20** payout wallet. The IPN (webhook) URL is set automatically for each payment:
`https://yourdomain.com/api/pay/webhook`. Check the minimum amount for `usdtbsc` is below $3.

### 7. Go live
1. Open `https://yourdomain.com/app`, sign up with your `ADMIN_EMAIL`, then open `/admin`.
2. **AI APIs** tab: add your APIs (start with your Muse key and any official free tiers) and press **Test** on each.
3. Make one real $3 payment and check that it unlocks.

## Test on your computer
```
npm install
npm run db:init:local
cp .dev.vars.example .dev.vars      # then edit it
npm run mock                         # fake AI on http://localhost:4000/v1 (separate terminal)
npm run dev                          # site on http://localhost:8788
```
In `/admin`, add an API with base URL `http://localhost:4000/v1`, any key, and model `ok`
(`fail`, `slow`, `hang` and `ratelimit` simulate problems). To preview a country's language, add `?lang=ar` (or `tr`, `fr`…) to the URL.

## Where to change things
- Prices, plans, limits, device rule, contact details: `src/config.js`
- Any text on the website, in every language: `src/i18n.js`
- Which countries get which language: `src/lang.js`
- What counts as a "hard" question: `src/difficulty.js`

## Before launch
- Replace the refund answer (`faq.a7` in `src/i18n.js`) with your real policy in all languages.
- Add Terms of Use and a Privacy Policy. They must mention that IPs and devices are recorded.
- Only use official free API tiers, and check their terms (some don't allow commercial use).
- Set a monthly spending limit in each AI provider's dashboard.
