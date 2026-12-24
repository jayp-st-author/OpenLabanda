import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { database, owner, editor, listener, bandmate, stranger, inactive, unverified } from './online-db.ts';

let d: Awaited<ReturnType<typeof database>>;
beforeAll(async () => { d = await database(); }, 30000);
afterAll(async () => { await d?.db.close(); });

test('only verified guests with a role enter the room, and only editors can send edits', async () => {
  const {as,rpc,s} = d;
  for (const user of [owner, editor, listener, bandmate, stranger, inactive, unverified, null]) {
    const read = [owner, editor, listener, bandmate].includes(user!);
    const write = read && user !== listener;
    if (user) {
      for (const table of ['songs','members','versions']) {
        expect((await as<number>(user,'select count(*)::int from '+table))>0).toBe(read);
      }
      expect((await as<number>(user,'select count(*)::int from bands'))>0).toBe(user===owner || user===bandmate);
      expect((await as<number>(user,'select count(*)::int from passes'))>0).toBe(user===owner);
    }
    const get = rpc(user,'catch_up',{s,c:crypto.randomUUID(),since:0});
    if (read) expect(await get).toMatchObject({project:{name:'Start'}}); else await expect(get).rejects.toThrow();
    const edit = rpc(user,'send_batch',{s,c:crypto.randomUUID(),seq:1,edits:[{at:[],set:{name:'Edit'}}]});
    if (write) await edit; else await expect(edit).rejects.toThrow();
    const chat = as(user,"insert into messages(song,text) values($1,'hello') returning author",[s]);
    if (read) expect(await chat).toBe(user); else await expect(chat).rejects.toThrow();
    await expect(as(user,'select * from invites')).rejects.toThrow();
    await expect(as(user,'select * from batches')).rejects.toThrow();
    await expect(as(user,'update profiles set admin=true')).rejects.toThrow();
    await expect(as(user,"update members set role='editor'")).rejects.toThrow();
    await expect(as(user,"insert into messages(song,text,author) values($1,'hello',$2)",[s,owner])).rejects.toThrow();
    if (user!==owner) {
      await expect(as(user,"insert into passes values('guest@example.com')")).rejects.toThrow();
      await expect(rpc(user,'invite',{s,b:null,access:'editor'})).rejects.toThrow();
      await expect(rpc(user,'delete_song',{s})).rejects.toThrow();
    }
  }
});

test('single-use invites, revocation and oversized or malformed edits', async () => {
  const {as,rpc,s} = d;
  const code = await rpc<string>(owner,'invite',{s,b:null,access:'editor'});
  await expect(rpc(inactive,'accept_invite',{code})).rejects.toThrow();
  expect(await rpc(stranger,'accept_invite',{code})).toMatchObject({song:s});
  await expect(rpc(listener,'accept_invite',{code})).rejects.toThrow();
  const send = (edits: unknown) => rpc(stranger,'send_batch',{s,c:crypto.randomUUID(),seq:1,edits});
  for (const edits of [null,{},[42],[{}],[{at:[],set:{notes:'ü'.repeat(500000)}}]]) await expect(send(edits)).rejects.toThrow();
  await send([{at:[],set:{name:'OK'}}]);
  await as(owner,'delete from members where person=$1',[stranger]);
  await expect(send([])).rejects.toThrow();
});

