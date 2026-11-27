'use strict';
// Local development only: runs the same Express app on http://localhost:3002.
const { buildApp } = require('./src/app');

const port = Number(process.env.PORT || 3002);
buildApp().listen(port, () => console.log(`S2 Announcements and Calendar listening on http://localhost:${port}`));
