'use strict';

const express = require('express');
const pool = require('../config/database');
const H = require('../launch/shared');
const auth = require('../middleware/auth');
const keys = require('../services/developer-keys');

const router = express.Router();

function ownerFrom(req) {
  if (req.user && req.user.role === 'business') return {kind: 'business', id: req.user.id};
  return {kind: 'user', id: req.user.id};
}

router.get('/keys', auth.requireBusinessOrUserAuth, H.noStore, H.wrap(async (req, res) => {
  res.json({keys: await keys.listKeys(pool, ownerFrom(req))});
}));

router.post('/keys', auth.requireBusinessOrUserAuth, H.noStore, H.wrap(async (req, res) => {
  const created = await keys.createKey(pool, ownerFrom(req), req.body && req.body.name);
  res.status(201).json({
    key: created.key,
    record: created.record,
    message: 'Copy this key now. SceneLink stores only a hash and cannot show it again.',
  });
}));

router.delete('/keys/:id', auth.requireBusinessOrUserAuth, H.noStore, H.wrap(async (req, res) => {
  res.json({ok: true, key: await keys.revokeKey(pool, ownerFrom(req), req.params.id)});
}));

module.exports = router;
