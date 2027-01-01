# Cradlewell experts dashboard

A separate website where each Cradlewell expert signs in and sees **only their own** classes, 1-to-1 sessions and
clients, sees who came (attendance fills itself in; experts do not mark it), and can change, cancel or add their own sessions. Every active expert with an email in the
admin dashboard can sign in and do everything on their own dashboard; the Cradlewell team can block one in the admin
dashboard (Experts page).

It uses the Cradlewell app's MySQL database. Experts, clients and services are still managed in the Cradlewell admin
dashboard. The one app table this dashboard writes to is `sessions`, when an expert changes, cancels or adds one of
their own sessions; each such change is listed in the admin dashboard (Expert changes).

## What experts see

Every expert sees every tab (a tab for a kind they do not teach is simply empty):

| Tab | Pages |
|---|---|
| Overview | Today, This week, This month or a custom range: group classes, 1-to-1 sessions, client bookings, completed sessions, present and absent. Each card opens its own screen listing just those (Present and Absent list each person) |
| Group classes | Today · Upcoming · Completed |
| 1-to-1 sessions | Today · Upcoming · Completed |
| Clients | Group · 1-to-1 |
| My times | weekly hours like Cal.com's availability page (each day on or off, with its ranges), and **Specific dates** (a date with its own hours, or unavailable; it replaces that day's weekly hours, saved for the app as `professionals.date_slots`), for experts on the Cradlewell calendar; the same hours read from Cal.com, read only, for the rest; for an expert whose booking link is on HashCal (`https://cal.hashboard.in/<name>/<page>`), that page's weekly times and session length, read only (changed in HashCal) |

- **Today** lists all of today's classes and sessions. Once a class has ended it shows how many booked, came and
  were absent; **See who came** opens the names, each present or absent.
- **Completed** is a table, one row per class (date and time, class, booked, came, absent, not marked). Clicking a
  class opens everyone who booked it, with whether they came. 1-to-1 sessions are a table too, attendance in each row.
- **Upcoming** is a table too: date, time, class (and how many booked) or client, and the meeting link to copy or
  open. **Change** opens the date, start, end and meeting link to change, and **Cancel this class** (or session).
  For a group class the change is for everyone booked into it. Today's classes and sessions that have not ended have
  **Change** too. Change and Cancel both work until an hour before the start.
- **Upcoming** and **Completed** have From and To dates (a calendar), right of the sub-tabs, to show only those days: up to 60 days ahead
  on Upcoming, 60 days back on Completed. Long lists come in pages: 10, 15, 50, 75 or 100 rows a page (the browser
  remembers the choice), with page numbers.
- Meeting links come from the Cal.com booking (Zoom or Google Meet). A booking with no video link is shown in red.
- **Clients** has Active (a session still to come; shown first) and Completed (every booking done, with the last
  session). Clicking a client opens their sessions: each one that has ended with whether they came,
  then what is still to come, each with **Change** (move or cancel it for this client only). Experts cannot add
  sessions. Clients appear by name only: no phone numbers or emails.
- Changes go straight into the app's `sessions` table: cancelling sets the status to `cancelled`, the app's own way
  (no row is deleted). The dashboard does not email the client or change Cal.com: the admin dashboard's **Expert
  changes** page lists each change for that.

### Messages

Experts chat with the clients who have a session with them today (India time) on the Messages tab; the menu badge
counts unread messages from them only. A name search sits on top. Text, photos (JPG, PNG, WebP), PDFs and Word files up to 10 MB. It uses the Cradlewell app's
own chat tables (chat_messages, chat_files; the Cradlewell server makes them), so the family reads and answers in the app
(Appointment details → Message). The Cradlewell server deletes messages and files 48 hours after they were sent.

## Managed in the Cradlewell admin dashboard

There is no owner sign-in here. The Cradlewell team does this in the admin dashboard:

