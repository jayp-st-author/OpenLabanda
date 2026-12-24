-- Part three: invitations that wait for an answer, who is in a song, bands, and leaving for good.
begin;

-- When it was last changed, so a new picture gets a new address. Null: no picture.
alter table public.profiles add column picture timestamptz;
grant select(picture) on public.profiles to authenticated;
grant insert(picture),update(picture) on public.profiles to authenticated;

-- What someone did in other people's songs stays when their account goes. Only their name goes.
alter table public.batches alter column author drop not null, drop constraint batches_author_fkey,
  add foreign key(author) references public.profiles on delete set null;
alter table public.versions alter column author drop not null, drop constraint versions_author_fkey,
  add foreign key(author) references public.profiles on delete set null;
alter table public.messages drop constraint messages_author_fkey, add foreign key(author) references public.profiles on delete cascade;
alter table public.members drop constraint members_person_fkey, add foreign key(person) references public.profiles on delete cascade;
alter table public.band_members drop constraint band_members_person_fkey, add foreign key(person) references public.profiles on delete cascade;
alter table public.songs drop constraint songs_band_fkey, add foreign key(band) references public.bands on delete set null,
  add column updated_by uuid references public.profiles on delete set null;

-- `key` makes sending the same message twice harmless. Only the database can say that someone joined.
alter table public.messages add column key uuid, add column kind text not null default 'text' check(kind in ('text','joined')),
  add unique(song,author,key);
grant insert(key) on public.messages to authenticated;

-- An invitation is a secret link, or waits for one email address or one person.
alter table public.invites drop constraint invites_pkey, alter column token drop not null, add unique(token),
  add column id uuid primary key default gen_random_uuid(), add column email text check(email=lower(btrim(email)) and email like '%_@_%'),
  add column person uuid references public.profiles on delete cascade, add check(num_nonnulls(token,email,person)=1),
  drop constraint invites_created_by_fkey, add foreign key(created_by) references public.profiles on delete cascade;
create index on public.invites(email);

-- Without a pass, an invitation by email opens the studio only when it comes from an admin.
create function studio.let_in(mail text) returns boolean language sql stable security definer set search_path = '' as $$
  select exists(select from public.passes where email=mail) or exists(select from public.invites i join public.profiles p on p.id=i.created_by
    where i.email=mail and i.expires_at>now() and p.admin)
$$;
create or replace function studio.active() returns boolean language sql stable security definer set search_path = '' as $$
  select exists(select from auth.users u where u.id=auth.uid() and u.email_confirmed_at is not null and studio.let_in(lower(u.email)))
$$;
create function studio.for_me(i public.invites) returns boolean language sql stable security definer set search_path = '' as $$
  select i.expires_at>now() and coalesce(i.person=auth.uid() or
    i.email=(select lower(email) from auth.users where id=auth.uid() and email_confirmed_at is not null),false)
