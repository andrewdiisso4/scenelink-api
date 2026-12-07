'use strict';
const router = require('express').Router();
const pool = require('../config/database');
const {requireAdmin,JWT_SECRET} = require('../middleware/auth');
const H = require('../launch/shared');
const review = require('../services/business-ownership-review').makeOwnershipReview({pool,secret:JWT_SECRET});

router.use(H.noStore);
router.get('/business', requireAdmin, H.wrap(async (req,res) => res.json(await review.list(req.query))));
router.get('/business-users/:id/ownership', requireAdmin, H.wrap(async (req,res) => res.json(await review.read(req))));
router.post('/business-users/:id/ownership/preview', requireAdmin, H.wrap(async (req,res) => res.json(await review.preview(req))));
router.post('/business-users/:id/ownership/approve', requireAdmin, H.wrap(async (req,res) => res.json(await review.approve(req))));
router.patch('/business-users/:id', requireAdmin, H.wrap(async (req,res) => res.json(await review.setStatus(req))));

module.exports = router;
