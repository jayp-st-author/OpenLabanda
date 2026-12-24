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
  await expect(rpc(stranger,'link_sound',{s:other,a:'stolen',f})).rejects.toThrow();
  await expect(rpc(editor,'publish',{s,mix,copyable:true})).rejects.toThrow();
  await expect(rpc(listener,'reserve_sound',{s,a:'x',mime:'test',size:1,compressed:false})).rejects.toThrow();
  expect(await rpc(owner,'room',{})).toEqual({used:8,mine:8});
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
    await rpc(owner,'invite',{...ask,mail:'6@example.com'});
    await db.query("delete from passes where email='6@example.com'");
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
