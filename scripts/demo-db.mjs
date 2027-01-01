// Makes a DEMO database to try the dashboard on your own computer: a few experts, clients and sessions around today,
// in the same table shapes as the Cradlewell app. Usage: npm run demo-db
//
// It only ever writes to a database whose name ends in _demo or _test (default: cradlewell_xd_demo), and it empties
// that database's tables first. It never touches the real Cradlewell database.
import mysql from 'mysql2/promise';
import { config } from '../server/db.mjs';
import { connect, close } from '../server/db.mjs';
import { nowIST, addDays } from '../lib/time.mjs';

export async function makeDemo(database = process.env.MYSQL_DATABASE || 'cradlewell_xd_demo', { quiet = false } = {}) {
  if (!/_(demo|test)$/.test(database)) throw new Error(`Refusing to write demo data to "${database}": the name must end in _demo or _test.`);
  const c = config();
  const admin = await mysql.createConnection({ host: c.host, port: c.port, user: c.user, password: c.password, dateStrings: true });
  await admin.query(`CREATE DATABASE IF NOT EXISTS \`${database}\``);
  await admin.query(`USE \`${database}\``);
  // The Cradlewell app's tables, with the columns this dashboard reads and writes (made again each time: they are
  // emptied anyway, and an older demo database lacks newer columns).
  for (const t of ['leaves', 'meta', 'sessions', 'customers', 'professionals', 'custom_services', 'chat_files', 'chat_messages']) await admin.query(`DROP TABLE IF EXISTS ${t}`);
  for (const sql of [
    `CREATE TABLE IF NOT EXISTS professionals (id VARCHAR(20) PRIMARY KEY, kind ENUM('expert','nurse') NOT NULL, name VARCHAR(80) NOT NULL, role VARCHAR(30) NOT NULL DEFAULT 'consultant',
      designation VARCHAR(80) NOT NULL, email VARCHAR(120) NULL, active TINYINT(1) NOT NULL DEFAULT 1, cal_url VARCHAR(255) NULL, cal_key VARCHAR(255) NULL, mode VARCHAR(60) NULL, services JSON NULL,
      work_days JSON NULL, slots JSON NULL, day_slots JSON NULL, date_slots JSON NULL, sort_order INT NOT NULL DEFAULT 0, sample TINYINT(1) NOT NULL DEFAULT 0)`,
    `CREATE TABLE IF NOT EXISTS customers (id VARCHAR(20) PRIMARY KEY, name VARCHAR(80) NOT NULL, mobile VARCHAR(20) NULL, email VARCHAR(120) NULL, version INT NOT NULL DEFAULT 1)`,
    `CREATE TABLE IF NOT EXISTS meta (k VARCHAR(40) PRIMARY KEY, v BIGINT NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS leaves (id INT AUTO_INCREMENT PRIMARY KEY, pro_id VARCHAR(20) NOT NULL, from_date DATE NOT NULL, to_date DATE NOT NULL,
      reason VARCHAR(120) NOT NULL DEFAULT 'Leave', kind ENUM('leave','absence') NOT NULL DEFAULT 'leave', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX (pro_id), FOREIGN KEY (pro_id) REFERENCES professionals(id) ON DELETE CASCADE)`,
    `CREATE TABLE IF NOT EXISTS sessions (id VARCHAR(40) PRIMARY KEY, booking_id VARCHAR(30) NOT NULL, customer_id VARCHAR(20) NOT NULL, pro_id VARCHAR(20) NOT NULL,
      service_id VARCHAR(40) NOT NULL, title VARCHAR(120) NOT NULL, date DATE NOT NULL, start CHAR(5) NOT NULL, end CHAR(5) NOT NULL, mode VARCHAR(10) NOT NULL,
      status VARCHAR(20) NOT NULL, data JSON NOT NULL, INDEX (pro_id, date))`,
    `CREATE TABLE IF NOT EXISTS custom_services (id VARCHAR(40) PRIMARY KEY, name VARCHAR(60) NOT NULL, short VARCHAR(30) NOT NULL DEFAULT '', about TEXT NULL,
      postpartum JSON NULL, options JSON NULL, group_class JSON NULL, active TINYINT(1) NOT NULL DEFAULT 1, removed TINYINT(1) NOT NULL DEFAULT 0)`,
    // The Cradlewell server's chat (the Messages tab).
    `CREATE TABLE IF NOT EXISTS chat_messages (id INT AUTO_INCREMENT PRIMARY KEY, customer_id VARCHAR(20) NOT NULL, nurse_id VARCHAR(20) NOT NULL, sender VARCHAR(6) NOT NULL,
      body VARCHAR(1000) NOT NULL, at_ms BIGINT NOT NULL, read_ms BIGINT NULL, delivered_ms BIGINT NULL, edited_ms BIGINT NULL, pinned_ms BIGINT NULL, deleted_ms BIGINT NULL,
      INDEX chat_pair (customer_id, nurse_id, id), INDEX chat_nurse (nurse_id))`,
    `CREATE TABLE IF NOT EXISTS chat_files (message_id INT PRIMARY KEY, name VARCHAR(160) NOT NULL, type VARCHAR(120) NOT NULL, size INT NOT NULL, data MEDIUMBLOB NOT NULL)`,
  ]) await admin.query(sql);
  await admin.query(`INSERT INTO meta (k, v) VALUES ('version', 1)`);
  process.env.MYSQL_DATABASE = database;
  await connect(); // the dashboard's own xd_ tables
  for (const t of ['xd_access', 'xd_attendance', 'xd_changes', 'xd_meetings', 'xd_connections', 'xd_links', 'xd_busy', 'xd_hours', 'xd_calkeys', 'xd_passwords', 'xd_resets', 'xd_joins', 'xd_reminders', 'xd_identity', 'xd_push_subs', 'xd_push_sent']) await admin.query(`DELETE FROM ${t}`);

  const experts = [
    // Neha is on the Cradlewell calendar (no Cal.com link): My times sets her hours and her yoga class times.
    ['CW-E-101', 'Neha R.', 'Yoga Instructor', 'neha@example.com', 'Online (Zoom)', ['prenatal-yoga', 'postnatal-yoga'], null],
    ['CW-E-102', 'Sowmya P.', 'Garbha Samskar Educator', 'sowmya@example.com', 'Online (Google Meet)', ['garbha-samskar'], 'https://cal.com/sowmya-garbha'],
    ['CW-E-103', 'Meera S.', 'Lactation Consultant', 'meera@example.com', 'Online (Google Meet)', ['lactation'], 'https://cal.com/meera-lactation'],
    ['CW-E-104', 'Kavya M.', 'Psychologist', 'kavya@example.com', 'Online (Zoom)', ['mental-wellness'], 'https://cal.com/kavya-wellness'],
    ['CW-E-105', 'Ritu A.', 'Childbirth Educator', 'ritu@example.com', 'Online (Google Meet)', ['childbirth-class', 'birth-prep'], 'https://cal.com/ritu-birth'],
    ['CW-E-106', 'Pooja V.', 'Baby Massage Trainer', null, 'Online (Zoom)', ['baby-massage'], 'https://cal.com/pooja-massage'],
    ['CW-E-107', 'Anjali P.', 'Nutritionist', 'anjali@example.com', 'Online (Google Meet)', ['nutrition', 'starting-solids', 'nutrition-class'], 'https://cal.com/anjali-nutrition'],
  ];
  for (const [i, [id, name, designation, email, mode, services, cal]] of experts.entries()) {
    await admin.query('INSERT INTO professionals (id, kind, name, designation, email, mode, services, cal_url, work_days, slots, sort_order) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      [id, 'expert', name, designation, email, mode, JSON.stringify(services), cal, '[1,2,3,4,5,6]', '["10:00","11:00","15:00"]', i]);
  }
  await admin.query(`INSERT INTO custom_services (id, name, group_class) VALUES ('childbirth-class','Childbirth Class',?), ('baby-massage','Baby Massage',?), ('birth-prep','Birth Preparation',NULL), ('nutrition-class','Pregnancy Nutrition Class',?)`,
    [JSON.stringify({ days: [0, 4], start: '19:00', end: '20:00' }), JSON.stringify({ days: [3], start: '17:00', end: '18:00' }), JSON.stringify({ days: [2, 5], start: '18:00', end: '19:00' })]);
  // The yoga timetables as the admin dashboard saves them (Neha changes them on My times, Class times).
  await admin.query(`INSERT INTO custom_services (id, name, short, postpartum, options, group_class) VALUES ('prenatal-yoga','Prenatal Yoga','Prenatal Yoga','[]','[]',?), ('postnatal-yoga','Postnatal Yoga','Postnatal Yoga','[]','[]',?)`,
    [JSON.stringify({ days: [1, 2, 3, 4, 5], start: '08:00', end: '09:00', times: [{ start: '08:00', end: '09:00' }, { start: '19:30', end: '20:30' }] }), JSON.stringify({ days: [2, 5], start: '07:00', end: '08:00' })]);
  const names = ['Ananya K.', 'Divya S.', 'Fatima N.', 'Lakshmi R.', 'Priya M.', 'Swathi B.', 'Harini T.', 'Rekha J.', 'Bhavana P.', 'Nandini G.'];
  const cid = (i) => `CW-C-${9001 + i}`;
  const phone = (i) => `+91 98${String(450 + i * 7).padStart(3, '0')} ${String(10203 + i * 1111).slice(-5)}`;
  for (const [i, n] of names.entries()) await admin.query('INSERT INTO customers (id, name, mobile) VALUES (?,?,?)', [cid(i), n, phone(i)]);

  const now = nowIST();
  const dow = (d) => new Date(`${d}T00:00:00Z`).getUTCDay();
  let n = 0;
  const add = async (pro, svc, title, date, start, end, cust, extra) => {
    n += 1;
    await admin.query('INSERT INTO sessions (id, booking_id, customer_id, pro_id, service_id, title, date, start, end, mode, status, data) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      [`CW-S-D${n}`, `CW-BK-D${n}`, cid(cust), pro, svc, title, date, start, end, 'online', 'confirmed', JSON.stringify({ seq: 1, of: 1, ...extra })]);
  };
  // Meeting links shaped like real ones (an 11-digit Zoom meeting ID, a Meet code abc-defg-hij), different each day.
  const letters = (s) => [...s].map((d) => 'abcdefghij'[Number(d)]).join('');
  const linkEnd = (link, date) => {
    const mmdd = date.replace(/-/g, '').slice(4);
    return link.includes('meet.google.com') ? letters(mmdd).slice(1) : mmdd;
  };
  // Group classes: everyone booked into the same class gets the same Cal.com meeting link.
  const classes = [
    ['CW-E-101', 'prenatal-yoga', 'Prenatal Yoga Class', [1, 3], '08:00', '09:00', [0, 1, 2, 3, 4], 'https://zoom.us/j/8123456'],
    ['CW-E-101', 'prenatal-yoga', 'Prenatal Yoga Class', [1, 2, 3, 4, 5, 6], '19:30', '20:30', [3, 4, 7], 'https://zoom.us/j/8123999'],
    ['CW-E-101', 'postnatal-yoga', 'Postnatal Yoga Class', [2, 5], '07:00', '08:00', [5, 6], 'https://zoom.us/j/8765432'],
    ['CW-E-102', 'garbha-samskar', 'Garbha Samskar Class', [3, 6], '10:00', '11:00', [0, 2, 5, 8], 'https://meet.google.com/abc-defg-'],
    ['CW-E-105', 'childbirth-class', 'Childbirth Class', [0, 4], '19:00', '20:00', [1, 3, 5, 6], 'https://meet.google.com/rst-uvwx-'],
    ['CW-E-106', 'baby-massage', 'Baby Massage Class', [3], '17:00', '18:00', [6, 8], 'https://app.cal.com/booking/'],
    ['CW-E-107', 'nutrition-class', 'Pregnancy Nutrition Class', [2, 5], '18:00', '19:00', [0, 2, 4, 7, 9], 'https://meet.google.com/fgh-ijkl-'],
  ];
  for (let day = -21; day <= 21; day++) {
    const date = addDays(now.date, day);
    for (const [pro, svc, title, days, start, end, people, link] of classes) {
      if (!days.includes(dow(date))) continue;
      // Yoga: Neha pastes her Zoom link on the day, a few minutes before the class (today's card, Share link), so
      // today's and coming yoga classes have none yet.
      const later = /-yoga$/.test(svc) && day >= 0;
      for (const p of people) await add(pro, svc, title, date, start, end, p, { group: true, ...(later ? {} : { meetUrl: link + linkEnd(link, date) }) });
    }
  }
  // One-to-one sessions: a few per expert, past and coming. Kavya's Zoom is not connected in Cal.com: no video link.
  const ones = [
    ['CW-E-101', 'prenatal-yoga', 'Private Yoga Session', 7, 'https://zoom.us/j/8555000', { private: true }],
    ['CW-E-103', 'lactation', 'Lactation Consultation', 1, 'https://meet.google.com/kqp-wxyz-', {}],
    ['CW-E-103', 'lactation', 'Lactation Consultation', 4, 'https://meet.google.com/tuv-abcd-', {}],
    ['CW-E-104', 'mental-wellness', 'Mental Wellness Session', 4, 'https://app.cal.com/booking/kv', {}],
    ['CW-E-104', 'mental-wellness', 'Mental Wellness Session', 9, 'https://app.cal.com/booking/kv', {}],
    ['CW-E-105', 'birth-prep', 'Birth Preparation', 2, 'https://meet.google.com/hij-klmn-', {}],
    ['CW-E-107', 'nutrition', 'Nutrition Consultation', 3, 'https://meet.google.com/nop-qrst-', {}],
    ['CW-E-107', 'starting-solids', 'Starting Solids Guidance', 6, 'https://meet.google.com/efg-hijk-', {}],
  ];
  const times = [['11:30', '12:15'], ['15:00', '15:45'], ['16:30', '17:15']];
  for (const [k, [pro, svc, title, cust, link, extra]] of ones.entries()) {
    for (const [j, day] of [-9, -5, -2, 0, 3, 8].entries()) {
      const date = addDays(now.date, day + k % 2);
      const [start, end] = day === 0 ? ['00:30', '01:15'] : times[(k + j) % 3];
      // Private yoga: prenatal for some families, postnatal for others.
      const service = extra.private && j % 2 ? 'postnatal-yoga' : svc;
      await add(pro, service, title, date, start, end, (cust + j) % names.length, { ...extra, seq: j + 1, of: 6, meetUrl: link + (link.includes('cal.com') ? j : linkEnd(link, date)) });
    }
  }
  // Anjali's diet plans: a mother comes back every week or two to review her plan (mornings and lunchtime, clear of
  // her other sessions). [days from today, client, service, start, end, visit of the plan]
  const dietPlans = [
    [[-20, -13, -6, 1, 8], 1, 'nutrition', 'Nutrition Consultation', ['09:30', '10:15']],
    [[-17, -10, -3, 4, 11], 5, 'nutrition', 'Nutrition Consultation', ['13:00', '13:45']],
    [[-15, -1, 13], 8, 'starting-solids', 'Starting Solids Guidance', ['09:30', '10:15']],
    [[-11, 2, 16], 0, 'starting-solids', 'Starting Solids Guidance', ['13:00', '13:45']],
  ];
  for (const [plan, [days, cust, svc, title, [start, end]]] of dietPlans.entries()) {
    for (const [j, day] of days.entries()) {
      const date = addDays(now.date, day);
      await add('CW-E-107', svc, title, date, start, end, cust, { seq: j + 1, of: days.length, meetUrl: `https://meet.google.com/dp${plan}-${linkEnd('https://meet.google.com/', date)}-zyx` });
    }
  }
  // Dashboard access: every expert with an email can sign in (Pooja has none). Nobody is blocked.
  await admin.end();
  await close();
  if (!quiet) console.log(`Demo data ready in ${database}: ${experts.length} experts, ${names.length} clients, ${n} sessions.`);
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}` || import.meta.url === `file://${process.argv[1]}`) {
  makeDemo().catch((e) => { console.error(e.message); process.exit(1); });
}
