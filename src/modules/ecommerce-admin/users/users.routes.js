const express = require('express');
const { ok, okPage, created, handle } = require('../../../common/http/respond');
const { idOf } = require('../../../common/validators/fields');
const { requirePermission: can } = require('../../auth/authenticate');
const { auditChanges } = require('../audit/audit.service');
const users = require('./users.service');

const id = (req) => idOf(req.params.id);

const usersRouter = express.Router();
usersRouter.use(auditChanges('Users'));
usersRouter.get('/', can('users.view'), handle(async (req, res) => okPage(res, await users.list(req.query))));
usersRouter.post('/', can('users.create'), handle(async (req, res) => created(res, await users.create(req.body, req.admin))));
usersRouter.get('/:id', can('users.view'), handle(async (req, res) => ok(res, await users.get(id(req)))));
usersRouter.patch('/:id', can('users.update'), handle(async (req, res) => ok(res, await users.update(id(req), req.body, req.admin))));
usersRouter.patch('/:id/status', can('users.deactivate'), handle(async (req, res) => ok(res, await users.setStatus(id(req), req.body, req.admin))));
usersRouter.post('/:id/reset-password', can('users.update'), handle(async (req, res) => ok(res, await users.resetPassword(id(req), req.admin))));
usersRouter.post('/:id/revoke-sessions', can('users.deactivate'), handle(async (req, res) => ok(res, await users.endSessions(id(req), req.admin))));

const rolesRouter = express.Router();
rolesRouter.use(auditChanges('Roles'));
rolesRouter.get('/', can('users.view'), handle(async (_req, res) => ok(res, await users.listRoles())));
rolesRouter.post('/', can('roles.create'), handle(async (req, res) => created(res, await users.createRole(req.body, req.admin))));
rolesRouter.patch('/:id', can('roles.create'), handle(async (req, res) => ok(res, await users.updateRole(id(req), req.body))));
rolesRouter.put('/:id/permissions', can('permissions.manage'), handle(async (req, res) => ok(res, await users.setPermissions(id(req), req.body?.permissionIds, req.admin))));
rolesRouter.delete('/:id', can('roles.delete'), handle(async (req, res) => {
  await users.deleteRole(id(req));
  return ok(res, null, { message: 'Role deleted' });
}));

const permissionsRouter = express.Router();
permissionsRouter.get('/', can('users.view'), handle(async (_req, res) => ok(res, await users.listPermissions())));

module.exports = { usersRouter, rolesRouter, permissionsRouter };
