/** Where the stores are, how far somebody is from theirs, and the position while at work. */
const express = require('express');
const { crm } = require('../../database');
const { handle } = require('../../common/http/respond');
const { badRequest, notFound } = require('../../common/http/errors');
const { f, parseFields } = require('../../common/validators/fields');
const { rateLimit } = require('../../common/middleware/rateLimit');
const attendance = require('../hr/attendance/attendance.service');
const { distanceMetres } = require('../hr/attendance/attendance.calc');
const { can } = require('../hr/shared/access');
const { getSettings } = require('../hr/shared/settings');
const { officeOf } = require('./account.service');
const { dayFrom, iso, listOf, mine, signedIn } = require('./shared');

const router = express.Router();
const PLACE = { latitude: f.number({ required: true, min: -90, max: 90 }), longitude: f.number({ required: true, min: -180, max: 180 }) };

/** The same rule as for a punch, so that the app never promises one that is then refused. */
async function checkPlace(employee, { latitude, longitude }) {
  const settings = await getSettings();
  const fence = attendance.fenceOf(employee, settings);
  const isRemote = employee.hrProfile?.work_mode === 'REMOTE' || Boolean(await attendance.remoteOn(crm, employee.id, attendance.today()));
  const at = (place) => ({ userLat: latitude, userLon: longitude, officeLat: place.lat, officeLon: place.lng });
  const here = { lat: latitude, lng: longitude };
  const rules = { enableGeofence: settings.attendance.geofence, enablePunchOutGeofence: settings.attendance.geofence };
  if (isRemote) return { ...rules, isWithinGeofence: true, distance: 0, officeId: employee.branchId, officeName: 'Remote Work (Approved)', maxRadius: 999999, coordinates: at(here) };
  if (!fence) return { ...rules, isWithinGeofence: true, distance: 0, officeName: 'No location configured', maxRadius: 0, coordinates: at({ lat: 0, lng: 0 }) };
  const distance = distanceMetres(here, fence);
  return { ...rules, isWithinGeofence: !settings.attendance.geofence || distance <= fence.radius, distance, officeId: employee.branchId, officeName: fence.name, maxRadius: fence.radius, coordinates: at(fence) };
}

router.post('/mobile/geofence/check', ...mine(), handle(async (req, res) => res.json({ success: true, message: 'Geofence check completed.', result: await checkPlace(req.employee, parseFields(req.body, PLACE)) })));

/** The app loads all stores at once. */
router.get('/mobile/geofence/offices', signedIn, handle(async (req, res) => {
  const [{ rows, pagination }, settings] = await Promise.all([listOf('crmBranch', req.query, { where: { active: 1 }, orderBy: { name: 'asc' }, limit: 100 }), getSettings()]);
  const geofences = rows.filter((row) => Number(row.latitude) && Number(row.longitude)).map((branch) => {
    const office = officeOf({ branch }, settings);
    return { id: office.id, name: office.name, code: branch.code, address: office.address, latitude: office.latitude, longitude: office.longitude, idealRadiusMeters: office.maxRadius, maxPunchRadiusMeters: office.maxRadius, isActive: true };
  });
  return res.json({ success: true, geofences, pagination });
}));

// Distance, which the app shows in kilometres ------------------------------------------------------

