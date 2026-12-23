# Cradlewell experts dashboard

A separate website where each Cradlewell expert signs in and sees **only their own** classes, 1-to-1 sessions and
clients, and marks who came. The owner decides who can sign in and which tabs each expert sees.

It reads the Cradlewell app's MySQL database. Experts, clients, classes and bookings are still managed in the
Cradlewell admin dashboard; this dashboard never changes them.

## What experts see

| Tab | Pages | Shown when |
|---|---|---|
| Overview | today's numbers, what is coming up, what is still to mark | always (if allowed) |
| Group classes | Today · Upcoming · Completed | the expert teaches group classes |
| 1-to-1 sessions | Today · Upcoming · Completed | the expert has 1-to-1 sessions |
| Clients | Group · 1-to-1 (only the kinds they teach) | always (if allowed) |

- Whether an expert teaches group classes, 1-to-1 or both comes from their services in the admin dashboard
  (Garbha Samskar, Prenatal Yoga, Postnatal Yoga, and services added with class times, are group classes), and from
  the sessions they already have. Someone who teaches only one kind never sees the other tab.
- **Completed** is where attendance is marked. For someone absent, the expert can ask the care team for a make-up
  class or for one more session in the package. The care team does it in the admin dashboard, then marks it done
  on the owner's **Follow-ups** page.
- Meeting links come from the Cal.com booking (Zoom or Google Meet). A booking with no video link is shown in red.
- Clients appear by name only: no phone numbers or emails.

## What the owner sees

Sign in with an address listed in `OWNER_EMAILS`.

- **Experts**: every expert from the admin dashboard. **Give access** lets one sign in with the email saved there
  (an expert with no email must get one in the admin dashboard first). **Remove** signs them out at once.
- **Permissions**: for each expert, each tab and page: No access, Read, Write or Edit.
  - Read: look only.
  - Write (Completed pages): mark attendance, ask for a make-up.
  - Edit (Completed pages): also change a mark, ask to extend a package.
- **Follow-ups**: make-ups and extensions experts asked for.

## Signing in

Email and a 6-digit code (no passwords). The code is sent by email, works for 10 minutes and once only; 5 wrong
tries end it; at most 5 codes an hour per email. The answer is the same for every email, so nobody can find out who
has access. After signing in, the browser keeps a signed HttpOnly cookie for 30 days; every request checks the
database again, so removing access works at once.

## Run it on your computer

```bash
npm install
cp .env.example .env.local      # then fill it in (see below)
npm run demo-db                 # optional: a demo database (cradlewell_xd_demo) with 6 experts and their sessions
npm start                       # http://localhost:5180
```

For the demo database set `MYSQL_DATABASE=cradlewell_xd_demo`, `OWNER_EMAILS=owner@example.com` and
`XD_DEV_CODES=1` (codes are printed in the terminal instead of emailed). Demo experts: neha@, sowmya@, meera@,
ritu@example.com (with access), kavya@example.com (no access yet), and Pooja (no email).
`npm run demo-db` refuses any database whose name does not end in `_demo` or `_test`.
For a demo you can also set `XD_FIXED_CODE=112233`: then that is the code for every email, every time. Anyone who
knows an expert's email could then sign in as them, so never set it on the live server.

Tests: `npm test` (rules) and `npm run test:e2e` (the whole server against `cradlewell_xd_test`).

## Settings (.env.local)

| Name | What |
|---|---|
| `PORT` | default 5180 |
| `MYSQL_HOST`, `MYSQL_PORT`, `MYSQL_USER`, `MYSQL_PASSWORD`, `MYSQL_DATABASE` | the Cradlewell app's database |
| `MYSQL_SOCKET` | on the live server: MySQL's socket, e.g. /var/run/mysqld/mysqld.sock (used instead of host and port) |
| `OWNER_EMAILS` | owner addresses, comma separated |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` | email for the codes (same as the Cradlewell app) |
| `XD_SECURE_COOKIE=1` | on the live server (behind HTTPS) |
| `XD_SECRET` | made by the server on first start; keep it secret |

## Database user

Give the dashboard its own MySQL user that can only **read** the app's tables and has its own `xd_` tables:

```sql
CREATE USER 'experts_dashboard'@'localhost' IDENTIFIED BY '…a long password…';
GRANT SELECT ON cradlewell.professionals TO 'experts_dashboard'@'localhost';
GRANT SELECT ON cradlewell.customers TO 'experts_dashboard'@'localhost';
GRANT SELECT ON cradlewell.sessions TO 'experts_dashboard'@'localhost';
GRANT SELECT ON cradlewell.custom_services TO 'experts_dashboard'@'localhost';
GRANT CREATE, SELECT, INSERT, UPDATE, DELETE ON cradlewell.xd_access TO 'experts_dashboard'@'localhost';
GRANT CREATE, SELECT, INSERT, UPDATE, DELETE ON cradlewell.xd_attendance TO 'experts_dashboard'@'localhost';
GRANT CREATE, SELECT, INSERT, UPDATE, DELETE ON cradlewell.xd_followups TO 'experts_dashboard'@'localhost';
GRANT CREATE, SELECT, INSERT, UPDATE, DELETE ON cradlewell.xd_codes TO 'experts_dashboard'@'localhost';
```

(MySQL lets you grant on these tables before they exist; the dashboard makes them.)

On its first start the server makes its tables: `xd_access`, `xd_attendance`, `xd_followups`, `xd_codes`.

## Put it live (next to the Cradlewell app)

```bash
cd /srv && git clone https://github.com/Cradlewell/experts-dashboard.git && cd experts-dashboard
npm ci --omit=dev
nano .env.local                 # the settings above, with XD_SECURE_COOKIE=1
pm2 start server.mjs --name experts-dashboard && pm2 save
```

Then point a subdomain (for example experts.cradlewell.com) at port 5180 in nginx, with HTTPS, the same way as the
app. Updating later: `cd /srv/experts-dashboard && git pull && npm ci --omit=dev && pm2 restart experts-dashboard`.
