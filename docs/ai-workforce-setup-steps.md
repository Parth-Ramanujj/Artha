# AI Workforce — your steps (owner checklist)

Three files work together:

| File | Who it is for |
|---|---|
| this file | **You** — what to do, in order |
| [partner-api.md](partner-api.md) | **Partners** — how to add customers and hire agents |
| [ai-agents-api-guide.md](ai-agents-api-guide.md) | **Developers / coding agents** — how to use one agent key |

---

## A. Test on your laptop (10 minutes)

1. Start the app as usual (`npm run start:dev`) and log in to the dashboard with your admin key.
2. Get your admin key ready (Dashboard → API Keys, or the key you log in with).
3. In PowerShell, from the project folder, run:

   ```powershell
   $env:ARTHA_URL="http://localhost:2785"; $env:ADMIN_KEY="PASTE-YOUR-ADMIN-KEY"; node scripts/workforce-test-setup.mjs
   ```

   It creates **Test Partner** and **Test Customer**, adds ₹1,00,000 test credit, hires **all 8 agents**,
   checks every key and saves everything to **`workforce-test-credentials.json`** in the project folder.
   That file is git-ignored — never commit or share it. Run the script again any time for fresh keys.
4. Open the dashboard → **AI Workforce → Hired**: you will see the 8 hires. **Partners** shows Test Partner.
5. Try a key: open `workforce-test-credentials.json`, copy the `apiKey` of Saarthi, and:

   ```powershell
   curl.exe -X POST http://localhost:2785/api/auth/validate -H "X-API-Key: PASTE-AGENT-KEY"
   ```

6. Give a coding agent the guide and one key:
   > *"Read docs/ai-agents-api-guide.md. Using the agent key in workforce-test-credentials.json (agent
   > `whatsapp`), connect a WhatsApp number by QR, create an active autonomous AI agent, and send a test
   > message. Base URL http://localhost:2785/api."*

Want hires to cost nothing while testing? Switch **Pricing OFF** at the top of AI Workforce. Switch it
back **ON** before real partners start.

## B. One-time setup that only you can do

Some settings are owner-only on purpose. Do these once (per customer where noted) from your dashboard:

| Agent | What you set up | Where |
|---|---|---|
| 📞 Vani | Twilio number + voice keys (once for everyone) | AI Calling → Setup / Providers |
| 🎯 Arjun | Persona, product and which WhatsApp number to send from (per customer) | Sales Agent → Settings |
| ⭐ Kirti | Pick the customer's Google locations and switch on (per customer, after they connect Google) | Google Business → Settings |
| 💬 Saarthi | Publish a workflow when the customer wants it live | Workflows |
| 📣 Mira | Comment-reply rules, Meta Ads, YouTube | Social Automation |
| 🛒 Nidhi | Nothing: the customer fills in Seller Hub | Seller Hub |

Also on the server (Render → Environment), once:
- Google sign-in for Kirti: `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GOOGLE_OAUTH_REDIRECT_URI`
- AI replies: the Groq key the AI assistant already uses

## C. Go live on Render

1. **Render → Environment: make sure `MAIN_DATABASE_TYPE=postgres` is set.** Without it every API key is
   lost on each restart and all partner and customer keys stop working.
2. Commit and push this branch (`feat/deal-contact-link` auto-deploys in 3–5 minutes).
3. Run the test script once against production to prove it works, then pause the test partner:

   ```powershell
   $env:ARTHA_URL="https://artha-qniz.onrender.com"; $env:ADMIN_KEY="PASTE-YOUR-ADMIN-KEY"; node scripts/workforce-test-setup.mjs
   ```

   Then Dashboard → AI Workforce → Partners → Test Partner → Edit → untick **Active**.
4. Make sure **Pricing is ON**.

## D. Add a real partner

1. AI Workforce → **Partners → Add partner**: name, contact, max customers, discount (or fixed prices),
   which agents they may sell. Copy the **partner API key** (shown once).
2. Partner pays you (UPI etc.) → **Top up** their wallet with that amount.
3. Send them: the partner key + **partner-api.md** + **ai-agents-api-guide.md**.
4. Each time they hire an agent you see it in **Hired** (Sold by = partner) and the wallet goes down.
5. Anything changes? **Edit** the partner: limits, prices, agents, pause — it applies immediately.
   Key leaked? **New key**, then pause and un-pause as needed.

## E. Sell directly (no partner)

AI Workforce → **Agents → Hire** → pick the customer's workspace, plan and price → copy the agent key
and give it to the customer together with **ai-agents-api-guide.md**.
