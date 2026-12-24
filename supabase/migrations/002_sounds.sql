-- Part two of the initial migration. No object path supplied by a client conveys access.
begin;
insert into storage.buckets(id,name,public,file_size_limit) values
  ('sounds','sounds',false,8388608),('pictures','pictures',true,1048576);
create function studio.file_access(f uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select exists(select from public.sounds where file=f and studio.can_read(song))
$$;
create function studio.file_visible(f uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select studio.file_access(f) or exists(select from public.songs where listen=f and published_at is not null)
$$;
create function studio.part(path text,op text) returns boolean language sql stable security definer set search_path = '' as $$
  select exists(select from studio.files f where f.id::text=split_part(path,'/',1) and
    case op
      when 'read' then studio.file_visible(f.id) or (f.cleanup=auth.uid() and studio.active())
      when 'delete' then f.cleanup=auth.uid() and studio.active()
      when 'write' then not f.ready and f.uploader=auth.uid() and f.cleanup is null
        and exists(select from public.sounds where file=f.id and studio.can_read(song,true))
        and path ~ '^[a-f0-9-]+/(0|[1-9][0-9]{0,2})$'
        and split_part(path,'/',2)::int < f.parts
      else false end)
$$;
create policy read_part on storage.objects for select to authenticated,anon using(bucket_id='sounds' and studio.part(name,'read'));
create policy add_part on storage.objects for insert to authenticated with check(bucket_id='sounds' and studio.part(name,'write'));
create policy delete_part on storage.objects for delete to authenticated using(bucket_id='sounds' and studio.part(name,'delete'));
create policy my_picture on storage.objects to authenticated
  using(bucket_id='pictures' and name=auth.uid()::text and studio.active())
  with check(bucket_id='pictures' and name=auth.uid()::text and studio.active());

-- An unfinished upload counts as the most its parts can hold, whatever size was announced. What only waits to be
-- cleaned up counts as what is really there.
create function studio.stored(f uuid) returns bigint language sql stable security definer set search_path = '' as $$
  select coalesce(sum((metadata->>'size')::bigint),0) from storage.objects where bucket_id='sounds' and name like f::text||'/%'
$$;
create function studio.used(who uuid default null) returns bigint language sql stable security definer set search_path = '' as $$
  select coalesce(sum(case when cleanup is not null then studio.stored(id) when ready then bytes else parts::bigint*8388608 end),0)
  from studio.files where who is null or uploader=who
$$;
-- 'most' is null for admins: for them only the total counts.
create function public.room() returns json language sql stable security definer set search_path = '' as $$
  select json_build_object('used',studio.used(),'mine',studio.used(auth.uid()),'total',total_bytes,'most',case when not studio.admin() then person_bytes end)
  from studio.limits where studio.active()
$$;
-- Uploads that nobody went on with for a day. The browser of whoever began them deletes the parts.
create function studio.free_unfinished() returns void language sql security definer set search_path = '' as $$
  with old as (update studio.files set cleanup=uploader where not ready and cleanup is null and at<now()-interval '1 day' returning id)
  delete from public.sounds where file in (select id from old)
$$;
create function public.reserve_sound(s uuid,a text,size int,mime text,compressed boolean) returns uuid language plpgsql security definer set search_path = '' as $$
declare f studio.files; l studio.limits;
begin
  if not studio.can_read(s,true) then raise exception 'You cannot upload to this song.'; end if;
  lock table studio.files in share row exclusive mode;
  perform studio.free_unfinished();
  select * into f from studio.files where id=(select file from public.sounds where song=s and asset=a);
  if found then
    if f.uploader<>auth.uid() or (f.ready and (f.bytes<>size or f.packed<>compressed)) then raise exception 'This sound already exists.'; end if;
    if f.bytes=size and f.packed=compressed then
      update studio.files set at=now() where id=f.id;
      return f.id;
    end if;
    -- An upload that never finished may begin again with a file of another size.
    delete from public.sounds where song=s and asset=a;
    update studio.files set cleanup=auth.uid() where id=f.id;
  end if;
  select * into strict l from studio.limits;
  if (select count(*) from studio.files where uploader=auth.uid() and not ready and cleanup is null)>=20
    then raise exception 'Too many of your uploads are unfinished. Open the songs they belong to, so they can go on, or try again tomorrow.'; end if;
  if studio.used()+size>l.total_bytes then raise exception 'There is no room left online.'; end if;
  if not studio.admin() and studio.used(auth.uid())+size>l.person_bytes
    then raise exception 'Your sounds have no room left online: each person has % MB. Take an old song offline first.',l.person_bytes/1000000; end if;
  insert into studio.files(bytes,type,packed,uploader) values(size,mime,compressed,auth.uid()) returning * into f;
  insert into public.sounds values(s,a,f.id);
  return f.id;
end $$;
create function public.finish_sound(f uuid) returns void language plpgsql security definer set search_path = '' as $$
declare file studio.files;
begin
  select * into file from studio.files where id=f and uploader=auth.uid() for update;
  if not found or not exists(select from public.sounds a where a.file=f and studio.can_read(song,true)) then raise exception 'This sound is private.'; end if;
  if exists(select from generate_series(0,file.parts-1) i where not exists(
    select from storage.objects where bucket_id='sounds' and name=f::text||'/'||i
    and (metadata->>'size')::int=least(8388608,file.bytes-i*8388608))) or studio.stored(f)<>file.bytes then raise exception 'The upload is incomplete.'; end if;
  update studio.files set ready=true where id=f;
end $$;
create function public.read_sound(f uuid) returns json language sql stable security definer set search_path = '' as $$
  select json_build_object('parts',parts,'bytes',bytes,'type',type,'packed',packed)
    from studio.files where id=f and ready and studio.file_visible(f)
$$;

-- Pin publication to one version so that later edits remain private.
create function public.publish(s uuid,mix uuid,copyable boolean) returns void language plpgsql security definer set search_path = '' as $$
declare v uuid;
begin
  if not studio.owns(s) then raise exception 'Only the owner can publish a song.'; end if;
  if mix is not null then
    if not exists(select from public.sounds a join studio.files f on a.file=f.id
      where a.song=s and f.id=mix and f.ready and f.uploader=auth.uid() and f.type in ('audio/mpeg','audio/mp4','audio/ogg'))
      then raise exception 'Upload a finished mix first.'; end if;
    select id into v from public.versions where song=s and author=auth.uid() and number=(select number from public.songs where id=s) order by at desc limit 1;
    if not found then raise exception 'The song has changed. Publish it again.'; end if;
  end if;
  update public.songs set listen=mix,allow_copy=copyable and mix is not null,published_version=v,
    published_at=case when mix is not null then now() end where id=s;
  -- Lets go of the mixes that were there until now, and of those whose upload was broken off.
  with gone as (delete from public.sounds where song=s and asset like 'mix-%' and file is distinct from mix returning file)
    update studio.files f set cleanup=auth.uid() from gone where f.id=gone.file and not exists(select from public.sounds a where a.file=f.id and a.song<>s);
end $$;
create function public.published(person uuid) returns table(id uuid,name text,owner uuid,listen uuid,allow_copy boolean,published_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select s.id,v.project->>'name',s.owner,s.listen,s.allow_copy,s.published_at from public.songs s
    join public.versions v on v.id=s.published_version where s.owner=person and s.published_at is not null
$$;
create function public.copy_song(s uuid) returns uuid language plpgsql security definer set search_path = '' as $$
declare doc json; target uuid;
begin
  if not studio.active() then raise exception 'An invitation is required.'; end if;
  select v.project into doc from public.songs x join public.versions v on v.id=x.published_version
    where x.id=s and x.allow_copy and x.published_at is not null for share of x;
  if not found then raise exception 'The owner has not allowed copies.'; end if;
  -- With an id of its own, so both can be open on one computer. Everything else keeps its order.
  target := public.new_song((select json_object_agg(key,case when key='id' then to_json(gen_random_uuid()) else value end order by i) from json_each(doc) with ordinality e(key,value,i)));
  update public.songs set copied_from=s where id=target;
  insert into public.sounds select target,asset,file from public.sounds where song=s and doc->'assets'->asset is not null;
  return target;
end $$;

create function public.delete_song(s uuid) returns void language plpgsql security definer set search_path = '' as $$
declare linked uuid[];
begin
  if not studio.owns(s) then raise exception 'Only the owner can delete this song.'; end if;
  perform from public.songs where id=s for update;
  select array_agg(file) into linked from public.sounds where song=s;
  perform from studio.files where id=any(linked) order by id for update;
  delete from public.songs where id=s;
  update studio.files f set cleanup=auth.uid() where id=any(linked) and not exists(select from public.sounds where file=f.id);
end $$;
create function public.unused_sounds() returns table(id uuid,parts int) language plpgsql security definer set search_path = '' as $$
begin
  if not studio.active() then raise exception 'An invitation is required.'; end if;
  perform studio.free_unfinished();
  delete from studio.files f where cleanup=auth.uid() and not exists(
    select from storage.objects where bucket_id='sounds' and split_part(name,'/',1)=f.id::text);
  return query select f.id,f.parts from studio.files f where cleanup=auth.uid();
end $$;

-- Notifications carry no edits or chat text. Always read those under fresh permissions.
create function studio.notify_song() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform realtime.send('{}'::jsonb,tg_table_name,'song:'||new.song,true);
  return new;
end $$;
create trigger edited after insert on public.batches for each row execute function studio.notify_song();
create trigger posted after insert on public.messages for each row execute function studio.notify_song();
create policy song_channel on realtime.messages for select to authenticated using(
  extension='broadcast' and exists(select from public.songs where 'song:'||id=realtime.topic()));
-- There is no policy for sending: only the database speaks on these channels, so nobody can pretend to be someone else.

do $$
declare f regprocedure;
begin
  for f in select oid::regprocedure from pg_proc where pronamespace='public'::regnamespace and
    proname in ('room','reserve_sound','finish_sound','read_sound','publish','published','copy_song','delete_song','unused_sounds')
  loop
    execute format('revoke all on function %s from public,anon,authenticated',f);
    execute format('grant execute on function %s to authenticated',f);
  end loop;
end $$;
grant execute on function public.published,public.read_sound to anon;
commit;