$$;
create function studio.can_invite(s uuid,b uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select num_nonnulls(s,b)=1 and (studio.owns(s) or studio.in_band(b,true))
$$;
create or replace function studio.join_group(s uuid,b uuid,who uuid,access text) returns void language plpgsql set search_path = '' as $$
begin
  if s is null then
    insert into public.band_members values(b,who,false) on conflict do nothing;
  elsif not exists(select from public.songs where id=s and owner=who) then
    insert into public.members values(s,who,access) on conflict do nothing;
    if found then insert into public.messages(song,author,text,kind) values(s,who,'joined','joined'); end if;
  end if;
end $$;

drop function public.invite(uuid,uuid,text,text);
drop function public.accept_invite(text);
-- Returns what goes behind #invite= in the link. For a person or an address it only works for them.
create function public.invite(s uuid,b uuid,access text,handle text default null,mail text default null) returns text language plpgsql security definer set search_path = '' as $$
declare code text; who uuid; made uuid;
begin
  if not coalesce(studio.can_invite(s,b),false) then raise exception 'Only the owner can invite people.'; end if;
  if handle is not null then
    select id into who from public.profiles p where p.handle=lower(btrim(invite.handle));
    if not found then raise exception 'Nobody here has that handle.'; end if;
    if who=auth.uid() or exists(select from public.members where song=s and person=who) or exists(select from public.band_members where band=b and person=who)
      then raise exception 'This person is already in.'; end if;
  elsif mail is null then
    code := gen_random_uuid()::text || gen_random_uuid()::text;
  end if;
  mail := lower(btrim(mail));
  if mail=(select lower(email) from auth.users where id=auth.uid()) then raise exception 'You can''t invite yourself.'; end if;
  if mail is not null and not studio.admin() and not studio.let_in(mail) then
    raise exception 'Only % can let new people in. Ask them to invite this address first.',
      coalesce((select p.name from public.profiles p join auth.users u on u.id=p.id where p.admin order by u.created_at,u.id limit 1),'the owner of this studio');
  end if;
  delete from public.invites i where i.song is not distinct from s and i.band is not distinct from b and (i.person=who or i.email=mail);
  insert into public.invites(token,person,email,song,band,role,created_by,expires_at)
    values(case when code is not null then sha256(convert_to(code,'UTF8')) end,who,case when who is null then mail end,s,b,access,auth.uid(),
      now()+case when code is null then interval '30 days' else interval '7 days' end) returning id into made;
  return coalesce(code,made::text);
end $$;
create function public.accept_invite(code text) returns json language plpgsql security definer set search_path = '' as $$
declare i public.invites;
begin
  if not studio.active() then raise exception 'An invitation to the studio is required.'; end if;
  if not exists(select from public.profiles where id=auth.uid()) then raise exception 'Make your profile first.'; end if;
  delete from public.invites x where expires_at>now() and (token=sha256(convert_to(code,'UTF8')) or (x.id::text=code and studio.for_me(x))) returning * into i;
  if not found then raise exception 'This invitation is no longer valid.'; end if;
  if i.email is not null and exists(select from public.profiles where id=i.created_by and admin) then insert into public.passes values(i.email) on conflict do nothing; end if;
  perform studio.join_group(i.song,i.band,auth.uid(),i.role);
  return json_build_object('song',i.song,'band',i.band);
end $$;
create function public.my_invites() returns table(id uuid,song uuid,band uuid,title text,role text,sender text,expires_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select i.id,i.song,i.band,coalesce(s.name,b.name),i.role,p.name,i.expires_at from public.invites i
    join public.profiles p on p.id=i.created_by left join public.songs s on s.id=i.song left join public.bands b on b.id=i.band
    where studio.for_me(i) order by i.expires_at desc
$$;
create function public.sent_invites(s uuid,b uuid) returns table(id uuid,handle text,email text,role text,expires_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select i.id,p.handle,i.email,i.role,i.expires_at from public.invites i left join public.profiles p on p.id=i.person
    where studio.can_invite(s,b) and (i.song=s or i.band=b) and i.expires_at>now() order by i.expires_at desc
$$;
-- By the one who sent it, or as a no from the one who got it.
create function public.end_invite(i uuid) returns void language sql security definer set search_path = '' as $$
  delete from public.invites x where x.id=i and (studio.for_me(x) or studio.can_invite(x.song,x.band))
$$;

create function public.whoami() returns json language sql stable security definer set search_path = '' as $$
  select json_build_object('invited',studio.active(),'profile',
    (select json_build_object('id',id,'handle',handle,'name',name,'bio',bio,'picture',picture,'admin',admin) from public.profiles where id=auth.uid()))
$$;
create function public.my_songs() returns table(id uuid,name text,owner uuid,owner_name text,role text,band uuid,band_name text,updated_at timestamptz,updated_by text,published boolean,allow_copy boolean)
language sql stable security definer set search_path = '' as $$
  select a.id,a.name,a.owner,o.name,case when a.owner=auth.uid() then 'owner' when studio.can_read(a.id,true) then 'editor' else 'listener' end,
    a.band,b.name,a.updated_at,u.name,a.published_at is not null,a.allow_copy
    from public.songs a join public.profiles o on o.id=a.owner left join public.profiles u on u.id=a.updated_by left join public.bands b on b.id=a.band
    where studio.can_read(a.id) order by a.updated_at desc
$$;
create function public.song_people(s uuid) returns table(id uuid,handle text,name text,picture timestamptz,role text,in_band boolean)
language sql stable security definer set search_path = '' as $$
  select p.id,p.handle,p.name,p.picture,case when p.id=a.owner then 'owner' when g.person is not null then 'editor' else m.role end,g.person is not null
    from public.songs a cross join public.profiles p left join public.members m on m.song=a.id and m.person=p.id
    left join public.band_members g on g.band=a.band and g.person=p.id
    where a.id=s and studio.can_read(s) and (p.id=a.owner or m.person is not null or g.person is not null)
    order by p.id<>a.owner,p.name
$$;
create function public.song_sounds(s uuid) returns table(asset text,file uuid,bytes int,ready boolean)
language sql stable security definer set search_path = '' as $$
  select a.asset,a.file,f.bytes,f.ready from public.sounds a join studio.files f on f.id=a.file where a.song=s and studio.can_read(s)
$$;

create function public.set_role(s uuid,who uuid,access text) returns void language plpgsql security definer set search_path = '' as $$
begin
  if not studio.owns(s) then raise exception 'Only the owner can change this.'; end if;
  update public.members set role=access where song=s and person=who;
end $$;
create function public.set_band(s uuid,b uuid) returns void language plpgsql security definer set search_path = '' as $$
begin
  if not studio.owns(s) or (b is not null and not studio.in_band(b)) then raise exception 'Only the owner can change this.'; end if;
  update public.songs set band=b where id=s;
end $$;
create policy leave on public.members for delete to authenticated using(person=auth.uid());
create function studio.leave_band(b uuid,who uuid) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform from public.bands where id=b for update;
  delete from public.band_members where band=b and person=who;
  if not exists(select from public.band_members where band=b) then delete from public.bands where id=b;
  elsif not exists(select from public.band_members where band=b and admin) then
    update public.band_members set admin=true where band=b and person=(select person from public.band_members where band=b order by person limit 1);
  end if;
end $$;
create function public.leave_band(b uuid) returns void language sql security definer set search_path = '' as $$
  select studio.leave_band(b,auth.uid())
$$;

-- Taking a pass away ends everything that would keep the door open. What is theirs stays, closed to them.
create function studio.pass_taken() returns trigger language plpgsql security definer set search_path = '' as $$
declare who uuid := (select id from auth.users where lower(email)=old.email); b uuid;
begin
  delete from public.invites where email=old.email or person=who or created_by=who;
  delete from public.members where person=who;
  for b in select m.band from public.band_members m where m.person=who and exists(select from public.band_members o where o.band=m.band and o.person<>who) loop
    perform studio.leave_band(b,who);
  end loop;
  return null;
end $$;
create trigger taken after delete on public.passes for each row execute function studio.pass_taken();

-- For people without an account, and for seeing whether a handle is free: one profile, for exactly this handle.
create function public.find_profile(h text) returns table(id uuid,handle text,name text,bio text,picture timestamptz)
language sql stable security definer set search_path = '' as $$
  select p.id,p.handle,p.name,p.bio,p.picture from public.profiles p where p.handle=h
$$;

create function studio.check_message() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  -- One at a time for each person, or many at once would each see too few.
  perform pg_advisory_xact_lock(hashtextextended('chat '||new.author,0));
  if (select count(*) from public.messages where author=new.author and kind='text' and at>now()-interval '1 minute')>=60
    then raise exception 'These are too many messages at once. Wait a minute.'; end if;
  return new;
end $$;
create trigger checked before insert on public.messages for each row when(new.kind='text') execute function studio.check_message();

-- Who is in the song and where. The database says who it is; a null 'who' means that this tab has left.
-- More than 40 in ten seconds is more than two busy tabs say, and is dropped.
create unlogged table studio.told(person uuid primary key, since timestamptz not null default now(), n int not null default 1);
alter table studio.told enable row level security;
create function public.tell(s uuid,tab uuid,who jsonb) returns void language plpgsql security definer set search_path = '' as $$
declare count int;
begin
  if not studio.can_read(s) then raise exception 'This song is private.'; end if;
  if octet_length(who::text)>10000 then raise exception 'This is too much to tell.'; end if;
  insert into studio.told as t(person) values(auth.uid()) on conflict(person) do update set
    n=case when t.since<now()-interval '10 seconds' then 1 else t.n+1 end, since=case when t.since<now()-interval '10 seconds' then now() else t.since end
    returning n into count;
  if count>40 then return; end if;
  perform realtime.send(jsonb_build_object('tab',tab,'person',auth.uid(),'who',case when jsonb_typeof(who)='object' then
    who||jsonb_build_object('person',auth.uid(),'name',(select name from public.profiles where id=auth.uid())) end),'person','song:'||s,true);
end $$;

-- As before, and also keeps who changed the song last and its name.
create or replace function public.send_batch(s uuid,c uuid,seq bigint,edits json) returns bigint language plpgsql security definer set search_path = '' as $$
declare last studio.receipts; num bigint; title text;
begin
  select number into num from public.songs where id=s for update;
  if not studio.can_read(s,true) then raise exception 'This song cannot be edited.'; end if;
  select * into last from studio.receipts where song=s and client=c;
  if found then
    if last.author<>auth.uid() then raise exception 'Choose another client id.'; end if;
    if last.n=seq then return last.number; end if;
    if last.n>seq then return (select number from public.batches where song=s and client=c and n=seq); end if;
  end if;
  if seq<1 or json_typeof(edits) is distinct from 'array' or octet_length(edits::text)>1000000 then raise exception 'Invalid or oversized edit.'; end if;
  if exists(select from json_array_elements(edits) e where json_typeof(e)<>'object' or json_typeof(e->'at') is distinct from 'array') then raise exception 'Invalid edit.'; end if;
  select left(e->'set'->>'name',256) into title from json_array_elements(edits) e
    where json_array_length(e->'at')=0 and json_typeof(e->'set')='object' and e->'set'->>'name'<>'' limit 1;
  update public.songs set number=number+1,updated_at=now(),updated_by=auth.uid(),name=coalesce(title,name) where id=s returning number into num;
  insert into public.batches(song,number,client,n,changes,author) values(s,num,c,seq,edits,auth.uid());
  insert into studio.receipts values(s,c,auth.uid(),seq,num) on conflict(song,client) do update set n=excluded.n,number=excluded.number;
  return num;
end $$;

-- The browser first deletes the songs and files, because only the storage service can.
create function public.delete_account(h text) returns void language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); b uuid;
begin
  if not exists(select from public.profiles where id=me and handle=h) then raise exception 'That is not your handle.'; end if;
  if exists(select from public.songs where owner=me) or exists(select from studio.files where cleanup=me)
    or exists(select from storage.objects where bucket_id='pictures' and name=me::text) then raise exception 'Some of your songs or files are still there. Try again.'; end if;
  for b in select band from public.band_members where person=me loop perform public.leave_band(b); end loop;
  delete from studio.receipts where author=me;
  delete from studio.told where person=me;
  delete from public.passes where email=(select lower(email) from auth.users where id=me);
  delete from public.profiles where id=me;
  delete from auth.users where id=me;
end $$;

create function studio.notify_members() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform realtime.send('{}'::jsonb,'members','song:'||coalesce(new.song,old.song),true);
  return null;
end $$;
create trigger changed after insert or update or delete on public.members for each row execute function studio.notify_members();

do $$
declare f regprocedure;
begin
  for f in select oid::regprocedure from pg_proc where pronamespace='public'::regnamespace and proname in ('invite','accept_invite','my_invites',
    'sent_invites','end_invite','whoami','my_songs','song_people','song_sounds','set_role','set_band','leave_band','delete_account','find_profile','tell')
  loop
    execute format('revoke all on function %s from public,anon,authenticated',f);
    execute format('grant execute on function %s to authenticated',f);
  end loop;
end $$;
grant execute on function public.find_profile to anon;
-- Of the helpers, people only need those that the policies ask.
revoke all on all functions in schema studio from public,anon,authenticated;
grant execute on function studio.active,studio.admin,studio.in_band,studio.owns,studio.can_read to authenticated;
grant execute on function studio.part to authenticated,anon;
commit;
