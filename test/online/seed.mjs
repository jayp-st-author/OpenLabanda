// Two people to try the online studio with, on the Supabase server on this computer only.
//   node test/online/seed.mjs         makes them and prints how to start the studio
import { execSync } from 'node:child_process';
import { createClient } from '@supabase/supabase-js';

const PASSWORD = 'only-on-this-computer';
const PEOPLE = [{ handle: 'anna', name: 'Anna Local', admin: true }, { handle: 'ben', name: 'Ben Local', admin: false }];

const status = execSync('npx --yes supabase@latest status -o env', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
const env = Object.fromEntries([...status.matchAll(/^(\w+)="?([^"\r\n]*)"?/gm)].map((m) => [m[1], m[2]]));
if (!['127.0.0.1', 'localhost'].includes(new URL(env.API_URL).hostname)) throw new Error('This is only for a server on this computer.');

const db = createClient(env.API_URL, env.SECRET_KEY ?? env.SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const ok = ({ data, error }) => { if (error) throw error; return data; };
const { users } = ok(await db.auth.admin.listUsers({ perPage: 1000 }));
for (const { handle, name, admin } of PEOPLE) {
  const email = `${handle}@example.test`;
  const user = users.find((u) => u.email === email) ?? ok(await db.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true })).user;
  ok(await db.from('passes').upsert({ email }));
  ok(await db.from('profiles').upsert({ id: user.id, handle, name, admin }));
  console.log(`${name}: ${email}, password ${PASSWORD}`);
}
console.log(`\nStart the studio with these set, then open http://localhost:5181 and http://127.0.0.1:5181:
  VITE_SUPABASE_URL=${env.API_URL} VITE_SUPABASE_KEY=${env.PUBLISHABLE_KEY} npx vite --port 5181 --host 127.0.0.1`);