test('a mix is public only while published, and a permitted copy keeps its private sounds', async () => {
  const {as,rpc,s,doc} = d;
  const other = await rpc<string>(stranger,'new_song',{doc});
  const upload = async (a: string,mime: string) => {
    const f = await rpc<string>(owner,'reserve_sound',{s,a,mime,size:4,compressed:false});
    await expect(rpc(owner,'finish_sound',{f})).rejects.toThrow();
    const insert = (who: string,i: number) => as(who,`insert into storage.objects values('sounds',$1,'{"size":4}')`,[f+'/'+i]);
    await expect(insert(stranger,0)).rejects.toThrow();
    await expect(insert(owner,1)).rejects.toThrow();
    await insert(owner,0);
    await rpc(owner,'finish_sound',{f});
    return f;
  };
  const f = await upload('take','audio/wav');
  const mix = await upload('mix','audio/mpeg');
  const visible = (who: string|null) => as<number>(who,'select count(*)::int from storage.objects');
  for (const who of [owner,editor,listener,bandmate]) expect(await visible(who)).toBe(2);
  for (const who of [stranger,inactive,unverified,null]) expect(await visible(who)).toBe(0);
  // Whoever may only listen can't take a sound along into a song of their own.
  await expect(rpc(listener,'link_sound',{s:other,a:'stolen',f})).rejects.toThrow('does not exist');
  await expect(as(listener,'insert into sounds values($1,$2,$3)',[other,'stolen',f])).rejects.toThrow('denied');
  await expect(rpc(editor,'publish',{s,mix,copyable:true})).rejects.toThrow();
  await expect(rpc(listener,'reserve_sound',{s,a:'x',mime:'test',size:1,compressed:false})).rejects.toThrow();
  expect(await rpc(owner,'room',{})).toEqual({used:8,mine:8,total:1e9,most:null});
  const num = await as<number>(owner,'select number from songs where id=$1',[s]);
  doc.assets.take={id:'take',name:'Take',ext:'wav',kind:'audio'};
  await rpc(owner,'save_version',{s,num,doc});
  await rpc(owner,'publish',{s,mix,copyable:false});
  expect(await visible(null)).toBe(1);
  expect(await rpc(null,'read_sound',{f})).toBeNull();
  expect(await as(null,'select listen from published($1)',[owner])).toBe(mix);
  await expect(rpc(stranger,'copy_song',{s})).rejects.toThrow();
  await rpc(owner,'publish',{s,mix,copyable:true});
  const copied = await rpc<string>(stranger,'copy_song',{s});
  const {project} = await rpc<{project:Record<string,unknown>}>(stranger,'catch_up',{s:copied,c:crypto.randomUUID(),since:0});
  // Its own id, and the rest in the same order, because the sound signature depends on that.
  expect(project.id).not.toBe(doc.id);
  expect(JSON.stringify({...project,id:doc.id})).toBe(JSON.stringify(doc));
  await rpc(owner,'publish',{s,mix:null,copyable:false});
  expect(await visible(null)).toBe(0);
  expect(await visible(stranger)).toBe(1);
  await rpc(owner,'delete_song',{s});
  expect(await as(owner,'select id from unused_sounds()')).toBe(mix);
  expect(await visible(stranger)).toBe(1);
  await rpc(stranger,'delete_song',{s:copied});
  expect(await as(stranger,'select id from unused_sounds()')).toBe(f);
});

test('an invitation by email is enough to come in, and only for that address', async () => {
  const {as,rpc,db,doc} = await database();
  try {
    const s = await rpc<string>(owner,'new_song',{doc});
    const ask = {s,b:null,access:'listener',mail:' 5@Example.com '};
    for (const who of [editor,stranger]) await expect(rpc(who,'invite',ask)).rejects.toThrow();
    const first = await rpc<string>(owner,'invite',ask);
    const code = await rpc<string>(owner,'invite',ask);
    expect(await as(owner,'select count(*)::int from sent_invites($1,null)',[s])).toBe(1);
    expect(await rpc(inactive,'whoami',{})).toMatchObject({invited:true});
    expect(await as(inactive,'select title from my_invites()')).toBe('Start');
    expect(await as(stranger,'select title from my_invites()')).toBeUndefined();
    // Seeing the invitation isn't being in the song yet.
    await expect(rpc(inactive,'catch_up',{s,c:crypto.randomUUID(),since:0})).rejects.toThrow();
    await expect(rpc(stranger,'accept_invite',{code})).rejects.toThrow();
    await expect(rpc(inactive,'accept_invite',{code:first})).rejects.toThrow();
    expect(await rpc(inactive,'accept_invite',{code})).toMatchObject({song:s});
    expect(await rpc(inactive,'whoami',{})).toMatchObject({invited:true});
    expect(await as(owner,"select kind from messages where song=$1",[s])).toBe('joined');
    await expect(as(inactive,"insert into messages(song,text,kind) values($1,'x','joined')",[s])).rejects.toThrow();

    // An address that was never confirmed proves nothing, and taking an invitation back closes the door again.
    await db.query("delete from passes where email='6@example.com'");
    await rpc(owner,'invite',{...ask,mail:'6@example.com'});
    expect(await rpc(unverified,'whoami',{})).toMatchObject({invited:false});
    await rpc(stranger,'end_invite',{i:await as(owner,"select id from sent_invites($1,null)",[s])});
    expect(await as(owner,'select count(*)::int from sent_invites($1,null)',[s])).toBe(1);
    await rpc(owner,'end_invite',{i:await as(owner,"select id from sent_invites($1,null)",[s])});
    expect(await as(owner,'select count(*)::int from sent_invites($1,null)',[s])).toBe(0);
  } finally { await db.close(); }
},30000);

