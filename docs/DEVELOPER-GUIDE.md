# KinDesk — Developer Guide
## From live MVP to production platform · July 2026

This guide is the engineering companion to the Deep-Dive Whitepaper. It maps the current MVP, defines the V2 production architecture, and provides schemas, API contracts, code patterns, and a 12-week roadmap. It is written so a two-engineer team can execute it without further product input.

---

# 1 · The MVP as it stands (what you're inheriting)

**Repo:** github.com/matthewbarnes1/kindesk · **Live:** kindesk.vercel.app

- **Shape:** one self-contained Express app (`api/index.js`, ~300 lines), server-rendered HTML via template literals, inline CSS design system, zero client-side JS beyond forms.
- **State:** SQLite via Node's built-in `node:sqlite` (zero native deps). On Vercel the DB lives in `/tmp` — per-instance, ephemeral, reseeded on cold start. Fine for demo; replaced in V2.
- **Model (V1):** `families` (slug-keyed), `meds`, `appts`, `tasks`, `docs` (status of the 7-item drill), `updates`. Access = possession of the family slug URL. The read-only Brief is the same data, narrower render.
- **What's deliberately absent:** accounts, notifications, uploads, payments, multi-recipient. These are V2 — designed below, not bolted on.

**Inheritance rule:** keep the MVP's two virtues — *instant first value* and *boring technology* — at every stage. Every V2 feature must degrade gracefully to "the desk still works as a shared page."

---

# 2 · Target architecture (V2 production)

## 2.1 · Stack decision

