const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
require('./support/api'); // points the app at the test databases when they are set
const app = require('../src/app');

const request = (server, method, path) =>
  new Promise((resolve, reject) => {
    const addr = server.address();
    const req = http.request(
      { hostname: '127.0.0.1', port: addr.port, path, method },
      (res) => {
        let raw = '';
        res.on('data', (c) => (raw += c));
        res.on('end', () => {
          resolve({ status: res.statusCode, body: JSON.parse(raw || '{}') });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });

test('GET /api/v1/health returns UP', async () => {
  const server = app.listen(0);
  try {
    const res = await request(server, 'GET', '/api/v1/health');
    assert.equal(res.status, 200);
    assert.equal(res.body.success, true);
    assert.equal(res.body.service, 'Hopkid-backend');
    assert.equal(res.body.status, 'UP');
  } finally {
    server.close();
  }
});

test('All modular domain health endpoints return UP (without HRM)', async () => {
  const server = app.listen(0);
  try {
    for (const domain of ['ecommerce', 'delivery-agent', 'pos', 'crm', 'auth']) {
      const res = await request(server, 'GET', `/api/v1/${domain}/health`);
      assert.equal(res.status, 200);
      assert.equal(res.body.success, true);
      assert.equal(res.body.status, 'UP');
    }
    const hrmRes = await request(server, 'GET', '/api/v1/hrm/health');
    assert.equal(hrmRes.status, 404);
  } finally {
    server.close();
  }
});

test('Unknown route returns 404 JSON', async () => {
  const server = app.listen(0);
  try {
    const res = await request(server, 'GET', '/api/v1/does-not-exist');
    assert.equal(res.status, 404);
    assert.equal(res.body.success, false);
  } finally {
    server.close();
  }
});

test('POST /api/v1/logs/client-events accepts valid batch and returns X-Request-Id', async () => {
  const server = app.listen(0);
  try {
    const addr = server.address();
    const payload = JSON.stringify({
      events: [
        {
          sourceApplication: 'CRM_ADMIN',
          level: 'warn',
          category: 'API_FAILURE',
          message: 'Test diagnostic event',
          metadata: { password: 'secret-value-should-be-redacted' },
        },
      ],
    });
    const res = await new Promise((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: addr.port,
          path: '/api/v1/logs/client-events',
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(payload),
            'X-Request-Id': 'req-test-correlation-123',
          },
        },
        (r) => {
          let raw = '';
          r.on('data', (c) => (raw += c));
          r.on('end', () => resolve({ status: r.statusCode, headers: r.headers, body: JSON.parse(raw || '{}') }));
        }
      );
      req.on('error', reject);
      req.write(payload);
      req.end();
    });
    assert.equal(res.status, 202);
    assert.equal(res.body.success, true);
    assert.equal(res.body.acceptedCount, 1);
    assert.equal(res.headers['x-request-id'], 'req-test-correlation-123');
  } finally {
    server.close();
  }
});
