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

create function public.room() returns json language sql stable security definer set search_path = '' as $$
  select json_build_object('used',coalesce(sum(bytes),0),'mine',coalesce(sum(bytes) filter(where uploader=auth.uid()),0))
  from studio.files having studio.active()
$$;
create function public.reserve_sound(s uuid,a text,size int,mime text,compressed boolean) returns uuid language plpgsql security definer set search_path = '' as $$
declare f studio.files;
begin
  if not studio.can_read(s,true) then raise exception 'You cannot upload to this song.'; end if;
  lock table studio.files in share row exclusive mode;
  select * into f from studio.files where id=(select file from public.sounds where song=s and asset=a);
  if found then
    if f.bytes<>size or f.packed<>compressed or f.uploader<>auth.uid() then raise exception 'This sound already exists.'; end if;
    return f.id;
  end if;
  if (select coalesce(sum(bytes),0) from studio.files)+size>1000000000 then raise exception 'There is no room left online.'; end if;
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
    and (metadata->>'size')::int=least(8388608,file.bytes-i*8388608))) then raise exception 'The upload is incomplete.'; end if;
  update studio.files set ready=true where id=f;
end $$;
create function public.read_sound(f uuid) returns json language sql stable security definer set search_path = '' as $$
  select json_build_object('parts',parts,'bytes',bytes,'type',type,'packed',packed)
    from studio.files where id=f and ready and studio.file_visible(f)
$$;
create function public.link_sound(s uuid,a text,f uuid) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform from studio.files where id=f and cleanup is null and ready for update;
  if not found or not studio.file_access(f) or not studio.can_read(s,true) then raise exception 'This sound is private.'; end if;
  insert into public.sounds values(s,a,f);
end $$;

-- Pin publication to one version so that later edits remain private.
create function public.publish(s uuid,mix uuid,copyable boolean) returns void language plpgsql security definer set search_path = '' as $$
declare v uuid;
begin
  if not studio.owns(s) then raise exception 'Only the owner can publish a song.'; end if;
  if mix is not null then
    if not exists(select from public.sounds a join studio.files f on a.file=f.id
      where a.song=s and f.id=mix and f.ready and f.uploader=auth.uid() and f.type in ('audio/mpeg','audio/mp4','audio/ogg'))
      then raise exception 'Upload a finished mix first.'; end if;
    select id into strict v from public.versions where song=s and number=(select number from public.songs where id=s) order by at desc limit 1;
  end if;
  update public.songs set listen=mix,allow_copy=copyable and mix is not null,published_version=v,
    published_at=case when mix is not null then now() end where id=s;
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
  target := public.new_song(doc);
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
create policy song_presence on realtime.messages for insert to authenticated with check(
  extension='broadcast' and exists(select from public.songs where 'song:'||id=realtime.topic()));

do $$
declare f regprocedure;
begin
  for f in select oid::regprocedure from pg_proc where pronamespace='public'::regnamespace and
    proname in ('room','reserve_sound','finish_sound','read_sound','link_sound','publish','published','copy_song','delete_song','unused_sounds')
  loop
    execute format('revoke all on function %s from public,anon,authenticated',f);
    execute format('grant execute on function %s to authenticated',f);
  end loop;
end $$;
grant execute on function public.published,public.read_sound to anon;
commit;