test('roles, leaving, bands and deleting an account', async () => {
  const {as,rpc,db,s,band} = await database();
  try {
    const edit = (who: string) => rpc(who,'send_batch',{s,c:crypto.randomUUID(),seq:1,edits:[{at:[],set:{name:'By '+who.slice(0,4)}}]});
    await expect(rpc(editor,'set_role',{s,who:listener,access:'editor'})).rejects.toThrow();
    await rpc(owner,'set_role',{s,who:listener,access:'editor'});
    await edit(listener);
    expect(await as(owner,'select name from my_songs()')).toBe('By '+listener.slice(0,4));
    expect(await as(owner,'select updated_by from my_songs()')).toBe('user2');
    await rpc(owner,'set_role',{s,who:listener,access:'listener'});
    await expect(edit(listener)).rejects.toThrow();
    expect(await as<string>(bandmate,"select string_agg(handle||' '||role,',' order by handle) from song_people($1)",[s]))
      .toBe('user0 owner,user1 editor,user2 listener,user3 editor');
    expect(await as(stranger,'select handle from song_people($1)',[s])).toBeUndefined();

    await as(editor,'delete from members where person=$1',[listener]);
    expect(await as(owner,'select count(*)::int from members')).toBe(2);
    await as(editor,'delete from members where person=$1',[editor]);
    await expect(edit(editor)).rejects.toThrow();

    await edit(bandmate);
    await as(bandmate,"insert into messages(song,text) values($1,'hello')",[s]);
    await expect(rpc(bandmate,'set_band',{s,b:null})).rejects.toThrow();
    await expect(rpc(bandmate,'delete_account',{h:'user0'})).rejects.toThrow();
    await expect(rpc(owner,'delete_account',{h:'user0'})).rejects.toThrow();
    await rpc(bandmate,'delete_account',{h:'user3'});
    // What they did in someone else's song stays, without their name.
    expect((await db.query('select author from batches where song=$1 order by number',[s])).rows.map((r) => (r as {author:string|null}).author)).toEqual([listener,null]);
    expect(await as(owner,"select count(*)::int from messages where text='hello'")).toBe(0);
    expect((await db.query('select 1 from auth.users where id=$1',[bandmate])).rows).toHaveLength(0);

    await rpc(owner,'leave_band',{b:band});
    expect((await db.query('select 1 from bands')).rows).toHaveLength(0);
    expect(await as(owner,'select band from my_songs()')).toBeNull();
  } finally { await db.close(); }
},30000);

const MiB8 = 8388608;
const edits = (name: string) => [{at:[],set:{name}}];