| Layer | Choice | Rationale |
|---|---|---|
| Runtime & framework | **Next.js 15 (App Router) on Vercel** | Server components fit the "calm pages" product; one deploy target already proven in this project; hiring pool |
| Database | **Postgres (Neon)** | Serverless-friendly, branching for preview envs, real durability — the /tmp-SQLite era ends here |
| ORM & migrations | **Drizzle** | SQL-first, types without ceremony, painless migrations |
| Auth | **Magic links (custom, ~200 lines) or Auth.js email provider** | Passwordless matches the audience (think 58-year-old Anchor); no password-breach surface |
| Email | **Resend** (transactional + digests) | React-email templates, solid deliverability |
| SMS (phase 2 of V2) | **Twilio** | Refill alerts convert dramatically better by SMS; behind a per-family toggle |
| Background jobs | **Vercel Cron → /api/jobs/*** endpoints + Postgres-backed queue table | No extra infra; jobs are idempotent SQL scans (see §6) |
| File storage (doc uploads) | **Cloudflare R2 or Vercel Blob**, client-side encrypted (§7) | Cheap, simple, encryption story stays clean |
| Payments | **Stripe** (Billing for consumer, Invoicing/seats for employer) | §9 |
| Observability | **Sentry + Axiom (logs) + BetterStack (uptime)** | Small-team defaults |
| E2E/CI | **Playwright + GitHub Actions** | Extends the smoke-suite pattern already used in this codeathon |

**Migration path:** stand up Next.js app alongside the Express MVP; port page-by-page (the MVP's server-rendered HTML translates almost 1:1 to server components); dual-run with the MVP as `/legacy` until parity; cut DNS. Estimated: within Weeks 1–3 of the roadmap (§12).

## 2.2 · Repository layout

```
kindesk/
  app/                     # Next.js App Router
    (marketing)/           # landing, pricing, whitepaper
    f/[slug]/              # family desk (server components)
    f/[slug]/brief/        # read-only brief
    api/
      auth/                # magic-link issue + verify
      jobs/                # cron-invoked: reminders, digests, escalations
      stripe/webhook/
      orgs/                # employer endpoints
  db/
    schema.ts              # Drizzle schema (source of truth, §3)
    migrations/
  lib/                     # auth, mail, sms, crypto, audit helpers
  emails/                  # react-email templates
  tests/
    smoke.spec.ts          # ports scripts/smoke.js pattern to Playwright
  legacy/                  # the Express MVP until parity
```

---

# 3 · Data model V2 (Drizzle/SQL)

Principles: (a) *members are people, families are teams*; (b) *every care recipient is a first-class entity* (Mom AND Dad); (c) *employer linkage touches seats, never content*; (d) *append-only audit for anything a sibling could dispute*.

```sql
-- identity & membership -----------------------------------------------------
CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         citext UNIQUE NOT NULL,
  name          text NOT NULL DEFAULT '',
  phone         text,                          -- E.164, for SMS opt-in
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE families (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug          text UNIQUE NOT NULL,          -- keeps V1 URLs working
  name          text NOT NULL DEFAULT 'Our family',
  plan          text NOT NULL DEFAULT 'free',  -- free|plus|sponsored|benefit
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE memberships (
  user_id       uuid REFERENCES users(id) ON DELETE CASCADE,
  family_id     uuid REFERENCES families(id) ON DELETE CASCADE,
  role          text NOT NULL DEFAULT 'member',   -- owner|member|viewer
  PRIMARY KEY (user_id, family_id)
);

CREATE TABLE invites (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  family_id     uuid NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  email         citext NOT NULL,
  role          text NOT NULL DEFAULT 'member',
  token         text UNIQUE NOT NULL,             -- single-use, 7-day expiry
  invited_by    uuid REFERENCES users(id),
  expires_at    timestamptz NOT NULL,
  accepted_at   timestamptz
);

-- care domain ----------------------------------------------------------------
CREATE TABLE recipients (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  family_id     uuid NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  display_name  text NOT NULL,                    -- "Mom (Eleanor, 81)"
  notes         text NOT NULL DEFAULT ''
);

CREATE TABLE meds (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_id  uuid NOT NULL REFERENCES recipients(id) ON DELETE CASCADE,
  name          text NOT NULL,
  dose          text NOT NULL DEFAULT '',
  schedule      text NOT NULL DEFAULT '',
  refill_on     date,
  active        boolean NOT NULL DEFAULT true,
  updated_by    uuid REFERENCES users(id),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE appointments (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_id  uuid NOT NULL REFERENCES recipients(id) ON DELETE CASCADE,
  title         text NOT NULL,
  starts_at     timestamptz NOT NULL,
  location      text NOT NULL DEFAULT '',
  claimed_by    uuid REFERENCES users(id),        -- null = the amber banner
  notes         text NOT NULL DEFAULT ''
);

CREATE TABLE tasks (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  family_id     uuid NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  recipient_id  uuid REFERENCES recipients(id),
  title         text NOT NULL,
  assignee      uuid REFERENCES users(id),
  status        text NOT NULL DEFAULT 'open',     -- open|done
  due_on        date,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE doc_items (                          -- the document drill
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_id  uuid NOT NULL REFERENCES recipients(id) ON DELETE CASCADE,
  kind          text NOT NULL,                    -- poa_financial|proxy|insurance|medlist|contacts|finances|access
  status        text NOT NULL DEFAULT 'missing',  -- missing|in_progress|secured
  location_note text NOT NULL DEFAULT '',
  file_id       uuid,                             -- optional encrypted upload
  UNIQUE (recipient_id, kind)
);

CREATE TABLE updates (                            -- visit notes feed
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  family_id     uuid NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  recipient_id  uuid REFERENCES recipients(id),
  author_id     uuid REFERENCES users(id),
  body          text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- sharing, notifications, audit ----------------------------------------------
CREATE TABLE share_tokens (                       -- the Brief
  token         text PRIMARY KEY,                 -- 128-bit urlsafe
  family_id     uuid NOT NULL REFERENCES families(id) ON DELETE CASCADE,
  scope         text NOT NULL DEFAULT 'brief',
  revoked_at    timestamptz
);

CREATE TABLE notification_prefs (
  user_id       uuid REFERENCES users(id) ON DELETE CASCADE,
  family_id     uuid REFERENCES families(id) ON DELETE CASCADE,
  channel       text NOT NULL DEFAULT 'email',    -- email|sms|both|none
  digest        boolean NOT NULL DEFAULT true,
  PRIMARY KEY (user_id, family_id)
);

CREATE TABLE notifications (                      -- outbox + idempotency
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  family_id     uuid NOT NULL,
  user_id       uuid,
  kind          text NOT NULL,                    -- refill_t7|refill_t1|appt_unclaimed_t48|digest|invite
  subject_id    uuid,                             -- med/appt id
  dedupe_key    text UNIQUE NOT NULL,             -- e.g. 'refill_t1:MEDID:2026-07-23'
  sent_at       timestamptz
);

CREATE TABLE audit_log (
  id            bigserial PRIMARY KEY,
  family_id     uuid NOT NULL,
  actor_id      uuid,
  action        text NOT NULL,                    -- 'med.update', 'doc.secured', ...
  entity        text NOT NULL,
  entity_id     uuid,
  diff          jsonb,
  at            timestamptz NOT NULL DEFAULT now()
);

-- employer motion (content-free by construction) -------------------------------
CREATE TABLE orgs (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name          text NOT NULL,
  domain        citext,                           -- self-serve verification
  plan_seats    integer NOT NULL DEFAULT 0,
  stripe_customer_id text
);

CREATE TABLE benefit_seats (
  org_id        uuid REFERENCES orgs(id) ON DELETE CASCADE,
  user_id       uuid REFERENCES users(id) ON DELETE CASCADE,
  activated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, user_id)
);
-- NOTE: no org→family path exists. Employer reporting joins orgs→benefit_seats→users
-- and COUNTS memberships; it can never SELECT family content. Enforce with a
-- dedicated read-only DB role for the reporting service lacking grants on care tables.
```

**Migration from V1:** V1 slugs map onto `families.slug`; each V1 family gets one `recipients` row from `care_name`; V1 tables copy across with a `recipient_id` backfill. Ship a one-shot `scripts/migrate-v1.ts`.

---

# 4 · AuthN & AuthZ

## 4.1 · Magic links (the whole flow)

```ts
// lib/auth.ts — issue
export async function sendLoginLink(email: string, redirect = '/desk') {
  const token = crypto.randomBytes(32).toString('base64url');
  await db.insert(loginTokens).values({
    tokenHash: sha256(token),                    // store hash, never the token
    email: email.toLowerCase(),
    redirect,
    expiresAt: addMinutes(new Date(), 15),
  });
  await resend.emails.send({
    to: email, from: 'KinDesk <hello@kindesk.app>',
    subject: 'Your KinDesk sign-in link',
    react: LoginLinkEmail({ url: `${BASE}/api/auth/verify?token=${token}` }),
  });
}

// /api/auth/verify — redeem (single-use, constant-time compare via hash lookup)
// on success: create session row, set httpOnly SameSite=Lax cookie 'kd_session'
// (32-byte random id referencing sessions table; 30-day sliding expiry)
```

Design notes: store token *hashes*; 15-minute expiry; single-use (delete on redeem); throttle issuance (3/email/hour); sessions in Postgres so revocation is a DELETE. No passwords anywhere, which is both a security posture and a support-load decision for this demographic.

## 4.2 · Authorization matrix

| Action | owner | member | viewer | brief token |
|---|---|---|---|---|
| Read desk | ✓ | ✓ | ✓ | brief subset only |
| Edit meds/appts/tasks/docs/updates | ✓ | ✓ | — | — |
| Claim appointment/task | ✓ | ✓ | — | — |
| Invite / change roles | ✓ | — | — | — |
| Billing, delete family | ✓ | — | — | — |

Implement as one `can(actor, action, family)` helper called in every server action — never inline role checks. All V1 slug-URL desks continue to work as "legacy open" until the owner claims the family (first magic-link login attaches ownership, then the desk requires membership).

## 4.3 · Invites

Owner enters email → `invites` row + email with single-use token → recipient authenticates (magic link doubles as signup) → membership created, invite consumed. Nudge surface: any unclaimed appointment renders "Invite someone who can take this" inline.

---

# 5 · API design

Server Actions for in-app mutations; REST endpoints where cron, Stripe, or future mobile need them. Contract sketch:

```
POST /api/auth/link            {email}                    → 204 (always, no user enumeration)
GET  /api/auth/verify?token=   →302 session cookie

GET  /api/families/:id         → desk aggregate (auth: member)
POST /api/families             {name}                     → family + owner membership
POST /api/families/:id/invites {email, role}
POST /api/invites/:token/accept

POST /api/recipients           {familyId, displayName, notes}
POST /api/meds                 {recipientId, name, dose, schedule, refillOn}
PATCH /api/meds/:id            {...}                      → audit_log diff
POST /api/appointments         {recipientId, title, startsAt, location}
POST /api/appointments/:id/claim                          → sets claimed_by = session user
POST /api/tasks /:id/claim /:id/done
PUT  /api/doc-items/:recipientId/:kind {status, locationNote}
POST /api/updates              {familyId, recipientId?, body}

GET  /api/brief/:token         → brief JSON/HTML (no auth)
POST /api/jobs/reminders       (cron; header X-Cron-Secret)
POST /api/jobs/digest          (cron weekly)
POST /api/stripe/webhook
GET  /api/orgs/:id/report      → {seats, activatedSeats, weeklyActiveFamilies}  // counts only
```

Conventions: UUIDs everywhere; ISO-8601; errors as `{error: {code, message}}`; every mutation writes `audit_log`; idempotency keys accepted on POSTs from jobs.

---

# 6 · The reminder engine (V2's beating heart)

One idempotent scan, run hourly by Vercel Cron. The `notifications.dedupe_key` UNIQUE constraint makes retries safe.

```ts
// /api/jobs/reminders — invoked hourly
export async function runReminders() {
  const today = new Date();

  // 1 · Refills: T-7 and T-1
  for (const horizon of [7, 1]) {
    const due = await db.execute(sql`
      SELECT m.id, m.name, m.refill_on, r.display_name, r.family_id
      FROM meds m JOIN recipients r ON r.id = m.recipient_id
      WHERE m.active AND m.refill_on = (CURRENT_DATE + ${horizon})::date`);
    for (const med of due.rows) {
      const key = `refill_t${horizon}:${med.id}:${med.refill_on}`;
      if (await alreadySent(key)) continue;
      await fanOutToFamily(med.family_id, {
        kind: `refill_t${horizon}`, subjectId: med.id, dedupeKey: key,
        render: (u) => RefillEmail({ user: u, med }),
      });
    }
  }

  // 2 · Unclaimed appointments at T-48h → escalate to every member
  const unclaimed = await db.execute(sql`
    SELECT a.*, r.family_id, r.display_name FROM appointments a
    JOIN recipients r ON r.id = a.recipient_id
    WHERE a.claimed_by IS NULL
      AND a.starts_at BETWEEN now() + interval '47 hours' AND now() + interval '49 hours'`);
  // fanOut with kind 'appt_unclaimed_t48', CTA = one-click claim link (signed URL)

  // 3 · Weekly digest handled by /api/jobs/digest (Sunday 16:00 family-local):
  //     upcoming week's appts, refills, open tasks, latest updates. The digest is
  //     also a retention surface: families with digests ON churn measurably less.
}
```

Channel selection per `notification_prefs`; SMS (Twilio) reserved for refill_t1 and unclaimed_t48 — the two alerts where immediacy pays for itself. Every email footer: one-click per-kind unsubscribe (CAN-SPAM/CASL) that writes prefs, never a suppression-list mystery.

**One-click claim from email:** signed short-lived URL (`/a/claim?sig=…`) that authenticates the member via session *or* a scoped action token — claiming must work from a phone lock screen in two taps; this single flow drives the claim-rate KPI.

---

# 7 · Privacy & security engineering

- **Encryption:** TLS everywhere; Postgres encryption at rest (Neon default); optional doc uploads encrypted client-side with a per-family key (WebCrypto AES-GCM; key derived from a family passphrase and *never sent to the server* — server stores ciphertext + wrapped keys only). This keeps KinDesk out of the business of readable POAs.
- **Employer blindness, enforced structurally:** reporting service uses a DB role with GRANTs only on `orgs`, `benefit_seats`, `users(id)`, `memberships(family_id)` — content tables are unreadable at the permission layer, not the code-review layer.
- **Audit log:** every mutation on meds/docs (the dispute-prone tables) records actor + JSON diff; surfaced in-app as "History" per item. Sibling trust is a feature.
- **Session & app hardening:** httpOnly SameSite=Lax cookies; CSRF tokens on non-GET (Next Server Actions include origin checks — verify, don't assume); rate limits (auth 3/hr/email, mutations 60/min/user); strict CSP (self + Stripe + Resend assets); dependency audit in CI.
- **Data lifecycle:** export = one-click JSON + printable binder; deletion = soft-delete 14 days then hard-delete including R2 objects and audit (published SLA); backups: Neon PITR 7 days + nightly logical dump to R2 (encrypted, 30-day retention).
- **HIPAA stance in code:** direct-to-family = not covered; keep clinical fields out of the schema (no diagnosis columns — notes are free text by design). Enterprise/BAA tier flips on: SSO, key-scoped encryption, extended audit retention, and a signed BAA — the schema above already supports all of it, which is the point of designing it now.
- **Abuse cases to test explicitly:** brief-token brute force (128-bit random + rate limit), invite-token reuse, cross-family IDOR on every endpoint (the `can()` helper + Playwright suite in §11), removed-member session revocation.

---

# 8 · Employer benefit module

1. **Org onboarding:** self-serve — HR lead signs up, verifies company domain (DNS TXT or invoice email), buys seats (§9). No eligibility file needed at launch: employees activate with work email (`@domain` match → seat row). Eligibility-file automation (SFTP CSV) is an enterprise-tier add-on.
2. **Employee activation:** work email → magic link → personal email swap encouraged post-activation (benefits outlive jobs; seat stays while employed, family desk is the user's forever).
3. **Reporting (content-free):** activated seats, % of seats with ≥2-member families, weekly-active families, reminder volume — counts only, minimum cohort size 20 (below that, show "—") to prevent small-team deanonymization.
4. **Offboarding:** seat removal on census sync or manual; family desk downgrades to consumer free with a 60-day Plus grace period and a tasteful "keep Plus for $8/mo" prompt — the benefit motion feeds the consumer funnel on exit.

---

# 9 · Payments (Stripe)

- **Consumer:** Stripe Billing; products `family_plus_monthly` ($8) / `family_plus_annual` ($79); 14-day trial no card; paywall = reminder limits + binder export + multi-recipient.
- **Advisor sponsored:** Billing with `quantity = desks`, $99/yr each; advisor dashboard lists sponsored desks (names entered by advisor, content never visible).
- **Employer:** seat subscription `benefit_seat_monthly` ($3, min 100) with quantity updates on census change; annual invoicing via Stripe Invoicing for >1k seats.
- **Webhook handling (the only Stripe code that matters):**

```ts
// /api/stripe/webhook — verify signature, then:
switch (event.type) {
  case 'checkout.session.completed':   // attach stripe ids → family/org, set plan
  case 'customer.subscription.updated':// plan/seat changes → families.plan, orgs.plan_seats
  case 'customer.subscription.deleted':// downgrade path with grace period
  case 'invoice.payment_failed':       // dunning email day 0/3/7, downgrade day 14
}
// Rules: idempotent by event.id (store processed ids); never trust client-side
// success pages for entitlement; entitlements read ONLY from DB plan columns.
```

---

# 10 · PWA & mobile strategy

Phase 1: installable PWA — manifest + service worker, offline-cached read views (the Brief and med list must open in a dead zone at a hospital), Web Push for reminders on Android/desktop. Phase 2 (post-PMF): Capacitor wrapper for App Store presence and iOS push, reusing the web app wholesale. Native rewrite is a V4 luxury decision, not a default.

---

# 11 · Testing & quality

- **Unit (Vitest):** `can()` matrix, reminder date math (DST edges — refill on clocks-change weekend), dedupe-key generation, gap analysis of digest content.
- **Integration:** job endpoints against a Neon branch DB; Stripe webhooks via `stripe trigger`.
- **E2E (Playwright), porting the codeathon smoke-suite pattern:** the golden path *create desk → add med with refill tomorrow → invite sibling (mailhog capture) → sibling claims appointment → run reminders job → assert exactly one refill_t1 notification → brief renders without auth → export binder*. Plus the abuse suite: cross-family IDOR attempts on every route, expired/duplicate token redemption, brief-token 404 behavior.
- **CI (GitHub Actions):** typecheck → unit → integration (Neon branch per PR) → E2E → deploy preview; main merges auto-deploy (the pipeline this project already exercises).
- **Seed realism:** keep the Eleanor demo family as the canonical seed/fixture — it doubles as the marketing demo and the test fixture, one source of truth.

---

# 12 · Twelve-week roadmap

| Weeks | Milestone | Ships |
|---|---|---|
| 1–2 | **Foundation** | Next.js app, Drizzle schema, Neon, magic-link auth, V1-data migration script, legacy dual-run |
| 3–4 | **Membership** | Invites, roles, `can()`, claimed families, audit log, history UI on meds/docs |
| 5–6 | **The pulse** | Reminder engine (refill T-7/T-1, unclaimed T-48), one-click claim links, notification prefs, weekly digest |
| 7 | **Money** | Stripe consumer billing, paywall (reminder limits + binder), dunning |
| 8 | **Binder & Brief v2** | PDF binder export, emergency wallet card, brief token revocation/regeneration |
| 9 | **Multi-recipient + uploads** | recipients UI ("Mom & Dad"), encrypted doc uploads |
| 10 | **Benefit alpha** | org onboarding, domain verify, seat activation, content-free report, seat billing |
| 11 | **Hardening** | abuse-suite green, rate limits, CSP, deletion SLA, load test (10k-family synthetic), SOC 2 gap list |
| 12 | **Launch** | PWA/manifest/push, marketing checklists live, advisor-gifting page, Product Hunt / community launch |

Post-launch backlog, ordered: SMS channel · bereavement mode · concierge-partner escalation hooks · eligibility-file automation · SSO · Spanish localization (large caregiver population, near-zero competition).

---

# 13 · Conventions & environment

```
# .env (see .env.example)
DATABASE_URL=            # Neon pooled
SESSION_SECRET=          # 32B random
RESEND_API_KEY=
TWILIO_ACCOUNT_SID= TWILIO_AUTH_TOKEN= TWILIO_FROM=
STRIPE_SECRET_KEY= STRIPE_WEBHOOK_SECRET=
CRON_SECRET=             # shared secret for /api/jobs/*
R2_* =                   # uploads bucket
BASE_URL=https://kindesk.app
```

Code conventions: server components by default, client components only for forms with optimistic claim UX; all times stored UTC, rendered in the family's timezone (`families.tz`, default America/New_York — add the column in migration 2); currency in cents; no clinical vocabulary in schema or copy ("notes", never "symptoms"). Commit style and PR checks as configured in CI; every PR gets a Neon branch + Vercel preview, so product review happens on real data shapes.

---

*This guide plus the Deep-Dive Whitepaper are the complete build-and-business package for KinDesk V2. The MVP taught us the product's soul is calm shared visibility; V2's only job is to give it a pulse (reminders), a memory (accounts + audit), and a business (Stripe + seats) — without losing the calm.*
