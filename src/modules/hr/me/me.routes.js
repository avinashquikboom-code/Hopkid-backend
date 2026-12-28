/**
 * What an employee can see and do in the app. Every query here is bound to req.employee, which
 * comes from the signed-in account and never from the request.
 */
const express = require('express');
const { crm, crmTransaction } = require('../../../database');
const { handle } = require('../../../common/http/respond');
const { rateLimit } = require('../../../common/middleware/rateLimit');
const { encrypt } = require('../../../common/security/secretBox');
const { f, parseFields, idOf } = require('../../../common/validators/fields');
const { badRequest, conflict, forbidden, notFound } = require('../../../common/http/errors');
const { findPage } = require('../../../common/http/pagination');
const { requireEmployee, nameOf, toPerson, PERSON, STAFF, ACTIVE } = require('../shared/access');
const { dayField, dayOf, readMonth, readPeriod, assertPeriod, monthRange } = require('../shared/day');
const { listMine, cancelMine } = require('../shared/review');
const { readUpload, storeFile } = require('../shared/files.service');
const { notifyHr } = require('../shared/notify');
const { getSettings } = require('../shared/settings');
const { FEATURES, BANK_FIELDS, readBox, maskPrivate, upper, featuresOf } = require('../staff/staff.service');
const { forBranch } = require('../engagement/engagement.routes');
const attendance = require('../attendance/attendance.service');
const leave = require('../leave/leave.service');
const commission = require('../commission/commission.service');
const payroll = require('../payroll/payroll.service');
const claims = require('../claims/claims.service');
const tasks = require('../tasks/tasks.service');

const router = express.Router();
router.use(requireEmployee);

const featuresOfEmployee = async (id) => featuresOf(await crm.hrFeatureAccess.findMany({ where: { employee_id: id } }));
/** HR can close parts of the app for a person. The server checks it, not only the app. */
const feature = (...names) => async (req, _res, next) => {
  try {
    const rows = await crm.hrFeatureAccess.findMany({ where: { employee_id: req.employee.id, feature: { in: names } } });
    const open = featuresOf(rows).filter((row) => names.includes(row.feature) && row.enabled);
    next(open.length ? undefined : forbidden('HR has closed this part of the app for you.', { code: 'FEATURE_CLOSED', details: { feature: names[0] } }));
  } catch (err) {
    next(err);
  }
};
const tell = (req, area, title, message) => notifyHr(area, { title, message: `${nameOf(req.employee)}: ${message}`, branchId: req.employee.branchId });
const byPerson = (req) => req.employee.id;
const changes = rateLimit({ max: 60, by: byPerson });
/** One page of own requests, a new one, and taking one back. */
const requests = (path, { feature: name, model, label, area, include, create, describe, cancel = (employee, id) => cancelMine({ model, employee, id, name: label }) }) => {
  router.get(`/${path}`, feature(name), handle(async (req, res) => res.json(await listMine({ model, employee: req.employee, query: req.query, include }))));
  router.post(`/${path}`, changes, feature(name), handle(async (req, res) => {
    const item = await create(req.employee, req.body);
    await tell(req, area, label, describe(item));
    return res.status(201).json({ item });
  }));
  router.post(`/${path}/:id/cancel`, changes, feature(name), handle(async (req, res) => res.json({ item: await cancel(req.employee, req.params.id) })));
};

// Profile ---------------------------------------------------------------------------------------