- **Experts** page: each expert's **Experts dashboard** column. Every active expert with an email can sign in;
  **Block** signs one out at once and keeps them out (someone who left, say), **Unblock** lets them back. Making an
  expert inactive also stops them. Each expert's **Cal.com API key** is saved in their profile (Edit expert →
  Calendar); with it, My times shows and saves their Cal.com hours.
- **Expert changes** page: sessions experts moved, cancelled or added here: when, who, the session, what it was and
  what it is now. Tell the client (and update Cal.com if needed), then **Mark done**.

## Signing in

Email and password. Every expert starts with the default password **`expert@123`**
(`XD_DEFAULT_PASSWORD` changes it). Until they change it, a banner asks them to: **Change password** at the bottom
left (current password, then the new one twice; at least 8 characters). Only a salted scrypt hash is kept
(`xd_passwords`); a new password signs out their other browsers.

**Forgot password?** on the sign-in page asks for the email and sends a link to it (`<XD_PUBLIC_URL>/#reset=…`). The
link opens a page to type the new password twice; it works once, for 1 hour, at most 3 links an hour per email. Then
they sign in with the new password. This needs email set up (`SMTP_…`).

Wrong passwords: the same answer for an unknown email and a wrong password, so nobody can find out who can sign in;
after 8 wrong passwords for one email it waits 15 minutes. After signing in, the browser keeps a signed HttpOnly
cookie for 30 days; every request checks the database again, so blocking an expert works at once.

Anyone who knows an expert's email and the default password can sign in as them until they change it: ask every
expert to change it on their first sign-in.

## Run it on your computer

```bash
npm install
cp .env.example .env.local      # then fill it in (see below)
npm run demo-db                 # optional: a demo database (cradlewell_xd_demo) with 7 experts and their sessions
npm start                       # http://localhost:5180
```

For the demo database set `MYSQL_DATABASE=cradlewell_xd_demo` and
`XD_DEV_CODES=1` (emails, such as Forgot password links, are printed in the terminal instead of sent). Demo
experts: neha@, sowmya@, meera@, ritu@, kavya@, anjali@example.com (password `expert@123`), and Pooja (no email, so she cannot).
`npm run demo-db` refuses any database whose name does not end in `_demo` or `_test`.

Tests: `npm test` (rules) and `npm run test:e2e` (the whole server against `cradlewell_xd_test`).

## Settings (.env.local)

| Name | What |
|---|---|
| `PORT` | default 5180 |
| `MYSQL_HOST`, `MYSQL_PORT`, `MYSQL_USER`, `MYSQL_PASSWORD`, `MYSQL_DATABASE` | the Cradlewell app's database |
| `MYSQL_SOCKET` | on the live server: MySQL's socket, e.g. /var/run/mysqld/mysqld.sock (used instead of host and port) |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` | email for Forgot password links (same as the Cradlewell app) |
| `XD_SECURE_COOKIE=1` | on the live server (behind HTTPS) |
| `XD_BEHIND_PROXY=1` | behind nginx on the same server: the sign-in limits count each visitor by the address nginx passes on (only on connections from this machine, so someone reaching port 5180 directly cannot fake it) |
| `XD_SECRET` | made by the server on first start; keep it secret |
| `XD_PUBLIC_URL` | the dashboard's address, e.g. https://experts.cradlewell.com (Forgot password links point to it; Zoom and Google send experts back to it) |
| `ZOOM_…`, `GOOGLE_…`, `XD_AUTO_DEMO` | optional: attendance from Zoom and Google Meet (below) |

## Database user

Give the dashboard its own MySQL user that can **read** the app's tables, **change and add** rows in `sessions` (for
experts' own session changes), and has its own `xd_` tables:

