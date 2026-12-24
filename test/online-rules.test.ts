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
  expect(await rpc(stranger,'accept_invite',{code})).toBe(s);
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
