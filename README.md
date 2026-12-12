# NEEDBRIDGE NEXUS

NEEDBRIDGE is a flat-folder, multi-page marketplace and creator platform prototype. It contains **46 separate HTML screens**; all files are directly inside this `NEEDBRIDGE` directory so the project can be managed from a phone without nested folders.

## Included application workflows

- Account registration, email verification hand-off, login, password recovery and profile editing through Supabase Auth.
- Marketplace requests, provider offers, offer comparison and atomic offer acceptance that creates an order.
- Provider activation, business profiles, public service listings, provider/customer booking creation and booking decisions.
- Order fulfilment states, participant-checked tracking timelines and signed normalized logistics webhooks.
- Project creation, owner-managed milestones and owner-authorized collaborator membership.
- Wallet ledger views, balance calculation from confirmed ledger records, payout reservations and admin payout review.
- Arena posts, creator experiences, publishing and Pro-gated paid-experience purchase intents.
- Free and Pro memberships, pending subscription checkout intents, paid add-on intents, monthly BI add-on entitlement and paid promotion campaign drafts.
- Account-level BI calculations, protected admin summaries, moderation/verification actions and audit records.

The interface uses real database records only. It does not fabricate listings, payment confirmations, wallet balances, courier updates, GPS positions or analytics.

## Technology

- Frontend: separate HTML pages, shared CSS and vanilla JavaScript.
- Backend: Node.js and Express.
- Identity/database: Supabase Auth and PostgreSQL.
- Deployment model: static frontend hosting plus a Node API host.

## Setup

1. Create a Supabase project.
2. Run `database.sql` in the Supabase SQL Editor on a **fresh development/staging project**. The script includes tables, indexes, RLS, auth bootstrap and privileged workflow functions. Review any existing objects before applying it to a populated project.
3. In Supabase Auth, enable email sign-up and configure verification and redirect URLs.
4. Copy `.env.example` to `.env`. Set `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` in the backend environment. The service-role key must never appear in `config.js`, frontend files or GitHub.
5. Set the public Supabase URL, public anon key and deployed API base URL in `config.js`.
6. Run `npm install`, then `npm start`.
7. Deploy `server.js` to a Node host and set the same backend environment variables. Serve the HTML files from a static host.
8. Create the first administrator through the trusted Supabase SQL console. Never add a public admin-registration option.

## Payment and logistics integration contracts

The backend includes normalized, HMAC-SHA256 signed webhook endpoints:

- `POST /webhooks/payments/:provider` using `PAYMENT_WEBHOOK_SECRET` and the `x-nb-signature` header.
- `POST /webhooks/logistics/:provider` using `LOGISTICS_WEBHOOK_SECRET` and the `x-nb-signature` header.

Payment event types currently handled are `subscription.paid`, `arena.purchase.paid`, `addon.paid`, and `payout.paid`. Events require `event_id`, `type`, and `reference`; amount and currency are checked against the pending record. A real payment provider still needs a provider-specific adapter that translates its verified webhook payload into this normalized contract. Do not point a live gateway at this endpoint until its signature format, event mapping, idempotency and failure recovery have been tested against that provider's documentation and sandbox.

Logistics events require `event_id`, `external_reference` (an order or booking ID), and `title`; optional `detail` is added to the tracking timeline. A real courier integration must map its authenticated events into this contract. This is not live GPS tracking; coordinates and courier telemetry are not invented.

## Financial and membership boundaries

- Pro costs **₦3,000 per 30 days**. A checkout intent does not activate Pro; only a verified payment event activates the subscription.
- Business Intelligence is a separate Pro-only add-on at **₦20,000 per 30 days**. BI report access requires both active Pro and an unexpired paid BI add-on.
- Promotion campaigns require Pro and a paid campaign add-on (**₦5,000 per campaign**). The workflow creates a draft; it does not buy advertising inventory or make a campaign live.
- Paid Arena experiences require active Pro and use the creator's listed price. The purchase remains pending until a verified payment event arrives.
- Payout requests are reserved against confirmed ledger credits after existing pending/approved payout reservations. Approval is a review decision; a payout is marked paid only after a verified provider callback.
- The wallet is a transaction ledger and record interface, not custody of customer funds or a licensed stored-value account.

## Production gates still requiring external setup

- Select a payment gateway, complete merchant onboarding, configure credentials and implement/test its provider-specific checkout and webhook adapter.
- Select a logistics provider and map its authenticated events. Live GPS requires an actual provider/device feed.
- Configure real payout rails, reconciliation, refund/dispute policies and applicable Nigerian regulatory/legal review before holding or transferring customer funds.
- Configure production hosting, domain, HTTPS, backups, monitoring, rate limiting, email delivery and file storage.
- Run integration tests against a Supabase staging project. Syntax checks and static package checks do not prove RLS, SQL behavior, webhook delivery, concurrent payout reservations or production security.

## Validation performed for this package

- JavaScript syntax checks: `server.js`, `app.js`, `api.js`, and `auth.js`.
- All 46 HTML entry points checked for a valid page identifier and shared application runtime.
- Screen inventory and flat archive layout checked.
- ZIP integrity checked after packaging.
- No live Supabase integration test was possible because no staging project credentials were supplied.
