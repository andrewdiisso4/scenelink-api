'use strict';
// Refuse traffic before required schema exists. Initialization errors are fatal.
async function start({app,pool,initialize,port,env=process.env}) {
  await initialize();
  const r=await pool.query("SELECT version FROM launch_schema_versions WHERE version='social-search-2026-09-09'");
  if(!r.rows.length)throw new Error('Required launch migration 007 is missing');
  const rooms=await pool.query("SELECT version FROM launch_schema_versions WHERE version='connected-rooms-2026-09-09'");
  if(!rooms.rows.length)throw new Error('Required decision-room migration 008 is missing');
  const accounts=await pool.query("SELECT version FROM launch_schema_versions WHERE version='account-compatibility-2026-09-15'");
  if(!accounts.rows.length)throw new Error('Required account compatibility migration 009 is missing');
  const ownership=await pool.query("SELECT version FROM launch_schema_versions WHERE version='email-ownership-2026-10-27'");
  if(!ownership.rows.length)throw new Error('Required email ownership migration 010 is missing');
  const rsvps=await pool.query("SELECT version FROM launch_schema_versions WHERE version='event-rsvps-2026-10-30'");
  if(!rsvps.rows.length)throw new Error('Required event RSVP migration 012 is missing');
  const social=await pool.query("SELECT version FROM launch_schema_versions WHERE version='social-profile-messaging-2026-10-30'");
  if(!social.rows.length)throw new Error('Required social profile/messaging migration 013 is missing');
  const welcome=await pool.query("SELECT version FROM launch_schema_versions WHERE version='signup-welcome-2026-11-08'");
  if(!welcome.rows.length)throw new Error('Required signup welcome migration 014 is missing');
  const lists=await pool.query("SELECT version FROM launch_schema_versions WHERE version='private-list-invitations-2026-11-09'");
  if(!lists.rows.length)throw new Error('Required private-list migration 016 is missing');
  const deletionReceipts=await pool.query("SELECT version FROM launch_schema_versions WHERE version='account-deletion-receipts-2026-11-24'");
  if(!deletionReceipts.rows.length)throw new Error('Required account deletion receipt migration 018 is missing');
  const newsletter=await pool.query("SELECT version FROM launch_schema_versions WHERE version='newsletter-opt-in-2026-11-27'");
  if(!newsletter.rows.length)throw new Error('Required newsletter opt-in migration 019 is missing');
  const graph=await pool.query("SELECT version FROM launch_schema_versions WHERE version='social-graph-2026-12-09'");
  if(!graph.rows.length)throw new Error('Required social graph migration 025 is missing');
  await pool.query('SELECT revision FROM lists LIMIT 0');
  await pool.query('SELECT auth_version FROM users LIMIT 0');
  await pool.query('SELECT audience FROM posts LIMIT 0');
  await pool.query('SELECT last_read_message_id FROM conversation_participants LIMIT 0');
  return await new Promise((resolve,reject)=>{
    const server=app.listen(port,()=>{console.log('[launch] API ready');resolve(server);});server.once('error',reject);
  });
}
module.exports={start};
