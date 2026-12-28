/** Messages on birthdays, work anniversaries and before holidays. Each is sent once a year, after 9 in the morning. */
const { crm, crmPool, crmTransaction } = require('../../../database');
const { ACTIVE, PERSON, STAFF, staffWhere, toPerson } = require('../shared/access');
const { dayOf, timeOf, addDays } = require('../shared/day');
const { getSettings } = require('../shared/settings');
const { pushSoon } = require('../shared/push');

const fill = (text, values) => text.replace(/\{(\w+)\}/g, (whole, key) => values[key] ?? whole);
const birthDay = (person) => person.dateOfBirth?.toISOString().slice(0, 10) ?? null;
const PEOPLE = { ...PERSON, dateOfBirth: true, joiningDate: true };

/** Writes one message to some people, unless that was already done. */
async function once(key, { title, message, type }, employeeIds) {
  if (!employeeIds.length) return 0;
  try {
    await crmTransaction(async (tx) => {
      const row = await tx.hrCampaign.create({ data: { title, message, type, dedupe_key: key, status: 'SENT', sent_at: new Date(), recipient_count: employeeIds.length, audience: { type: 'EMPLOYEES', ids: employeeIds, names: [] }, created_by: 'Automatic' } });
      await tx.hrNotification.createMany({ data: employeeIds.map((id) => ({ employee_id: id, campaign_id: row.id, category: 'CAMPAIGN', title, body: message, target_type: 'campaign', target_id: row.id })) });
    });
    pushSoon();
    return 1;
  } catch (err) {
    if (err.code === 'P2002') return 0;
    throw err;
  }
}

const greet = (person, kind, year, template, values = {}) =>
  once(`${kind}:${person.id}:${year}`, { title: fill(template.title, values), message: fill(template.message, values), type: 'CELEBRATION' }, [person.id]);

async function sendGreetings(now = Date.now()) {
  if (timeOf(now) < '09:00') return 0;
  const { notifications: rules } = await getSettings();
  const today = dayOf(now);
  const year = Number(today.slice(0, 4));
  let sent = 0;
  if (rules.birthday.enabled || rules.anniversary.enabled) {
    const { rows } = await crmPool.query(
      `SELECT id FROM "CrmEmployee" WHERE LOWER(status) = 'active' AND source = 'HOPKID_CRM' AND (to_char("dateOfBirth", 'MM-DD') = $1 OR to_char("joiningDate", 'MM-DD') = $1)`, [today.slice(5)]);
    for (const person of await crm.crmEmployee.findMany({ where: { ...STAFF, id: { in: rows.map((r) => r.id) } }, select: PEOPLE })) {
      const name = person.firstName;
      if (rules.birthday.enabled && birthDay(person)?.slice(5) === today.slice(5)) sent += await greet(person, 'birthday', year, rules.birthday, { name });
      const years = person.joiningDate ? year - Number(person.joiningDate.toISOString().slice(0, 4)) : 0;
      if (rules.anniversary.enabled && years > 0 && person.joiningDate.toISOString().slice(5, 10) === today.slice(5)) sent += await greet(person, 'anniversary', year, rules.anniversary, { name, years });
    }
  }
  if (rules.holiday.enabled) {
    for (const holiday of await crm.hrHoliday.findMany({ where: { day: addDays(today, rules.holiday.days_before) } })) {
      const people = await crm.crmEmployee.findMany({ where: { ...STAFF, status: ACTIVE }, select: { id: true } });
      const values = { holiday: holiday.name, day: holiday.day };
      sent += await once(`holiday:${holiday.id}:${year}`, { title: fill(rules.holiday.title, values), message: fill(rules.holiday.message, values), type: 'REMINDER' }, people.map((p) => p.id));
    }
  }
  return sent;
}

/** Birthdays from today on, and whether the wishes were sent. */
async function upcomingBirthdays(user, days = 30) {
  const today = dayOf(Date.now());
  const people = await crm.crmEmployee.findMany({ where: { AND: [staffWhere(user), { status: ACTIVE }, { dateOfBirth: { not: null } }] }, select: PEOPLE });
  const wanted = Array.from({ length: days }, (_, i) => addDays(today, i));
  const rows = people.flatMap((person) => {
    const day = wanted.find((d) => d.slice(5) === birthDay(person).slice(5));
    return day ? [{ day, employee: toPerson(person) }] : [];
  }).sort((a, b) => (a.day < b.day ? -1 : 1));
  const keys = await crm.hrCampaign.findMany({ where: { dedupe_key: { in: rows.map((r) => `birthday:${r.employee.id}:${r.day.slice(0, 4)}`) } }, select: { dedupe_key: true } });
  const done = new Set(keys.map((k) => k.dedupe_key));
  return rows.map((r) => ({ ...r, wished: done.has(`birthday:${r.employee.id}:${r.day.slice(0, 4)}`) }));
}

/** Sends the wishes of today now, with other words if HR likes. */
async function wishNow(user, { title, message } = {}) {
  const { notifications } = await getSettings();
  const template = { title: title || notifications.birthday.title, message: message || notifications.birthday.message };
  const today = dayOf(Date.now());
  const open = (await upcomingBirthdays(user, 1)).filter((r) => !r.wished);
  const people = await crm.crmEmployee.findMany({ where: { id: { in: open.map((r) => r.employee.id) } }, select: PEOPLE });
  let sent = 0;
  for (const person of people) sent += await greet(person, 'birthday', today.slice(0, 4), template, { name: person.firstName });
  return { sent };
}

module.exports = { sendGreetings, upcomingBirthdays, wishNow };