const profileOf = async (employee) => {
  const profile = employee.hrProfile;
  const [features, manager, shift] = await Promise.all([
    featuresOfEmployee(employee.id),
    profile?.manager_id ? crm.crmEmployee.findUnique({ where: { id: profile.manager_id }, select: PERSON }) : null,
    getSettings().then((settings) => attendance.shiftFor(crm, employee.id, dayOf(Date.now()), settings)),
  ]);
  return {
    ...toPerson(employee), email: employee.email, phone: employee.mobileNumber, address: employee.address || '', city: employee.city || '', joining_day: employee.joiningDate?.toISOString().slice(0, 10) ?? null, avatar_file_id: profile?.avatar_file_id || null,
    bio: profile?.bio || '', emergency_name: profile?.emergency_name || '', emergency_phone: profile?.emergency_phone || '', work_mode: profile?.work_mode || 'OFFICE', manager: toPerson(manager), shift: { name: shift.name, start_time: shift.start_time, end_time: shift.end_time },
    bank: maskPrivate(readBox(profile?.private_box)), features,
  };
};
router.get('/', handle(async (req, res) => res.json({ item: await profileOf(req.employee) })));
router.put('/', changes, handle(async (req, res) => {
  const input = parseFields(req.body, {
    bio: f.string({ max: 500, nullable: true }), emergency_name: f.string({ max: 120, nullable: true }), emergency_phone: f.string({ max: 20, nullable: true, pattern: /^[0-9+\-\s()]{7,20}$/, message: 'Please enter a valid emergency number' }),
  }, { partial: true });
  const hrProfile = await crm.hrProfile.upsert({ where: { employee_id: req.employee.id }, create: { employee_id: req.employee.id, ...input }, update: input });
  return res.json({ item: await profileOf({ ...req.employee, hrProfile }) });
}));
router.post('/avatar', changes, readUpload, handle(async (req, res) => {
  const file = await storeFile({ file: req.file, employeeId: req.employee.id, userId: req.crmUser.id, imagesOnly: true });
  const old = req.employee.hrProfile?.avatar_file_id;
  await crm.hrProfile.upsert({ where: { employee_id: req.employee.id }, create: { employee_id: req.employee.id, avatar_file_id: file.id }, update: { avatar_file_id: file.id } });
  if (old) await crm.hrFile.deleteMany({ where: { id: old, employee_id: req.employee.id } });
  return res.json({ item: { avatar_file_id: file.id } });
}));
/** Receipts and task photos are uploaded first and then named in the form. */
router.post('/files', changes, readUpload, handle(async (req, res) => res.status(201).json({ item: await storeFile({ file: req.file, employeeId: req.employee.id, userId: req.crmUser.id }) })));

router.get('/home', handle(async (req, res) => {
  const { employee } = req;
  const today = dayOf(Date.now());
  const { year, month } = readMonth();
  const mine = { employee_id: employee.id };
  const enabled = new Set((await featuresOfEmployee(employee.id)).filter((r) => r.enabled).map((r) => r.feature));
  const [day, monthly, unread, open, waiting, holidays, sold, guidelines] = await Promise.all([
    attendance.todayOf(employee),
    attendance.monthOf(employee, { year, month }),
    crm.hrNotification.count({ where: { ...mine, read_at: null } }),
    crm.hrTask.findMany({ where: { ...mine, status: { notIn: ['DONE', 'CANCELLED'] } }, orderBy: [{ due_day: { sort: 'asc', nulls: 'last' } }, { id: 'desc' }], take: 3, select: { id: true, title: true, priority: true, status: true, due_day: true } }),
    crm.hrLeaveRequest.count({ where: { ...mine, status: 'PENDING' } }),
    crm.hrHoliday.findMany({ where: { day: { gte: today } }, orderBy: { day: 'asc' }, take: 3 }),
    enabled.has('commission') ? commission.totalsOf({ ...monthRange(year, month), employeeIds: [employee.id] }) : null,
    crm.hrGuideline.findMany({ where: { kind: 'SHIFT_RULE', active: true, ...forBranch(employee.branchId) }, orderBy: [{ priority: 'desc' }, { id: 'desc' }], take: 3, select: { id: true, title: true, category: true, content: true } }),
  ]);
  return res.json({ item: { ...day, month: { year, month, ...monthly.totals }, unread, tasks: enabled.has('tasks') ? open : [], pending_leave: waiting, holidays, commission: sold ? sold.get(employee.id) || commission.NOTHING : null, guidelines, features: [...enabled] } });
}));

// Attendance -------------------------------------------------------------------------------------