```sql
CREATE USER 'experts_dashboard'@'localhost' IDENTIFIED BY '…a long password…';
GRANT SELECT ON cradlewell.professionals TO 'experts_dashboard'@'localhost';
GRANT UPDATE (work_days, slots, day_slots, date_slots) ON cradlewell.professionals TO 'experts_dashboard'@'localhost';
GRANT SELECT ON cradlewell.customers TO 'experts_dashboard'@'localhost';
GRANT UPDATE (version) ON cradlewell.customers TO 'experts_dashboard'@'localhost';
GRANT SELECT, UPDATE ON cradlewell.meta TO 'experts_dashboard'@'localhost';
GRANT SELECT, INSERT, UPDATE ON cradlewell.sessions TO 'experts_dashboard'@'localhost';
GRANT SELECT ON cradlewell.custom_services TO 'experts_dashboard'@'localhost';
GRANT UPDATE (group_class) ON cradlewell.custom_services TO 'experts_dashboard'@'localhost';
GRANT SELECT, INSERT, UPDATE ON cradlewell.chat_messages TO 'experts_dashboard'@'localhost';
GRANT SELECT, INSERT ON cradlewell.chat_files TO 'experts_dashboard'@'localhost';
GRANT CREATE, SELECT, INSERT, UPDATE, DELETE ON cradlewell.xd_access TO 'experts_dashboard'@'localhost';
GRANT CREATE, SELECT, INSERT, UPDATE, DELETE ON cradlewell.xd_attendance TO 'experts_dashboard'@'localhost';
GRANT CREATE, SELECT, INSERT, UPDATE, DELETE ON cradlewell.xd_passwords TO 'experts_dashboard'@'localhost';
GRANT CREATE, SELECT, INSERT, UPDATE, DELETE ON cradlewell.xd_resets TO 'experts_dashboard'@'localhost';
GRANT CREATE, SELECT, INSERT, UPDATE, DELETE ON cradlewell.xd_changes TO 'experts_dashboard'@'localhost';
GRANT CREATE, SELECT, INSERT, UPDATE, DELETE ON cradlewell.xd_hours TO 'experts_dashboard'@'localhost';
GRANT CREATE, SELECT, INSERT, UPDATE, DELETE ON cradlewell.xd_calkeys TO 'experts_dashboard'@'localhost';
GRANT CREATE, SELECT, INSERT, UPDATE, DELETE ON cradlewell.xd_meetings TO 'experts_dashboard'@'localhost';
GRANT CREATE, SELECT, INSERT, UPDATE, DELETE ON cradlewell.xd_connections TO 'experts_dashboard'@'localhost';
GRANT CREATE, SELECT, INSERT, UPDATE, DELETE ON cradlewell.xd_links TO 'experts_dashboard'@'localhost';
GRANT CREATE, SELECT, INSERT, UPDATE, DELETE ON cradlewell.xd_busy TO 'experts_dashboard'@'localhost';
GRANT CREATE, SELECT, INSERT, UPDATE, DELETE ON cradlewell.xd_joins TO 'experts_dashboard'@'localhost';
GRANT CREATE, SELECT, INSERT, UPDATE, DELETE ON cradlewell.xd_reminders TO 'experts_dashboard'@'localhost';
GRANT CREATE, SELECT, INSERT, UPDATE, DELETE ON cradlewell.xd_identity TO 'experts_dashboard'@'localhost';
GRANT CREATE, SELECT, INSERT, UPDATE, DELETE ON cradlewell.xd_push_subs TO 'experts_dashboard'@'localhost';
GRANT CREATE, SELECT, INSERT, UPDATE, DELETE ON cradlewell.xd_push_sent TO 'experts_dashboard'@'localhost';
GRANT CREATE, SELECT, INSERT, UPDATE, DELETE ON cradlewell.xd_push_key TO 'experts_dashboard'@'localhost';
```

For the Cradlewell calendar (below), an existing install also needs the `professionals` UPDATE, `customers` UPDATE,
`meta`, `xd_links` and `xd_busy` lines: My times saves days and times where the app reads them and
tells the app to load again; meeting links are saved in the session and the family's app told. The Cradlewell app's own
database user reads `xd_busy` (it has every right on its database already).