const km = (metres) => Math.round(metres / 10) / 100;
router.get('/mobile/distance/current', ...mine(), handle(async (req, res) => {
  const place = parseFields(req.query, PLACE);
  const result = await checkPlace(req.employee, place);
  return res.json({
    success: true,
    data: {
      distance: km(result.distance), officeName: result.officeName, officeAddress: req.employee.branch?.address || '', isWithinRadius: result.isWithinGeofence, enableGeofence: result.enableGeofence, enablePunchOutGeofence: result.enablePunchOutGeofence, officeRadius: result.maxRadius,
      coordinates: { current: place, office: { latitude: result.coordinates.officeLat, longitude: result.coordinates.officeLon } },
      message: result.isWithinGeofence ? 'You are within the work location radius' : `You are ${result.distance - result.maxRadius} meters outside the allowed radius`,
    },
  });
}));
const officeFor = async ({ employee }) => {
  const office = officeOf(employee, await getSettings());
  if (!office) throw notFound('HR has not given you a store yet.');
  return { ...office, latitude: office.latitude || 0, longitude: office.longitude || 0, radius: office.maxRadius, idealRadius: office.maxRadius };
};
router.get('/mobile/distance/office-info', ...mine(), handle(async (req, res) => res.json({ success: true, data: { office: await officeFor(req) } })));
router.get('/mobile/distance/history', ...mine('attendance'), handle(async (req, res) => {
  const office = await officeFor(req);
  const [from, to] = [dayFrom(req.query.startDate), dayFrom(req.query.endDate)];
  const { rows, total, pagination } = await listOf('hrAttendance', req.query, { where: { employee_id: req.employee.id, in_lat: { not: null }, in_lng: { not: null }, ...(from || to ? { day: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } } : {}) }, orderBy: { day: 'desc' } });
  const store = { lat: office.latitude, lng: office.longitude };
  const history = (store.lat || store.lng ? rows : []).map((row) => {
    const metres = distanceMetres({ lat: row.in_lat, lng: row.in_lng }, store);
    const isWithinRadius = metres <= office.radius;
    return { date: row.day, checkIn: iso(row.check_in), checkOut: iso(row.check_out), distance: km(metres), isWithinRadius, locationStatus: isWithinRadius ? 'IN_OFFICE' : 'OUTSIDE_OFFICE', status: row.status === 'PRESENT' && row.is_late ? 'LATE' : row.status };
  });
  const all = history.map((row) => row.distance);
  const round = (value) => Math.round(value * 100) / 100;
  // The averages are those of the page, as they were.
  const summary = {
    totalRecords: total, averageDistance: all.length ? round(all.reduce((sum, d) => sum + d, 0) / all.length) : 0, withinRadiusPercentage: all.length ? round((history.filter((row) => row.isWithinRadius).length / all.length) * 100) : 0,
    farthestDistance: Math.max(0, ...all), closestDistance: all.length ? Math.min(...all) : 0, officeName: office.name, officeRadius: office.radius,
  };
  return res.json({ success: true, data: { history, summary, pagination } });
}));

// Position --------------------------------------------------------------------------------------

/** The phone keeps what it could not send and sends it again until the answer is a success. */
router.post('/mobile/location/ping', ...mine(), rateLimit({ max: 120, by: (req) => req.crmUser.id }), handle(async (req, res) => {
  const { lat, lon: lng, timestamp } = req.body || {};
  const at = timestamp ? new Date(timestamp) : new Date();
  if (Number.isNaN(at.getTime())) throw badRequest('lat, lon and timestamp are required.');
  const { tracking, distance, outside } = await attendance.saveLocation(req.employee, { lat, lng }, { at });
  return res.json({ success: true, message: 'Location ping processed successfully.', data: { employeeId: req.employee.id, latitude: Number(lat), longitude: Number(lng), isOutside: Boolean(outside), at: at.toISOString(), tracking, distance: distance ?? null } });
}));

router.get('/mobile/tracking/live', signedIn, can('attendance'), handle(async (req, res) => {
  const rows = await attendance.live(req.crmUser, req.query);
  const locations = rows.map((row) => ({
    sessionId: String(row.employee.id), employeeId: row.employee.id, employeeName: row.employee.name, employeeEmail: '', officeName: row.employee.branch_name, purpose: 'Attendance', startTime: iso(row.at),
    currentLocation: { latitude: row.lat, longitude: row.lng, accuracy: row.accuracy_m, timestamp: iso(row.at), isOutside: row.is_outside }, totalLocations: 1, isLocationEnabled: true,
  }));
  return res.json({ success: true, locations });
}));

module.exports = router;
