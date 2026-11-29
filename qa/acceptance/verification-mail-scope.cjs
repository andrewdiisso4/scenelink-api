'use strict';

const {AsyncLocalStorage} = require('node:async_hooks');
const VERIFICATION_PATH = '/api/auth/verification/request';

// Overlay only the QA process. In every other request, the existing disabled
// mailer remains authoritative; even concurrent signup cannot send a welcome.
function installMailScope(mailer, adapter) {
  const scope = new AsyncLocalStorage();
  const tag = Symbol('one QA verification request');
  const isReady = mailer.isReady.bind(mailer);
  const sendMail = mailer.sendMail.bind(mailer);
  mailer.isReady = () => scope.getStore()===tag ? adapter.ready() : isReady();
  mailer.sendMail = args => scope.getStore()===tag ? adapter.send(args) : sendMail(args);
  return next => scope.run(tag,next);
}

// The environment marker is independently verified before preparation. A durable
// insert commits before provider access, and a repeated run ID cannot send again
// even after a restart or across instances. Store no email, token or secret.
async function prepareAttemptLedger(client) {
  await client.query(`CREATE TABLE IF NOT EXISTS public.scenelink_acceptance_mail_attempt(
    run_id text PRIMARY KEY CHECK(run_id ~ '^[0-9a-f]{32}$'),
    claimed_at timestamptz NOT NULL DEFAULT now())`);
}

function bindAttempt() {
  let pool;
  return {
    attach(connection) { if (pool) throw Error('Already bound'); pool=connection; },
    async isClaimed(runId) {
      if (!pool || !/^[a-f0-9]{32}$/.test(runId)) throw Error('QA attempt ledger not ready');
      return (await pool.query({text:'SELECT 1 FROM public.scenelink_acceptance_mail_attempt WHERE run_id=$1',values:[runId],query_timeout:2000})).rowCount===1;
    },
    async claim(runId) {
      if (!pool || !/^[a-f0-9]{32}$/.test(runId)) return false;
      const result=await pool.query({text:'INSERT INTO public.scenelink_acceptance_mail_attempt(run_id) VALUES($1) ON CONFLICT DO NOTHING RETURNING run_id',values:[runId],query_timeout:2000});
      return result.rowCount===1;
    }
  };
}
module.exports={VERIFICATION_PATH,installMailScope,prepareAttemptLedger,bindAttempt};