router.get('/attendance/today', feature('attendance'), handle(async (req, res) => res.json({ item: await attendance.todayOf(req.employee) })));
for (const [path, act] of [['punch-in', attendance.punchIn], ['punch-out', attendance.punchOut], ['break/start', attendance.startBreak], ['break/end', attendance.endBreak]]) {
  router.post(`/attendance/${path}`, changes, feature('attendance'), handle(async (req, res) => res.json({ item: await act(req.employee, req.body) })));
}
router.get('/attendance', feature('attendance'), handle(async (req, res) => res.json({ item: await attendance.monthOf(req.employee, readMonth(req.query)) })));
router.post('/location', rateLimit({ max: 120, by: byPerson }), handle(async (req, res) => res.json({ item: await attendance.saveLocation(req.employee, req.body) })));
router.get('/ways', handle(async (req, res) => res.json({ items: await attendance.distances(req.employee.id, readPeriod(req.query, { max: 62 })) })));
router.get('/ways/:day', handle(async (req, res) => res.json({ item: await attendance.way(req.employee.id, dayField().convert(req.params.day)) })));
requests('corrections', { feature: 'attendance', model: 'hrAttendanceCorrection', label: 'Attendance correction', area: 'attendance', create: attendance.requestCorrection, describe: (r) => r.day });
router.get('/overtime', feature('overtime'), handle(async (req, res) => {
  const { from, to } = readPeriod(req.query);
  return res.json(await listMine({ model: 'hrOvertime', employee: req.employee, query: req.query, where: { day: { gte: from, lte: to } }, include: { attendance: { select: { check_in: true, check_out: true } } }, orderBy: [{ day: 'desc' }] }));
}));
/** Overtime is measured from the punches. The person can only say what it was for. */
router.put('/overtime/:id', changes, feature('overtime'), handle(async (req, res) => {
  const { remarks } = parseFields(req.body, { remarks: f.string({ required: true, max: 500 }) });
  const { count } = await crm.hrOvertime.updateMany({ where: { id: idOf(req.params.id), employee_id: req.employee.id, status: 'PENDING' }, data: { remarks } });
  if (!count) throw notFound('Overtime not found, or it was already decided');
  return res.json({ success: true });
}));

const REMOTE = { from_day: dayField({ required: true }), to_day: dayField(), reason: f.string({ required: true, min: 5, max: 500, message: 'Please say why you want to work remotely.' }) };
requests('remote-work', {
  feature: 'remote_work', model: 'hrRemoteWorkRequest', label: 'Remote work', area: 'attendance', describe: (r) => `${r.from_day} to ${r.to_day}`,
  create: async (employee, body) => {
    const input = parseFields(body, REMOTE);
    input.to_day = input.to_day || input.from_day;
    assertPeriod(input.from_day, input.to_day, { max: 60 });
    if (input.from_day < dayOf(Date.now())) throw badRequest('Remote work cannot begin in the past.');
    const overlap = await crm.hrRemoteWorkRequest.findFirst({ where: { employee_id: employee.id, status: { in: ['PENDING', 'APPROVED'] }, from_day: { lte: input.to_day }, to_day: { gte: input.from_day } } });
    if (overlap) throw conflict('You already asked for these days.');
    return crm.hrRemoteWorkRequest.create({ data: { employee_id: employee.id, ...input } });
  },
});

// Shifts ------------------------------------------------------------------------------------------

router.get('/shifts', feature('shifts'), handle(async (req, res) => {
  const [shifts, plan, guidelines] = await Promise.all([
    crm.hrShift.findMany({ where: { active: true, ...forBranch(req.employee.branchId) }, orderBy: { start_time: 'asc' } }),
    crm.hrShiftAssignment.findMany({ where: { employee_id: req.employee.id, OR: [{ to_day: null }, { to_day: { gte: dayOf(Date.now()) } }] }, include: { shift: true }, orderBy: { from_day: 'asc' } }),
    crm.hrGuideline.findMany({ where: { kind: 'SHIFT_RULE', active: true, ...forBranch(req.employee.branchId) }, orderBy: [{ priority: 'desc' }, { id: 'desc' }] }),
  ]);
  return res.json({ items: shifts, plan, guidelines });
}));
requests('shift-requests', {
  feature: 'shifts', model: 'hrShiftRequest', label: 'Shift change', area: 'attendance', include: { shift: true }, describe: (r) => `from ${r.from_day}`,
  create: async (employee, body) => {
    const input = parseFields(body, { shift_id: f.int({ required: true, min: 1 }), from_day: dayField({ required: true }), reason: f.string({ required: true, min: 5, max: 500 }) });
    if (input.from_day <= dayOf(Date.now())) throw badRequest('Choose a day from tomorrow on.');
    if (!(await crm.hrShift.findFirst({ where: { id: input.shift_id, active: true, ...forBranch(employee.branchId) } }))) throw badRequest('This shift does not exist.');
    if (await crm.hrShiftRequest.findFirst({ where: { employee_id: employee.id, status: 'PENDING' } })) throw conflict('You already have a request that waits for HR.');
    return crm.hrShiftRequest.create({ data: { employee_id: employee.id, ...input } });
  },
});

// Leave -------------------------------------------------------------------------------------------

requests('leave', { feature: 'leave', model: 'hrLeaveRequest', label: 'Leave request', area: 'leave', create: leave.apply, cancel: leave.cancelMine, describe: (r) => `${r.days} day${r.days === 1 ? '' : 's'} from ${r.from_day}` });
router.get('/leave-balance', feature('leave'), handle(async (req, res) => {
  const year = Number(req.query.year) || Number(dayOf(Date.now()).slice(0, 4));
  return res.json({ year, items: (await leave.balancesOf(crm, [req.employee.id], year)).get(req.employee.id) });
}));
router.get('/holidays', handle(async (req, res) => res.json({ items: await leave.listHolidays(Number(req.query.year) || Number(dayOf(Date.now()).slice(0, 4))) })));

