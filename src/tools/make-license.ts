#!/usr/bin/env node
// Issues a license key. The private key lives outside the repo (~/.costellia) and is
// never committed. Usage: node dist/tools/make-license.js buyer@example.com [years]
//
// Excluded from the published tarball: signing keys is a maintainer's job, and the
// tool has no business sitting in every user's node_modules.
import { readFileSync } from 'node:fs';
import { createPrivateKey, sign } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';

const [email, years = '1'] = process.argv.slice(2);
if (!email) {
  console.error('usage: make-license.js <email> [years]');
  process.exit(1);
}
const privateKey = createPrivateKey(readFileSync(join(homedir(), '.costellia/license-private.pem')));
const issued = new Date();
const until = new Date(issued);
until.setFullYear(until.getFullYear() + Number(years));

const payload = Buffer.from(JSON.stringify({
  email,
  plan: 'pro',
  issued: issued.toISOString(),
  updatesUntil: until.toISOString(),
}));
const b64url = (b: Buffer) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
console.log(`${b64url(payload)}.${b64url(sign(null, payload, privateKey))}`);
