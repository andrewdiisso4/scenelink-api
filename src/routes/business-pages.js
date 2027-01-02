'use strict';

const path = require('path');
const express = require('express');

const router = express.Router();
const page = path.join(__dirname, '../../web/frontend/business.html');

// Friendly URLs for the static Business Portal. Netlify rewrites the same paths.
function sendBusinessPortal(req, res) {
  res.sendFile(page, error => {
    if (error && !res.headersSent) {
      res.status(404).type('html').send('Business portal is unavailable');
    }
  });
}

for (const route of ['/for-business', '/business/login', '/pricing', '/claim', '/business/invite', '/business/team']) {
  router.get(route, sendBusinessPortal);
}

const developersPage = path.join(__dirname, '../../web/frontend/developers.html');
router.get(['/developers', '/developers/keys'], (req, res) => {
  res.sendFile(developersPage, error => {
    if (error && !res.headersSent) res.status(404).type('html').send('Developer docs are unavailable');
  });
});
router.get('/openapi-v1-public.json', (req, res) => {
  res.sendFile(path.join(__dirname, '../../web/frontend/openapi-v1-public.json'));
});


module.exports = router;
