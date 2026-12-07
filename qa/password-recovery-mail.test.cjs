'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
process.env.EMAIL_PROVIDER='disabled';
const mailer=require('../src/services/mailer');
const nodemailer=require('nodemailer');

test('password recovery keeps the one-time reset URL in both HTML and plain-text mail',async()=>{
 const resetUrl='https://scenelink.app/reset-password.html#token='+'a'.repeat(64);
 const template=mailer.passwordResetEmail({name:'Fictional <Member>',resetUrl});
 assert.match(template.html,/Fictional &lt;Member&gt;/);
 assert(template.html.includes('href="'+resetUrl+'"'));
 assert.equal(typeof template.text,'string','stripping HTML would discard the only reset link');
 assert(template.text.includes(resetUrl),'plain-text clients need the complete fragment-bearing link');
 assert.match(template.text,/1 hour/);assert.match(template.text,/ignore this email/i);
 const transport=nodemailer.createTransport({streamTransport:true,buffer:true,disableFileAccess:true,disableUrlAccess:true});
 try{
  const result=await transport.sendMail({from:'SceneLink <sender@example.invalid>',to:{address:'recipient@example.invalid'},...template,textEncoding:'base64'});
  const message=result.message.toString();
  assert.match(message,/Content-Type: multipart\/alternative/);
  const part=message.match(/Content-Type: text\/plain;[^\r\n]+\r?\nContent-Transfer-Encoding: base64\r?\n\r?\n([A-Za-z0-9+/=\r\n]+)(?=\r?\n--)/);
  assert(part,'the compiled email contains a plain-text MIME part');
  assert(Buffer.from(part[1].replace(/\s/g,''),'base64').toString('utf8').includes(resetUrl));
  assert.deepEqual(result.envelope.to,['recipient@example.invalid']);
 }finally{transport.close();}
});
