-- Run once in a new Supabase project. Keep authorization helpers out of the Data API.
begin;
create schema studio;
grant usage on schema studio to authenticated, anon;

create table public.passes(email text primary key check(email = lower(btrim(email))));
create table public.profiles(
  id uuid primary key default auth.uid() references auth.users,
  handle text unique not null check(handle ~ '^[a-z0-9_]{2,32}$'),
  name text not null check(length(name) between 1 and 80),
  bio text not null default '' check(length(bio) <= 1000), admin boolean not null default false
);
create table public.bands(
  id uuid primary key default gen_random_uuid(), name text not null check(length(name) between 1 and 100)
);
create table public.band_members(
  band uuid references public.bands on delete cascade, person uuid references public.profiles,
  admin boolean not null default false, primary key(band, person)
);
create table public.songs(
  id uuid primary key default gen_random_uuid(), owner uuid not null default auth.uid() references public.profiles,
  band uuid references public.bands, name text not null check(length(name) between 1 and 256),
  number bigint not null default 0, published_at timestamptz, allow_copy boolean not null default false,
  listen uuid, published_version uuid, copied_from uuid references public.songs on delete set null,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table public.members(
  song uuid references public.songs on delete cascade, person uuid references public.profiles,
  role text not null check(role in ('editor','listener')), primary key(song,person)
);
create table public.invites(
  token bytea primary key, song uuid references public.songs on delete cascade,
  band uuid references public.bands on delete cascade, role text not null check(role in ('editor','listener')),
  created_by uuid not null references public.profiles, expires_at timestamptz not null default now() + interval '7 days',
  check(num_nonnulls(song,band)=1)
);
-- Keep JSON property order. The original mix signature depends on it.
create table public.batches(
  song uuid references public.songs on delete cascade, number bigint, client uuid not null, n bigint not null,
  changes json not null, author uuid not null references public.profiles, at timestamptz not null default now(),
  primary key(song,number), unique(song,client,n)
);
-- One receipt per open tab survives pruning of the edit log.
create table studio.receipts(
  song uuid references public.songs on delete cascade, client uuid, author uuid not null, n bigint not null,
  number bigint not null, primary key(song,client)
);
create table public.versions(
  id uuid primary key default gen_random_uuid(), song uuid not null references public.songs on delete cascade,
  number bigint not null, name text check(length(name) between 1 and 256), author uuid not null default auth.uid() references public.profiles,
  at timestamptz not null default now(), project json not null
);
create index on public.versions(song,number desc,at desc);
create table public.messages(
  id bigint generated always as identity primary key, song uuid not null references public.songs on delete cascade,
  author uuid not null default auth.uid() references public.profiles,
  text text not null check(length(btrim(text)) between 1 and 4000), at timestamptz not null default now()
);
create index on public.messages(song,id);
create table studio.files(
  id uuid primary key default gen_random_uuid(), bytes int not null check(bytes between 1 and 1000000000),
  parts int generated always as ((bytes + 8388607)/8388608) stored,
  type text not null check(length(type)<=100), packed boolean not null, uploader uuid not null,
  ready boolean not null default false, cleanup uuid
);
create table public.sounds(
  song uuid references public.songs on delete cascade, asset text check(length(asset)<=256 and asset ~ '^[a-zA-Z0-9_.-]+$'),
  file uuid not null references studio.files, primary key(song,asset)
);
create index on public.sounds(file);

do $$
declare t text;
begin
  foreach t in array array['passes','profiles','bands','band_members','songs','members','invites','batches','versions','messages','sounds'] loop
    execute format('alter table public.%I enable row level security',t);
    execute format('revoke all on public.%I from public, anon, authenticated',t);
  end loop;
end $$;
alter table studio.files enable row level security;
alter table studio.receipts enable row level security;

create function studio.active() returns boolean language sql stable security definer set search_path = '' as $$
  select exists(select from auth.users u join public.passes p on p.email=lower(u.email)
    where u.id=auth.uid() and u.email_confirmed_at is not null)
$$;
create function studio.admin() returns boolean language sql stable security definer set search_path = '' as $$
  select studio.active() and exists(select from public.profiles where id=auth.uid() and admin)
$$;
create function studio.in_band(b uuid, manage boolean default false) returns boolean language sql stable security definer set search_path = '' as $$
  select studio.active() and exists(select from public.band_members where band=b and person=auth.uid() and (not manage or admin))
$$;
create function studio.owns(s uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select studio.active() and exists(select from public.songs where id=s and owner=auth.uid())
$$;
create function studio.can_read(s uuid, editing boolean default false) returns boolean language sql stable security definer set search_path = '' as $$
  select studio.active() and exists(select from public.songs a where a.id=s and
    (a.owner=auth.uid() or studio.in_band(a.band) or exists(select from public.members
      where song=s and person=auth.uid() and (not editing or role='editor'))))
$$;

grant select,insert,delete on public.passes to authenticated;
create policy manage on public.passes to authenticated using(studio.admin()) with check(studio.admin());
grant select(id,handle,name,bio) on public.profiles to authenticated,anon;
grant insert(handle,name,bio),update(handle,name,bio) on public.profiles to authenticated;
create policy visible on public.profiles for select using(true);
create policy own on public.profiles to authenticated using(id=auth.uid() and studio.active()) with check(id=auth.uid() and studio.active());
grant select on public.songs,public.members,public.bands,public.band_members,public.versions,public.messages,public.sounds to authenticated;
grant update(name) on public.bands to authenticated;
grant delete on public.band_members,public.members to authenticated;
grant insert(song,text) on public.messages to authenticated;
create policy visible on public.songs for select to authenticated using(studio.can_read(id));
create policy visible on public.bands for select to authenticated using(studio.in_band(id));
create policy rename on public.bands for update to authenticated using(studio.in_band(id,true));
create policy visible on public.band_members for select to authenticated using(studio.in_band(band));
create policy remove on public.band_members for delete to authenticated using(studio.in_band(band,true) and not admin);
create policy visible on public.members for select to authenticated using(studio.can_read(song));
create policy remove on public.members for delete to authenticated using(studio.owns(song));
create policy visible on public.versions for select to authenticated using(studio.can_read(song));
create policy visible on public.messages for select to authenticated using(studio.can_read(song));
create policy post on public.messages for insert to authenticated with check(studio.can_read(song) and author=auth.uid());
create policy visible on public.sounds for select to authenticated using(studio.can_read(song));

create function public.make_band(title text) returns uuid language plpgsql security definer set search_path = '' as $$
declare b uuid;
begin
  if not studio.active() then raise exception 'An invitation is required.'; end if;
  insert into public.bands(name) values(title) returning id into b;
  insert into public.band_members values(b,auth.uid(),true);
  return b;
end $$;

create function studio.join_group(s uuid,b uuid,who uuid,access text) returns void language plpgsql set search_path = '' as $$
begin
  if s is null then
    insert into public.band_members values(b,who,false) on conflict do nothing;
  elsif not exists(select from public.songs where id=s and owner=who) then
    insert into public.members values(s,who,access) on conflict do nothing;
  end if;
end $$;
revoke all on function studio.join_group from public,anon,authenticated;
create function public.invite(s uuid,b uuid,access text,handle text default null) returns text language plpgsql security definer set search_path = '' as $$
declare code text; who uuid;
begin
  if num_nonnulls(s,b)<>1 or not (studio.owns(s) or studio.in_band(b,true)) then raise exception 'Only the owner can invite people.'; end if;
  if handle is not null then
    select id into strict who from public.profiles p where p.handle=invite.handle;
    perform studio.join_group(s,b,who,access);
    return null;
  end if;
  code := gen_random_uuid()::text || gen_random_uuid()::text;
  insert into public.invites(token,song,band,role,created_by) values(sha256(convert_to(code,'UTF8')),s,b,access,auth.uid());
  return code;
end $$;
create function public.accept_invite(code text) returns uuid language plpgsql security definer set search_path = '' as $$
declare i public.invites;
begin
  if not studio.active() then raise exception 'An invitation to the studio is required.'; end if;
  delete from public.invites where token=sha256(convert_to(code,'UTF8')) and expires_at>now() returning * into i;
  if not found then raise exception 'This invitation is no longer valid.'; end if;
  perform studio.join_group(i.song,i.band,auth.uid(),i.role);
  return coalesce(i.song,i.band);
end $$;

create function public.new_song(doc json,b uuid default null) returns uuid language plpgsql security definer set search_path = '' as $$
declare s uuid;
begin
  if not studio.active() or (b is not null and not studio.in_band(b)) then raise exception 'An invitation is required.'; end if;
  if doc->>'format' is distinct from 'openlab-project' then raise exception 'Invalid project.'; end if;
  insert into public.songs(name,band) values(doc->>'name',b) returning id into s;
  insert into public.versions(song,number,project) values(s,0,doc);
  return s;
end $$;

create function public.send_batch(s uuid,c uuid,seq bigint,edits json) returns bigint language plpgsql security definer set search_path = '' as $$
declare last studio.receipts; num bigint;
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
  update public.songs set number=number+1,updated_at=now() where id=s returning number into num;
  insert into public.batches(song,number,client,n,changes,author) values(s,num,c,seq,edits,auth.uid());
  insert into studio.receipts values(s,c,auth.uid(),seq,num) on conflict(song,client) do update set n=excluded.n,number=excluded.number;
  return num;
end $$;

create function public.catch_up(s uuid,c uuid,since bigint) returns json language plpgsql stable security definer set search_path = '' as $$
declare v public.versions; start_at bigint := since;
begin
  if not studio.can_read(s) then raise exception 'This song is private.'; end if;
  if since<=0 or not exists(select from public.batches where song=s and number=since+1)
    and since < (select number from public.songs where id=s) then
    select * into strict v from public.versions where song=s order by number desc,at desc limit 1;
    start_at := v.number;
  end if;
  return json_build_object('project',v.project,'number',v.number,
    'done',coalesce((select n from studio.receipts where song=s and client=c and author=auth.uid()),0),
    'batches',coalesce((select json_agg(json_build_object('number',number,'client',client,'n',n,'changes',changes) order by number)
      from public.batches where song=s and number>start_at),'[]'::json));
end $$;

create function public.save_version(s uuid,num bigint,doc json,title text default null) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform from public.songs where id=s and number=num for update;
  if not found or not studio.can_read(s,true) then raise exception 'Refresh the song before saving a version.'; end if;
  if doc->>'format' is distinct from 'openlab-project' then raise exception 'Invalid project.'; end if;
  insert into public.versions(song,number,project,name) values(s,num,doc,title);
  update public.songs set name=doc->>'name',updated_at=now() where id=s;
  delete from public.versions where id in (select id from public.versions where song=s and name is null order by number desc,at desc offset 10)
    and id is distinct from (select published_version from public.songs where id=s);
  delete from public.batches where song=s and number<=num and at<now()-interval '1 day';
end $$;

revoke all on function public.make_band,public.invite,public.accept_invite,public.new_song,public.send_batch,public.catch_up,public.save_version from public,anon;
grant execute on function public.make_band,public.invite,public.accept_invite,public.new_song,public.send_batch,public.catch_up,public.save_version to authenticated;
commit;
