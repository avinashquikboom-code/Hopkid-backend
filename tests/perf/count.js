/** Loaded with `node -r` by bench.js: every answer says in X-Queries how many queries ran since the request came in. */
const http = require('node:http');
const { Client } = require('pg');

let queries = 0;
const { query } = Client.prototype;
Client.prototype.query = function counted(...args) {
  queries += 1;
  return query.apply(this, args);
};

const { emit } = http.Server.prototype;
http.Server.prototype.emit = function onRequest(event, req, res) {
  if (event === 'request') {
    if (req.url === '/__memory') {
      global.gc?.();
      const { rss, heapUsed } = process.memoryUsage();
      return res.end(JSON.stringify({ rssMb: Math.round(rss / 1048576), heapMb: Math.round(heapUsed / 1048576), peakRssMb: Math.round(process.resourceUsage().maxRSS / 1024) }));
    }
    const before = queries;
    const { writeHead } = res;
    res.writeHead = function withCount(...args) {
      this.setHeader('X-Queries', queries - before);
      return writeHead.apply(this, args);
    };
  }
  return emit.apply(this, arguments);
};