test('new people start from what the owner saved, whatever an editor saves', async () => {
  const {as,rpc,db,s,doc} = await database();
  try {
    const send = (who: string,name: string) => rpc(who,'send_batch',{s,c:crypto.randomUUID(),seq:1,edits:edits(name)});
    const start = () => rpc<{project:{name:string};number:number;batches:unknown[];saved:number|null}>(listener,'catch_up',{s,c:crypto.randomUUID(),since:0});
    await send(editor,'One');
    await db.exec("update batches set at=now()-interval '2 days'");
    const forged = {...doc,name:'Forged'};
    await expect(rpc(editor,'save_version',{s,num:1,doc:forged})).rejects.toThrow('Give the version a name');
    await expect(rpc(listener,'save_version',{s,num:1,doc:forged,title:'Mine'})).rejects.toThrow();
    await rpc(editor,'save_version',{s,num:1,doc:forged,title:'Mine'});
    // The editor's is newer, and still neither the start nor a reason to forget changes. It doesn't rename the song either.
    expect(await start()).toMatchObject({project:{name:'Start'},number:0,batches:[{number:1}],saved:null});
    expect(await as(owner,'select name from songs')).toBe('One');

    // Nor is it what gets published when it has the same number.
    const mix = await rpc<string>(owner,'reserve_sound',{s,a:'mix-1',mime:'audio/mpeg',size:4,compressed:false});
    await as(owner,`insert into storage.objects values('sounds',$1,'{"size":4}')`,[mix+'/0']);
    await rpc(owner,'finish_sound',{f:mix});
    await expect(rpc(owner,'publish',{s,mix,copyable:true})).rejects.toThrow('has changed');

    await rpc(owner,'save_version',{s,num:1,doc:{...doc,name:'One'}});
    expect(await start()).toMatchObject({project:{name:'One'},number:1,batches:[]});
    expect((await rpc<{saved:number}>(owner,'catch_up',{s,c:crypto.randomUUID(),since:1})).saved).toBe(1);
    await expect(rpc(owner,'save_version',{s,num:2,doc})).rejects.toThrow('Refresh');

    for (const bad of [null,[],{},{...doc,format:'x'},{...doc,version:2},{...doc,tracks:{}},{...doc,assets:[]},{...doc,name:null}]) {
      await expect(rpc(owner,'save_version',{s,num:1,doc:bad})).rejects.toThrow('Invalid project');
      await expect(rpc(owner,'new_song',{doc:bad})).rejects.toThrow('Invalid project');
    }
    const huge = {...doc,notes:'x'.repeat(5e6)};
    await expect(rpc(owner,'save_version',{s,num:1,doc:huge})).rejects.toThrow('too large');
    await expect(rpc(owner,'new_song',{doc:huge})).rejects.toThrow('too large');

    for (let i=1; i<30; i++) await rpc(editor,'save_version',{s,num:1,doc,title:'V'+i});
    await expect(rpc(editor,'save_version',{s,num:1,doc,title:'One more'})).rejects.toThrow('30 versions');
    await rpc(bandmate,'save_version',{s,num:1,doc,title:'Another person'});
    const version = (who: string) => as<string>(owner,'select id from versions where author=$1 order by number desc,at desc',[who]);
    const old = await version(editor);
    for (const who of [editor,listener,stranger]) await expect(rpc(who,'delete_version',{v:old})).rejects.toThrow('Only the owner');
    await expect(as(editor,'delete from versions where id=$1',[old])).rejects.toThrow('denied');
    await rpc(owner,'delete_version',{v:old});
    await rpc(editor,'save_version',{s,num:1,doc,title:'One more'});
    // Without it, the changes that lead from an older one to here could be missing.
    await expect(rpc(owner,'delete_version',{v:await version(owner)})).rejects.toThrow('New people start');
  } finally { await db.close(); }
},30000);

test('only an admin opens the studio to a new address, and without a pass every other way in is closed', async () => {
  const {as,rpc,db,s,doc,band} = await database();
  try {
    await db.query("update profiles set name='Olga' where id=$1",[owner]);
    const own = await rpc<string>(listener,'new_song',{doc});
    const invite = (who: string,song: string,mail: string) => rpc<string>(who,'invite',{s:song,b:null,access:'editor',mail});
    await expect(invite(listener,own,'5@example.com')).rejects.toThrow('Only Olga can let new people in. Ask them to invite this address first.');
    await expect(invite(listener,own,'2@example.com')).rejects.toThrow("can't invite yourself");
    await expect(invite(owner,s,'0@example.com')).rejects.toThrow("can't invite yourself");
    expect(await rpc(inactive,'whoami',{})).toMatchObject({invited:false});
    // Someone who has a pass, or whom the admin has already asked, can be invited by anyone.
    await invite(listener,own,'4@example.com');
    const code = await invite(owner,s,'5@example.com');
    const second = await invite(listener,own,'5@example.com');
    await rpc(owner,'end_invite',{i:code});
    expect(await rpc(inactive,'whoami',{})).toMatchObject({invited:false});
    await expect(rpc(inactive,'accept_invite',{code:second})).rejects.toThrow('required');

    const theirs = await rpc<string>(bandmate,'make_band',{title:'Theirs'});
    await rpc(owner,'accept_invite',{code:await rpc(bandmate,'invite',{s:null,b:theirs,access:'editor',handle:'user0'})});
    const kept = await rpc<string>(bandmate,'new_song',{doc});
    await invite(bandmate,kept,'4@example.com');
    await rpc(owner,'invite',{s,b:null,access:'editor',mail:'3@example.com'});
    await as(owner,"delete from passes where email='3@example.com'");
    expect(await rpc(bandmate,'whoami',{})).toMatchObject({invited:false});
    const rows = async (query: string) => (await db.query<{n:number}>('select count(*)::int n from '+query,[bandmate])).rows[0]!.n;
    expect([await rows("invites where created_by=$1 or person=$1 or email='3@example.com'"),await rows('members where person=$1'),await rows('band_members where person=$1')]).toEqual([0,0,0]);
    // The band goes on under someone else, and the song is there again with a new pass.
    expect((await db.query('select person,admin from band_members where band=$1',[theirs])).rows).toEqual([{person:owner,admin:true}]);
    for (const song of [s,kept]) await expect(rpc(bandmate,'catch_up',{s:song,c:crypto.randomUUID(),since:0})).rejects.toThrow('private');
    await as(owner,"insert into passes values('3@example.com')");
    await rpc(bandmate,'catch_up',{s:kept,c:crypto.randomUUID(),since:0});
    await expect(rpc(bandmate,'catch_up',{s,c:crypto.randomUUID(),since:0})).rejects.toThrow('private');
    expect((await db.query('select 1 from band_members where band=$1',[band])).rows).toHaveLength(1);
  } finally { await db.close(); }
},30000);