// Tasks -------------------------------------------------------------------------------------------

router.get('/tasks', feature('tasks'), handle(async (req, res) => res.json(await tasks.list(req.employee, req.query, { own: true }))));
router.get('/tasks/:id', feature('tasks'), handle(async (req, res) => res.json({ item: tasks.present(await tasks.find(tasks.mine(req.employee, req.params.id))) })));
router.post('/tasks/:id/updates', changes, feature('tasks'), handle(async (req, res) =>
  res.json({ item: await tasks.addUpdate({ id: req.crmUser.id, name: nameOf(req.employee) }, tasks.mine(req.employee, req.params.id), req.body, { employee: req.employee }) })));

// Pay ---------------------------------------------------------------------------------------------

router.get('/payslips', feature('payroll'), handle(async (req, res) => res.json(await payroll.listMine(req.employee, req.query))));
router.get('/payslips/current', feature('payroll'), handle(async (req, res) => res.json({ item: await payroll.slipOf(req.employee, readMonth(req.query)) })));
router.get('/wallet', feature('wallet'), handle(async (req, res) => res.json({ item: await claims.walletOf(req.employee), categories: claims.CATEGORIES })));
const PAYSLIP = { payslip: { select: { id: true, year: true, month: true, status: true } } };
requests('expenses', { feature: 'expenses', model: 'hrExpense', label: 'Expense claim', area: 'payroll', include: PAYSLIP, create: claims.addExpense, describe: (r) => `${r.amount} for ${r.category.toLowerCase()}` });
requests('advances', { feature: 'wallet', model: 'hrAdvance', label: 'Salary advance', area: 'payroll', include: { repayments: { orderBy: { id: 'desc' } } }, create: claims.askAdvance, describe: (r) => `${r.amount} in ${r.months} instalments` });
requests('rkd', { feature: 'rkd', model: 'hrRkdRequest', label: 'RKD commission', area: 'payroll', include: PAYSLIP, create: claims.addRkd, describe: (r) => `${r.commission_amount} for ${r.product_name}` });

router.get('/commission', feature('commission'), handle(async (req, res) => {
  const month = req.query.from ? null : readMonth(req.query);
  const summary = await commission.summaryOf(req.employee.id, month ? monthRange(month.year, month.month) : readPeriod(req.query));
  return res.json({ item: { ...summary, target: month && (await commission.targetOf(req.employee.id, month, summary.total)) } });
}));
router.get('/commission/bills', feature('commission'), handle(async (req, res) => res.json(await commission.billsOf(req.employee.id, readPeriod(req.query), req.query))));
router.get('/commission/bills/:id', feature('commission'), handle(async (req, res) => res.json({ item: await commission.billOf(req.employee.id, req.params.id) })));

