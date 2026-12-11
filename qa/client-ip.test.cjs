'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const express=require('express');
const jwt=require('jsonwebtoken');
const {clientIp}=require('../src/middleware/clientIp');
const {withClientIpLimit}=require('../src/middleware/rateLimits');

function req({trust=1, ip='192.0.2.50', headers={}}={}) {
  return {ip, headers, app:{get(name){return name==='trust proxy'?trust:undefined;}}};
}

test('forwarded headers do not choose a bucket unless the proxy hop is trusted', () => {
  const headers={
    'x-forwarded-for':'203.0.113.8, 192.0.2.50',
    'x-nf-client-connection-ip':'203.0.113.8',
    'x-from':'Netlify',
    'cf-connecting-ip':'198.51.100.9',
  };
  assert.equal(clientIp(req({trust:false, ip:'127.0.0.1', headers})), '127.0.0.1');
  assert.equal(clientIp(req({trust:1, ip:'192.0.2.50', headers:{'x-nf-client-connection-ip':'203.0.113.8','x-forwarded-for':'203.0.113.8, 192.0.2.50'}})), '192.0.2.50');
  assert.equal(clientIp(req({headers})), '203.0.113.8');
  assert.equal(clientIp(req({ip:'::ffff:192.0.2.50', headers})), '203.0.113.8');
  assert.equal(clientIp(req({headers:{...headers, 'x-nf-client-connection-ip':'203.0.113.8, 198.51.100.1'}})), '192.0.2.50');
  assert.equal(clientIp(req({headers:{...headers, 'x-nf-client-connection-ip':'198.51.100.77'}})), '192.0.2.50');
});

test('two visitors behind one Netlify edge get different keys', () => {
  const edge='192.0.2.50';
  const one=clientIp(req({ip:edge, headers:{'x-from':'Netlify','x-nf-client-connection-ip':'203.0.113.10','x-forwarded-for':'203.0.113.10, 192.0.2.50'}}));
  const two=clientIp(req({ip:edge, headers:{'x-from':'Netlify','x-nf-client-connection-ip':'203.0.113.11','x-forwarded-for':'203.0.113.11, 192.0.2.50'}}));
  assert.equal(one, '203.0.113.10');
  assert.equal(two, '203.0.113.11');
  assert.notEqual(one, two);
});

test('a configured signature is required before the Netlify marker can select the visitor', () => {
  const previous=process.env.NETLIFY_PROXY_SIGNING_SECRET;
  const secret='test-only-netlify-proxy-secret';
  process.env.NETLIFY_PROXY_SIGNING_SECRET=secret;
  const headers={
    'x-from':'Netlify',
    'x-nf-client-connection-ip':'203.0.113.20',
    'x-forwarded-for':'203.0.113.20, 192.0.2.50',
  };
  try {
    assert.equal(clientIp(req({headers})), '192.0.2.50');
    headers['x-nf-sign']=jwt.sign({iss:'netlify'}, secret, {algorithm:'HS256', expiresIn:'5m'});
    assert.equal(clientIp(req({headers})), '203.0.113.20');
    headers['x-nf-sign']=jwt.sign({iss:'netlify'}, 'different-secret-value', {algorithm:'HS256', expiresIn:'5m'});
    assert.equal(clientIp(req({headers})), '192.0.2.50');
  } finally {
    if (previous===undefined) delete process.env.NETLIFY_PROXY_SIGNING_SECRET;
    else process.env.NETLIFY_PROXY_SIGNING_SECRET=previous;
  }
});

test('a trusted proxy CIDR accepts the Netlify client address', () => {
  const previous=process.env.TRUSTED_PROXY_CIDRS;
  process.env.TRUSTED_PROXY_CIDRS='192.0.2.0/24';
  try {
    assert.equal(clientIp(req({headers:{'x-nf-client-connection-ip':'203.0.113.30'}})), '203.0.113.30');
    assert.equal(clientIp(req({ip:'198.51.100.8', headers:{'x-nf-client-connection-ip':'203.0.113.30','x-from':'Netlify','x-forwarded-for':'203.0.113.30'}})), '198.51.100.8');
  } finally {
    if (previous===undefined) delete process.env.TRUSTED_PROXY_CIDRS;
    else process.env.TRUSTED_PROXY_CIDRS=previous;
  }
});

test('auth limiter splits Netlify visitors and still caps one edge', async () => {
  const app=express();
  app.set('trust proxy', 1);
  const limiter=withClientIpLimit({windowMs:60*1000, max:2, edgeMax:3, message:{error:'limited'}});
  app.get('/login', limiter, (_req, res)=>res.json({ok:true}));
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  const base='http://127.0.0.1:'+server.address().port+'/login';
  const hit=(client, edge='192.0.2.50')=>fetch(base,{headers:{
    'x-from':'Netlify',
    'x-nf-client-connection-ip':client,
    'x-forwarded-for':client+', '+edge,
  }});
  try {
    for (const client of ['203.0.113.1','203.0.113.1','203.0.113.2']) {
      assert.equal((await hit(client)).status, 200);
    }
    assert.equal((await hit('203.0.113.1')).status, 429);
    assert.equal((await hit('203.0.113.2')).status, 429);
    assert.equal((await hit('203.0.113.3')).status, 429);
    const direct=spoof=>fetch(base,{headers:{'x-forwarded-for':spoof+', 198.51.100.8','x-nf-client-connection-ip':spoof,'cf-connecting-ip':spoof}});
    assert.equal((await direct('203.0.113.9')).status, 200);
    assert.equal((await direct('203.0.113.10')).status, 200);
    assert.equal((await direct('203.0.113.11')).status, 429);
  } finally { await new Promise(resolve=>server.close(resolve)); }
});