test('sounds count as what they really take, and nobody can take all the room', async () => {
  const {as,rpc,db,s} = await database();
  try {
    const reserve = (who: string,a: string,size: number) => rpc<string>(who,'reserve_sound',{s,a,mime:'audio/wav',size,compressed:false});
    const put = (who: string,f: string,i: number,size: number) => as(who,"insert into storage.objects values('sounds',$1,$2)",[f+'/'+i,{size}]);
    const room = (who: string) => rpc<{used:number;mine:number;most:number|null}>(who,'room',{});
    await expect(reserve(editor,'huge',999999999)).rejects.toThrow('each person has 300 MB');
    const small = await reserve(editor,'small',1);
    await put(editor,small,0,MiB8);
    expect(await room(editor)).toMatchObject({used:MiB8,mine:MiB8,most:3e8});
    await expect(rpc(editor,'finish_sound',{f:small})).rejects.toThrow('incomplete');

    const whole = await reserve(editor,'whole',MiB8+4);
    await put(editor,whole,0,MiB8);
    await put(editor,whole,1,4);
    await rpc(editor,'finish_sound',{f:whole});
    expect((await room(editor)).mine).toBe(MiB8*2+4);

    for (let i=1; i<20; i++) await reserve(editor,'open'+i,1);
    await expect(reserve(editor,'open20',1)).rejects.toThrow('unfinished');
    // Going on with one of them is always possible, and keeps it.
    await db.exec("update studio.files set at=now()-interval '2 days'");
    await reserve(bandmate,'another',4);
    expect(await as(owner,"select count(*)::int from song_sounds($1)",[s])).toBe(2);
    // The one that really has something in it counts until its parts are deleted, by whoever sent them.
    expect((await room(editor)).mine).toBe(MiB8*2+4);
    expect(await as(editor,'select id from unused_sounds()')).toBe(small);
    expect(await as(bandmate,'select id from unused_sounds()')).toBeUndefined();
    await as(editor,"delete from storage.objects where name=$1",[small+'/0']);
    await as(editor,'select id from unused_sounds()');
    expect((await room(editor)).mine).toBe(MiB8+4);

    await db.exec('update studio.limits set person_bytes=10000000');
    await expect(reserve(editor,'more',2e6)).rejects.toThrow('each person has 10 MB');
    // Admins only share the total with everyone.
    await reserve(owner,'large',5e8);
    await expect(reserve(owner,'larger',5e8)).rejects.toThrow('no room left online');
  } finally { await db.close(); }
},30000);

test('songs and messages have limits', async () => {
  const {as,rpc,db,s,doc} = await database();
  try {
    await db.query("insert into songs(owner,name) select $1,'x' from generate_series(1,99)",[stranger]);
    await rpc(stranger,'new_song',{doc});
    await expect(rpc(stranger,'new_song',{doc})).rejects.toThrow('100 songs');
    const say = (who: string,text: string) => as(who,'insert into messages(song,text) values($1,$2)',[s,text]);
    await say(editor,'x'.repeat(2000));
    await expect(say(editor,'x'.repeat(2001))).rejects.toThrow();
    for (let i=1; i<60; i++) await say(editor,'Hello');
    await expect(say(editor,'Hello')).rejects.toThrow('Wait a minute');
    await say(listener,'Hello');
    await db.exec("update messages set at=now()-interval '2 minutes'");
    await say(editor,'Hello');
  } finally { await db.close(); }
},30000);

