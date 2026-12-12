'use strict';

const express = require('express');
const pool = require('../config/database');
const { requireAuth } = require('../middleware/auth');
const H = require('../launch/shared');
const loyalty = require('../loyalty/service');

const router = express.Router();

function readLoyalty(db) {
  return H.wrap(async (req, res) => {
    res.json(await loyalty.snapshot(db, req.user.id));
  });
}

router.get('/me', requireAuth, H.noStore, readLoyalty(pool));

function install({ router: launchRouter, pool: db, auth }) {
  launchRouter.get('/loyalty/me', auth.requireAuth, H.noStore, readLoyalty(db));
}

module.exports = router;
module.exports.install = install;
