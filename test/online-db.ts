import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { newProject } from '../src/model/ops.ts';

export const ids = Array.from({ length: 7 }, () => crypto.randomUUID());
export const [owner, editor, listener, bandmate, stranger, inactive, unverified] = ids as [string,string,string,string,string,string,string];

/** Only the three Supabase-owned schemas are stand-ins. Roles really switch for every request. */
export async function database() {
  const db = new PGlite();
  await db.exec(`
    create role authenticated; create role anon;
    create schema auth; create schema storage; create schema realtime;
    grant usage on schema auth,storage,realtime to authenticated,anon;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,created_at timestamptz default now());
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.person',true),'')::uuid $$;
    create table storage.buckets(id text,name text,public boolean,file_size_limit int);
    create table storage.objects(bucket_id text,name text,metadata jsonb,primary key(bucket_id,name));
    alter table storage.objects enable row level security;
    create table realtime.messages(extension text);
    alter table realtime.messages enable row level security;
    grant select,insert,update,delete on storage.objects,realtime.messages to authenticated,anon;
    create function realtime.topic() returns text language sql stable as $$ select current_setting('test.topic',true) $$;
    create table realtime.sent(payload jsonb,event text,topic text);
    create function realtime.send(p jsonb,e text,t text,boolean) returns void language sql as $$ insert into realtime.sent values(p,e,t) $$;
  `);
  for (const name of ['001_studio','002_sounds','003_people']) await db.exec(readFileSync('supabase/migrations/' + name + '.sql','utf8'));
  for (const [i,id] of ids.entries()) {
    await db.query('insert into auth.users values($1,$2,$3)',[id,i+'@example.com',id===unverified?null:new Date()]);
    if (id!==inactive) await db.query('insert into public.passes values($1)',[i+'@example.com']);
    await db.query('insert into public.profiles values($1,$2,$2,\'\',$3)',[id,'user'+i,i===0]);
  }
  async function as<T = unknown>(user: string | null, query: string, params: unknown[] = []): Promise<T> {
    return db.transaction(async (tx) => {
      await tx.query("select set_config('test.person',$1,true)",[user??'']);
      await tx.exec(user ? 'set local role authenticated' : 'set local role anon');
      const {rows} = await tx.query<Record<string,T>>(query,params);
      return Object.values(rows[0] ?? {})[0] as T;
    });
  }
  const rpc = <T = unknown>(user: string | null, fn: string, args: Record<string, unknown>) =>
    as<T>(user,'select public.'+fn+'('+Object.keys(args).map((k,i)=>k+' => $'+(i+1)).join(',')+')',
      Object.values(args).map(x => x !== null && typeof x === 'object' ? JSON.stringify(x) : x));
  const doc = newProject('Start');
  const band = await rpc<string>(owner,'make_band',{title:'Band'});
  const s = await rpc<string>(owner,'new_song',{doc,b:band});
  for (const [who,target] of [[editor,{s,b:null,access:'editor',handle:'user1'}],[listener,{s,b:null,access:'listener',handle:'user2'}],
    [bandmate,{s:null,b:band,access:'editor',handle:'user3'}]] as const) await rpc(who,'accept_invite',{code:await rpc(owner,'invite',target)});
  return {db,as,rpc,s,doc,band};
}