test('the database says who is here, and only it can', async () => {
  const {as,rpc,db,s} = await database();
  try {
    const tab = crypto.randomUUID();
    const who = {person:owner,name:'Someone else',color:'#ffffff',playhead:1};
    const tell = (user: string|null,about: unknown) => rpc(user,'tell',{s,tab,who:about});
    const sent = async () => (await db.query<{payload:unknown;topic:string}>("select payload,topic from realtime.sent where event='person'")).rows;
    await tell(listener,who);
    await tell(listener,null);
    expect(await sent()).toEqual([
      {topic:'song:'+s,payload:{tab,person:listener,who:{...who,person:listener,name:'user2'}}}, {topic:'song:'+s,payload:{tab,person:listener,who:null}},
    ]);
    for (const user of [stranger,inactive,unverified,null]) await expect(tell(user,who)).rejects.toThrow();
    await expect(tell(listener,{...who,color:'x'.repeat(10000)})).rejects.toThrow('too much');
    // Past the limit it is quietly dropped, and only for the one who says so much.
    for (let i=0; i<60; i++) await tell(listener,who);
    expect(await sent()).toHaveLength(40);
    await tell(editor,who);
    expect(await sent()).toHaveLength(41);
    await expect(db.transaction(async (tx) => {
      await tx.query("select set_config('test.person',$1,true),set_config('test.topic',$2,true)",[owner,'song:'+s]);
      await tx.exec('set local role authenticated');
      await tx.query("insert into realtime.messages values('broadcast')");
    })).rejects.toThrow('row-level security');
    expect(await as(owner,'select count(*)::int from realtime.messages')).toBe(0);
  } finally { await db.close(); }
},30000);

test('whoever is removed loses the sounds too, and profiles are for people who are in', async () => {
  const {as,rpc,db,s} = await database();
  try {
    const f = await rpc<string>(owner,'reserve_sound',{s,a:'take',mime:'audio/wav',size:4,compressed:false});
    await as(owner,`insert into storage.objects values('sounds',$1,'{"size":4}')`,[f+'/0']);
    await rpc(owner,'finish_sound',{f});
    const hears = async () => [!!await rpc(listener,'read_sound',{f}),await as(listener,'select count(*)::int from storage.objects')];
    expect(await hears()).toEqual([true,1]);
    await as(owner,'delete from members where person=$1',[listener]);
    expect(await hears()).toEqual([false,0]);

    expect(await as(stranger,'select count(*)::int from profiles')).toBe(7);
    for (const who of [inactive,unverified]) {
      await db.query('delete from passes where email=$1',[(who===inactive?5:6)+'@example.com']);
      expect(await as(who,'select count(*)::int from profiles')).toBe(0);
    }
    await expect(as(null,'select handle from profiles')).rejects.toThrow('denied');
    for (const who of [null,inactive,stranger]) {
      expect(await as(who,"select name from find_profile('user1')")).toBe('user1');
      for (const h of ['user','user%','User1','']) expect(await as(who,'select name from find_profile($1)',[h])).toBeUndefined();
    }
  } finally { await db.close(); }
},30000);

test('nothing is open that isn\'t on the list in docs/online.md', async () => {
  const {rows} = await d.db.query<{who:string;what:string}>(`
    select r.who,string_agg(p.pronamespace::regnamespace||'.'||p.proname,' ' order by p.pronamespace::regnamespace::text,p.proname) what
      from (values ('anon'),('authenticated')) r(who) join pg_proc p on has_function_privilege(r.who,p.oid,'execute')
      where p.pronamespace in ('public'::regnamespace,'studio'::regnamespace) group by r.who order by r.who`);
  const docs = readFileSync('docs/online.md','utf8');
  const open = Object.fromEntries(rows.map((r) => [r.who,r.what.split(' ')]));
  expect(open.anon).toEqual(['public.find_profile','public.published','public.read_sound','studio.part']);
  for (const name of open.authenticated!.filter((x) => x.startsWith('public.'))) expect(docs,name).toContain('`'+name.slice(7)+'`');
  expect(open.authenticated!.filter((x) => x.startsWith('studio.'))).toEqual(['active','admin','can_read','in_band','owns','part'].map((x) => 'studio.'+x));
  const bare = await d.db.query("select relname from pg_class where relkind='r' and relnamespace in ('public'::regnamespace,'studio'::regnamespace) and not relrowsecurity");
  expect(bare.rows).toEqual([]);
});
