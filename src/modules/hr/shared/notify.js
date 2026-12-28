/** Messages to employees (their app) and to HR (the bell of the panel). */
const { crm } = require('../../../database');
const { pushSoon } = require('./push');

const notifyEmployee = async (tx, employeeId, { title, body, category = 'GENERAL', type = null, id = null }) => {
  const row = await tx.hrNotification.create({ data: { employee_id: employeeId, category, title, body, target_type: type, target_id: id } });
  pushSoon();
  return row;
};

/** Reaches every active user who may see an area of HR for the branch of the employee. */
async function notifyHr(area, { title, message, branchId }) {
  const users = await crm.crmUser.findMany({ where: { active: 1 }, select: { id: true, branchId: true, role: { select: { name: true, permissions: true } } } });
  const readers = users.filter(({ role, branchId: own }) => {
    if (role.name === 'Super Admin') return true;
    return role.permissions?.[`hr_${area}`]?.canView === true && (!own || own === branchId);
  });
  if (readers.length) await crm.crmNotification.createMany({ data: readers.map((user) => ({ userId: user.id, title, message, type: 'HR' })) });
}

const decided = (row, what) => ({
  title: `${what} ${row.status === 'APPROVED' ? 'approved' : 'rejected'}`,
  body: `${row.reviewed_by_name} ${row.status === 'APPROVED' ? 'approved' : 'rejected'} your ${what.toLowerCase()}.${row.review_note ? ` ${row.review_note}` : ''}`,
});

module.exports = { notifyEmployee, notifyHr, decided };
