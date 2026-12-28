const express = require('express');
const { handle } = require('../../../common/http/respond');
const { can, audit } = require('../shared/access');
const tasks = require('./tasks.service');

const router = express.Router();

router.get('/tasks', can('tasks'), handle(async (req, res) => res.json(await tasks.list(req.crmUser, req.query))));
router.post('/tasks', can('tasks', 'canCreate'), handle(async (req, res) => {
  const item = await tasks.create(req.crmUser, req.body);
  await audit(req, 'CREATE', 'HrTask', item.id, `Gave ${item.employee.name} the task ${item.title}`);
  return res.status(201).json({ item });
}));
router.get('/tasks/:id', can('tasks'), handle(async (req, res) => res.json({ item: tasks.present(await tasks.find(tasks.ofStaff(req.crmUser, req.params.id))) })));
router.put('/tasks/:id', can('tasks', 'canEdit'), handle(async (req, res) => {
  const item = await tasks.update(req.crmUser, req.params.id, req.body);
  await audit(req, 'UPDATE', 'HrTask', item.id, `Changed the task ${item.title}`);
  return res.json({ item });
}));
router.post('/tasks/:id/updates', can('tasks', 'canEdit'), handle(async (req, res) => res.json({ item: await tasks.addUpdate(req.crmUser, tasks.ofStaff(req.crmUser, req.params.id), req.body) })));
router.delete('/tasks/:id', can('tasks', 'canDelete'), handle(async (req, res) => {
  const row = await tasks.remove(req.crmUser, req.params.id);
  await audit(req, 'DELETE', 'HrTask', row.id, `Deleted the task ${row.title}`);
  return res.json({ success: true });
}));

module.exports = router;
