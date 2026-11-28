'use strict';
// S2 Announcements and Calendar (owner: Youssef Mostafa). Also owns the frontend
// (Amazon S3 website bucket) and API Gateway. The same Express app runs locally
// (server.js) and in AWS Lambda (lambda.js), behind API Gateway and behind S2's
// internal load balancer (calls from S1 and S3).
const express = require('express');
const { base, notFound, errorHandler } = require('./lib/web');

function buildApp() {
  const app = express();
  base(app);
  app.use(require('./routes/announcements'));
  app.use(require('./routes/calendar'));
  app.use(notFound());
  app.use(errorHandler());
  return app;
}

module.exports = { buildApp };