const openBank = ({ details_box: box, ...row }) => ({ ...row, details: maskPrivate(readBox(box)) });
router.get('/bank-requests', handle(async (req, res) => res.json(await listMine({ model: 'hrBankChangeRequest', employee: req.employee, query: req.query, map: openBank }))));
router.post('/bank-requests', changes, handle(async (req, res) => {
  const { reason } = parseFields(req.body, { reason: f.string({ max: 300 }) });
  const details = upper(parseFields(req.body, { ...BANK_FIELDS, account_holder: { ...BANK_FIELDS.account_holder, required: true }, account_number: { ...BANK_FIELDS.account_number, required: true }, ifsc: { ...BANK_FIELDS.ifsc, required: true } }));
  const item = await crmTransaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "CrmEmployee" WHERE id = ${req.employee.id} FOR UPDATE`;
    if (await tx.hrBankChangeRequest.findFirst({ where: { employee_id: req.employee.id, status: 'PENDING' } })) throw conflict('You already have a change that waits for HR.');
    return tx.hrBankChangeRequest.create({ data: { employee_id: req.employee.id, details_box: encrypt(JSON.stringify(details)), reason: reason ?? null } });
  });
  await tell(req, 'payroll', 'Bank change', 'new bank details');
  return res.status(201).json({ item: openBank(item) });
}));
router.post('/bank-requests/:id/cancel', changes, handle(async (req, res) => res.json({ item: openBank(await cancelMine({ model: 'hrBankChangeRequest', employee: req.employee, id: req.params.id })) })));

// Papers, notices and access ------------------------------------------------------------------------

router.get('/documents', feature('documents'), handle(async (req, res) =>
  res.json({ items: await crm.hrDocument.findMany({ where: { OR: [{ employee_id: null }, { employee_id: req.employee.id }] }, orderBy: { id: 'desc' }, take: 200 }) })));
router.get('/policies', handle(async (req, res) => res.json({ items: await crm.hrGuideline.findMany({ where: { kind: 'POLICY', active: true, ...forBranch(req.employee.branchId) }, orderBy: [{ priority: 'desc' }, { id: 'desc' }] }) })));
router.get('/team', handle(async (req, res) => {
  const rows = await crm.crmEmployee.findMany({ where: { ...STAFF, status: ACTIVE, branchId: req.employee.branchId ?? -1 }, select: { ...PERSON, hrProfile: { select: { avatar_file_id: true } } }, orderBy: { firstName: 'asc' }, take: 200 });
  return res.json({ items: rows.map((row) => toPerson(row)) });
}));

/** The phone this person is signed in on. It moves along when somebody else signs in there. */
router.post('/devices', changes, handle(async (req, res) => {
  const { token, platform } = parseFields(req.body, { token: f.string({ required: true, max: 500 }), platform: f.oneOf(['android', 'ios', 'web'], { default: 'android' }) });
  await crm.hrDevice.upsert({ where: { token }, create: { token, platform, user_id: req.crmUser.id }, update: { platform, user_id: req.crmUser.id } });
  return res.json({ success: true });
}));
router.post('/devices/remove', changes, handle(async (req, res) => {
  const { token } = parseFields(req.body, { token: f.string({ required: true, max: 500 }) });
  await crm.hrDevice.deleteMany({ where: { token, user_id: req.crmUser.id } });
  return res.json({ success: true });
}));

router.get('/notifications', handle(async (req, res) => {
  const where = { employee_id: req.employee.id };
  const [{ rows, meta }, unread] = await Promise.all([
    findPage(crm.hrNotification, req.query, { where: { ...where, ...(req.query.unread === 'true' ? { read_at: null } : {}) }, include: { campaign: { select: { image_file_id: true, link: true } } }, orderBy: { id: 'desc' }, defaultLimit: 30, maxLimit: 100 }),
    crm.hrNotification.count({ where: { ...where, read_at: null } }),
  ]);
  return res.json({ items: rows.map(({ campaign, ...row }) => ({ ...row, image_file_id: campaign?.image_file_id ?? null, link: campaign?.link ?? null })), ...meta, unread });
}));
router.post('/notifications/read', handle(async (req, res) => {
  const { ids } = parseFields(req.body, { ids: f.list({ of: f.int({ min: 1 }), max: 200 }) });
  const { count } = await crm.hrNotification.updateMany({ where: { employee_id: req.employee.id, read_at: null, ...(ids ? { id: { in: ids } } : {}) }, data: { read_at: new Date() } });
  return res.json({ success: true, count });
}));

router.get('/access-requests', handle(async (req, res) => res.json({ ...(await listMine({ model: 'hrAccessRequest', employee: req.employee, query: req.query })), features: await featuresOfEmployee(req.employee.id) })));
router.post('/access-requests', changes, handle(async (req, res) => {
  const input = parseFields(req.body, { feature: f.oneOf(FEATURES, { required: true }), reason: f.string({ required: true, min: 5, max: 500 }), from_day: dayField({ required: true }), to_day: dayField({ required: true }) });
  assertPeriod(input.from_day, input.to_day, { max: 90 });
  if (input.to_day < dayOf(Date.now())) throw badRequest('This period is already over.');
  if ((await featuresOfEmployee(req.employee.id)).find((r) => r.feature === input.feature).always) throw badRequest('You can already open this part of the app.');
  if (await crm.hrAccessRequest.findFirst({ where: { employee_id: req.employee.id, feature: input.feature, status: 'PENDING' } })) throw conflict('You already asked for this.');
  const item = await crm.hrAccessRequest.create({ data: { employee_id: req.employee.id, ...input } });
  await tell(req, 'staff', 'Access request', item.feature.replace('_', ' '));
  return res.status(201).json({ item });
}));
router.post('/access-requests/:id/cancel', changes, handle(async (req, res) => res.json({ item: await cancelMine({ model: 'hrAccessRequest', employee: req.employee, id: req.params.id }) })));

module.exports = router;