An existing install needs the two new lines before it runs this version: the `xd_changes` grant (the server makes
that table when it starts, so without it the server cannot start) and `INSERT, UPDATE` on `sessions` (without it,
an expert who tries to change a session is told the server is not allowed to yet).

For attendance from Zoom and Google Meet, an existing install also needs the `xd_meetings` and `xd_connections` lines.
Without them the dashboard works as before, attendance is just not filled in by itself, and experts see no Connect
buttons (the server says so when it starts).

For Join-link attendance, an existing install also needs the `xd_joins` line. For reminder emails to experts, the
`xd_reminders` line (without it the server says reminders are off and everything else works). For browser
notifications, the three `xd_push_` lines (the same: without them they are off). For the email-change check, the
`xd_identity` line: when the admin dashboard gives an expert profile a new email, the previous person's password,
connected Zoom/Google and reminder browsers stop, and the new person sets a password with Forgot password.

(MySQL lets you grant on these tables before they exist; the dashboard makes them.)

On its first start the server makes its tables: `xd_access` (experts blocked in the admin dashboard), `xd_attendance`,
`xd_changes`, `xd_passwords`, `xd_resets`, `xd_meetings` (meetings checked on Zoom or Google Meet), `xd_links` (meetings
it made), `xd_busy` (times experts are busy in their Google Calendar), `xd_connections`
(each expert's connected Zoom or Google account, its tokens encrypted with a key made from `XD_SECRET`), `xd_joins`
(families who tapped their session's Join link, with the email they registered), `xd_reminders` (reminder emails sent), `xd_identity` (each expert's email when last seen),
`xd_push_subs` (browsers experts turned reminders on in), `xd_push_sent` (browser notifications sent) and `xd_push_key`
(the server's own key for them, the private half encrypted with a key made from `XD_SECRET`).

## Reminder emails to experts

Ten minutes before each online session, the expert gets an email with the session, who booked it and the meeting
link (their own link, not the family's Join link). A group class is one email. It uses the same `SMTP_` settings as
the Forgot password links; without them reminders are off. Only experts who may sign in get them.

## Browser notifications to experts

On the Overview, an expert clicks **Turn on** under "Get a reminder before each session" and allows notifications.
Ten minutes before each online session, that browser then shows "Lactation Consultation starts in 10 minutes" with
who booked it and a **Join** button that opens their meeting, even when the dashboard is closed (the browser itself
must be running; on a phone, it wakes it like an app). While the dashboard is open, a bar at the top shows the same
reminder. Signing out turns it off in that browser. Each browser is turned on separately (up to 10 per expert).

- Works in Chrome, Edge and Firefox on computers and Android. On an iPhone, only after the expert adds the dashboard
  to the home screen (Share → Add to Home Screen) and opens it from there.
- Needs the live dashboard on HTTPS (as in "Put it live"); on your computer, http://localhost works.
- Nothing to set up: the server makes its own key the first time. Changing `XD_SECRET` makes a new one, and experts
  click Turn on again.
- The push services of Google, Mozilla, Apple and Microsoft carry the message, encrypted so only that browser can read
  it. The server only ever sends to those services.

## The Join link

Every confirmed online session gets its own Join link, `<XD_PUBLIC_URL>/join/<token>`, and the server writes it into
the session (`joinUrl`) every minute, so the app's **Join** button opens it instead of the bare meeting link. The link
is the family's own (only their signed-in app shows it), so there is nothing to type. It opens 5 minutes before the
start and closes at the end.

- The Join page asks for the camera and microphone (**Allow camera and microphone**, with a preview), then
  **Join now** opens the meeting and marks them **present** (shown as "Joined from the app"; nobody can change it).
  Those who never press it are marked **absent** by themselves as soon as the session ends (`auto:nojoin`, shown as
  "Didn't join"), for yesterday's and today's sessions, even when the link was never shared. Zoom or Google Meet,
  when connected (below), replace it with who really came.
- **Experts do not mark attendance**: the dashboard only shows it (older marks experts made stay as they are).
- Cal.com's own video room (`app.cal.com/video/…`) opens from Join now like a Zoom or Meet link.
- No meeting link yet: the page says it is waiting for the teacher and opens as soon as the link is shared.
- Each Join now is kept (`xd_joins`).

### Sharing a class link on the day (yoga)

A yoga teacher (any group class) can paste the meeting link a few minutes before the class: on **Group classes →
Today**, each of today's classes has **Meeting link for everyone booked**. Paste the Zoom or Google Meet link, press
**Share link** and confirm. It is saved in every booking of that class (the dashboard never replaces it) and each
family's app is told, so their Join session opens it. The card then shows **Link shared** and how many have joined
so far; **Change link** shares a new one.
- Set `XD_PUBLIC_URL` on the live server, or the links point to localhost.

## Attendance from Zoom and Google Meet

Optional. When it is on, the server looks at each class and 1-to-1 session about 10 minutes after it ends, asks Zoom
or Google Meet who joined, and fills in attendance:

- **Present**: someone booked joined (matched by email, or else by name: "Divya S." matches "Divya Sharma") and stayed
  long enough: 30 minutes of a 1-hour (or longer) class, 20 of a 45-minute one, 10 of a shorter one. Rejoins are added up.
- **Absent**: everyone else booked: they left early, or did not join, or joined under a name that could not be
  matched ("iPhone", a phone number). The class shows who joined but was not matched, with their minutes.
- A class or session without a Zoom or Meet link (or one Zoom or Google has no record of) keeps what Join now gave.
- It never changes a mark someone already made, only the absent put in when nobody pressed Join now.
- If Zoom or Google has no record yet, it looks again (15, 30, 45 … minutes later, about 7 hours in all).

Only meetings whose link has a Zoom meeting ID (`zoom.us/j/…`) or a Meet code (`meet.google.com/abc-defg-hij`) can be
looked up; a personal Zoom link (`zoom.us/my/…`) cannot. Only names and minutes are kept (`xd_meetings`), no emails.

Whose Zoom or Google it reads: the expert's own account if they connected it (best, below), else a company account
(further below), else nothing and attendance comes from Join now only.

### Each expert connects their own account (best)

Each expert has their own Zoom or Google account (yoga: Zoom; everything else: Google). On their **Overview** they press
**Connect Zoom** or **Connect Google**, sign in, and allow access. That is all: an expert added in the
admin dashboard later does the same, with no change to `.env.local` and no restart. They can **Disconnect** there at any
time; if Zoom or Google stops the connection (a changed password, access removed), it says "Stopped working" and they
press **Connect again**.

Set up once (the buttons show only for the apps set up here):

1. `XD_PUBLIC_URL`: the dashboard's address, e.g. `https://experts.cradlewell.com` (on your computer you can leave it out:
   `http://localhost:5180` is used).
2. **Zoom**: on [marketplace.zoom.us](https://marketplace.zoom.us), Develop → Build App → **General app**, "User-managed".
   - Redirect URL for OAuth and the OAuth allow list: `<XD_PUBLIC_URL>/api/oauth/zoom/callback`.
   - Scopes: `user:read:user`, `meeting:read:list_past_instances`, `report:read:list_meeting_participants`, and for
     the Cradlewell calendar (making the meetings) `meeting:write:meeting`, `meeting:read:meeting`,
     `meeting:update:meeting`, `meeting:delete:meeting`.
   - Put its Client ID and Client Secret in `.env.local` as `ZOOM_OAUTH_CLIENT_ID`, `ZOOM_OAUTH_CLIENT_SECRET`.
   - Until Zoom has reviewed and published the app, only users on your own Zoom account can connect: use the app's
     "Local test" / "Beta test" options for the experts, or submit it for review.
   - Each expert's Zoom needs a paid plan (Pro or up): free Zoom keeps no list of who joined.
3. **Google**: in Google Cloud Console, turn on the **Google Meet REST API** and the **Google Calendar API**. OAuth
   consent screen: add the scopes `https://www.googleapis.com/auth/meetings.space.readonly` (who joined),
   `https://www.googleapis.com/auth/calendar.events` (the meeting, the family's invite, and busy times: only the
   times of the expert's own events and invites they accepted are read, never titles or who else is invited). Credentials → OAuth client of type **Web application**,
   authorised redirect URI `<XD_PUBLIC_URL>/api/oauth/meet/callback`. Put its ID and secret in `.env.local` as
   `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`.
   - Until Google verifies the app, add each expert's Google email under "Test users", and they see an "unverified
     app" warning (Advanced → continue). For a Google Workspace account, make the consent screen "Internal" instead.
   - In "Testing" mode Google ends the connection after 7 days; publish the app ("In production") to keep it.
4. Restart once. The server's log says which apps experts can connect.

The tokens are kept encrypted in `xd_connections` with a key made from `XD_SECRET`: keep `XD_SECRET` the same, or every
expert has to connect again.

### The Cradlewell calendar (instead of Cal.com)

In the admin dashboard, an expert's **Calendar** is either **Cradlewell calendar** or **Cal.com**. On the Cradlewell
calendar:

- **Times.** **My times** looks like Cal.com's availability page. **Weekly hours**: each day on or off, with one or
  more ranges (9:00am – 12:00pm, + for another, × to remove), and a copy button to give other days the same hours.
  **Session length** (15 minutes to 2 hours) turns the ranges into the start times the app books from: 9:00am –
  12:00pm at 1 hour gives 9:00, 10:00 and 11:00. **Save** saves the week. Days off (leave) are set by the Cradlewell team in the admin dashboard.
  Each weekday's start times are saved in `professionals.day_slots` (`work_days` and `slots` are kept too, for older
  app versions); the ranges as typed are kept in `xd_hours`, so they show back the same. The app offers families those times, minus what is booked, what the care team keeps free, and
  the times the expert is busy in their own Google Calendar (copied every 10 minutes into `xd_busy`: times only, never
  what the events are).
- **Yoga times.** Prenatal and postnatal yoga run at the times the Cradlewell team sets in the admin dashboard (one
  timetable per class, `custom_services.group_class`), on any weekday (the app picks the days by the number of classes
  bought). A yoga teacher's weekly hours may not simply drop one of those times. When the hours she changed or added
  can hold the class (6:30 pm taken out of Monday, 7–8 pm put in), Save asks **Move your Prenatal Yoga class?**, with
  the new time to pick and how many booked classes move with it. **Move class and save** changes the class time the
  app shows families, adds the new time to her hours on every class day, and moves each class booked at the old time
  (as Change does; families' apps reload). **Keep my hours** changes nothing. When no changed hours can hold it, the
  save is refused, naming the class (e.g. "Prenatal Yoga at 6:30 pm on Wednesdays"). Hours that never covered a class
  are left alone.
- **On Cal.com.** Each expert has their own Cal.com account. The Cradlewell team saves an expert's Cal.com API key (from
  that expert's Cal.com → Settings → Developer → API keys) in the admin dashboard, in their profile (Edit expert →
  Calendar); experts cannot add or remove one. With a key, My times shows the schedule their booking link's event uses,
  with Weekly hours and the event's **Session length** to change (date overrides already in Cal.com are kept as they are),
  and **Save** writes them to Cal.com (a new length is for bookings from then on; booked sessions keep their times). The admin dashboard checks the key first (it must be for the account in their booking link); it is kept in
  `professionals.cal_key` and never sent to any page. (`xd_calkeys`, where the old owner login kept keys, is no longer read.) A Cradlewell key in `CAL_API_KEY` works too, for any
  expert whose link is on that one account. Without a key: the same Weekly hours, read only, worked out from the next
  four weeks of their Cal.com free times, and **Edit in Cal.com**.
- **Booked sessions first.** Turning off a day or removing a time where families have booked is refused:
  the page lists those sessions, each with **Reschedule**, and the change saves once they are moved. Group classes keep
  their own fixed times. If the care team changes the days or times in the admin form, the per-day times are cleared
  and the admin's times apply to every working day.
- **Meeting links.** Every minute the dashboard makes the meeting of each new booking in the expert's own account:
  a Google Calendar event with a Meet link, the family invited by email (Google sends the invite and its reminders),
  or a Zoom meeting for yoga. A group class gets one meeting for everyone in it (no invites; the link is in the app).
  The link is saved in the session, so the family's app, this dashboard and the attendance check all use it. When a
  session is moved the meeting moves (the family gets Google's update); when it is cancelled the meeting is removed.
- **Before the expert connects**, bookings have no meeting link yet (the app's placeholder): the expert's Overview
  asks them to connect.
- Cal.com bookings, and a session the expert gave a link of their own (Change), are never touched.

### A company account that hosts the meetings

**Zoom** (a paid plan, Pro or up, on the account that hosts the meetings: the free plan keeps no list of who joined):

1. Sign in to [marketplace.zoom.us](https://marketplace.zoom.us) as an admin of that Zoom account. Develop → Build App →
   **Server-to-Server OAuth App**.
2. Scopes: `meeting:read:list_past_instances:admin` and `report:read:list_meeting_participants:admin` (on older Zoom
   accounts: `meeting:read:admin` and `report:read:admin`). Activate the app.
3. Put its Account ID, Client ID and Client Secret in `.env.local` as `ZOOM_ACCOUNT_ID`, `ZOOM_CLIENT_ID`,
   `ZOOM_CLIENT_SECRET`, and restart.

It covers every user in that Zoom account. Experts with their own separate Zoom accounts are not covered.

**Google Meet**, one of:

- **Google Workspace** (best: covers every expert's meetings). In Google Cloud Console: turn on the **Google Meet REST
  API**, make a service account and a JSON key for it. In the Workspace Admin console → Security → API controls →
  Domain-wide delegation: add the service account's client ID with the scope
  `https://www.googleapis.com/auth/meetings.space.readonly`. Set `GOOGLE_SERVICE_ACCOUNT_FILE` to the key's path. It reads
  each meeting as the expert (their email in the admin dashboard must be their Workspace account), or as
  `GOOGLE_MEET_AS` when one account hosts all the meetings.
- **One Google account** (Gmail too) that hosts all the meetings. In Google Cloud Console: turn on the **Google Meet
  REST API**, set up the OAuth consent screen, and make an OAuth client of type **Desktop app**. Put its
  `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `.env.local`, run `npm run google-token` and sign in as that account.
  It adds `GOOGLE_REFRESH_TOKEN`.

Restart after changing these. The server says on start which apps are on; problems are written to its log.

**Demo**: with the demo database, `XD_AUTO_DEMO=1` makes up who joined each class and session (the same every time),
so you can see it working without Zoom or Google keys. It is ignored for any database whose name does not end in
`_demo` or `_test`.

## Put it live (next to the Cradlewell app)

```bash
cd /srv && git clone https://github.com/Cradlewell/experts-dashboard.git && cd experts-dashboard
npm ci --omit=dev
nano .env.local                 # the settings above, with XD_SECURE_COOKIE=1
pm2 start server.mjs --name experts-dashboard && pm2 save
```

Then point a subdomain (for example experts.cradlewell.com) at port 5180 in nginx, with HTTPS, the same way as the
app. Updating later: `cd /srv/experts-dashboard && git pull && npm ci --omit=dev && pm2 restart experts-dashboard`.
