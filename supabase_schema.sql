
-- ============================================================
-- ROTACIÓN 0810 MULTIMARCA · SUPABASE
-- Ejecutar completo en Supabase SQL Editor.
-- ============================================================

create extension if not exists pgcrypto;

create table if not exists public.brands (
  id uuid primary key default gen_random_uuid(),
  key text unique not null check (key in ('peugeot','fiat')),
  name text not null,
  corporate_name text not null,
  primary_color text not null,
  logo_path text,
  created_at timestamptz not null default now()
);

create table if not exists public.participants (
  id uuid primary key default gen_random_uuid(),
  brand_id uuid not null references public.brands(id) on delete cascade,
  name text not null,
  order_position integer not null,
  status text not null default 'active' check (status in ('active','inactive','calling')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (brand_id, order_position)
);

create index if not exists participants_brand_order_idx on public.participants(brand_id, order_position);
create index if not exists participants_brand_status_idx on public.participants(brand_id, status);

create table if not exists public.rotation_state (
  id uuid primary key default gen_random_uuid(),
  brand_id uuid unique not null references public.brands(id) on delete cascade,
  current_participant_id uuid references public.participants(id) on delete set null,
  covered_by_participant_id uuid references public.participants(id) on delete set null,
  skip_next_participant_id uuid references public.participants(id) on delete set null,
  updated_at timestamptz not null default now()
);

create table if not exists public.turn_history (
  id uuid primary key default gen_random_uuid(),
  brand_id uuid not null references public.brands(id) on delete cascade,
  participant_id uuid references public.participants(id) on delete set null,
  action text not null,
  related_participant_id uuid references public.participants(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists history_brand_created_idx on public.turn_history(brand_id, created_at desc);

create table if not exists public.app_settings (
  key text primary key,
  value text not null
);

insert into public.app_settings(key,value)
values ('admin_password_hash', crypt('incas5150', gen_salt('bf')))
on conflict (key) do nothing;

insert into public.brands(key,name,corporate_name,primary_color,logo_path)
values
('peugeot','PEUGEOT','PEUGEOT - ALIZZE S.A','#002454','/assets/peugeot-logo.png'),
('fiat','FIAT','FIAT - CARGROUP S.A','#96172e','/assets/fiat-logo.png')
on conflict (key) do update set
  name=excluded.name,
  corporate_name=excluded.corporate_name,
  primary_color=excluded.primary_color,
  logo_path=excluded.logo_path;

create or replace function public.touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists participants_touch_updated_at on public.participants;
create trigger participants_touch_updated_at
before update on public.participants
for each row execute function public.touch_updated_at();

drop trigger if exists rotation_touch_updated_at on public.rotation_state;
create trigger rotation_touch_updated_at
before update on public.rotation_state
for each row execute function public.touch_updated_at();

-- Seed one empty rotation state per brand.
insert into public.rotation_state(brand_id)
select id from public.brands
on conflict (brand_id) do nothing;

-- ------------------------------------------------------------
-- Helper: admin password. The clear password never lives in the
-- frontend. RPC compares it against a bcrypt hash in the DB.
-- ------------------------------------------------------------
create or replace function public.check_admin_password(p_password text)
returns boolean
language sql
security definer
set search_path = public
as $$
  select coalesce(
    crypt(coalesce(p_password,''), (select value from public.app_settings where key='admin_password_hash'))
      = (select value from public.app_settings where key='admin_password_hash'),
    false
  );
$$;

-- ------------------------------------------------------------
-- Bootstrap / read snapshot
-- ------------------------------------------------------------
create or replace function public.bootstrap_brand(p_brand_key text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  b public.brands;
  r public.rotation_state;
  p jsonb;
  h jsonb;
begin
  select * into b from public.brands where key = p_brand_key;
  if b.id is null then raise exception 'Marca inexistente'; end if;

  insert into public.rotation_state(brand_id)
  values (b.id) on conflict (brand_id) do nothing;

  select * into r from public.rotation_state where brand_id=b.id;

  -- If there are participants but no current turn, initialize with
  -- the first active participant. This is intentionally done server-side.
  if r.current_participant_id is null then
    select id into r.current_participant_id
    from public.participants
    where brand_id=b.id and status='active'
    order by order_position
    limit 1;
    if r.current_participant_id is not null then
      update public.rotation_state
      set current_participant_id=r.current_participant_id
      where brand_id=b.id
      returning * into r;
    end if;
  end if;

  select coalesce(jsonb_agg(to_jsonb(x) order by x.order_position),'[]'::jsonb)
  into p
  from (
    select id, brand_id, name, order_position, status, created_at, updated_at
    from public.participants where brand_id=b.id
  ) x;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', hh.id,
      'brand_id', hh.brand_id,
      'participant_id', hh.participant_id,
      'action', hh.action,
      'related_participant_id', hh.related_participant_id,
      'created_at', hh.created_at,
      'participant', case when pp.id is null then null else jsonb_build_object('name',pp.name) end,
      'related_participant', case when rp.id is null then null else jsonb_build_object('name',rp.name) end
    ) order by hh.created_at desc
  ),'[]'::jsonb)
  into h
  from public.turn_history hh
  left join public.participants pp on pp.id=hh.participant_id
  left join public.participants rp on rp.id=hh.related_participant_id
  where hh.brand_id=b.id;

  return jsonb_build_object(
    'brand', to_jsonb(b),
    'participants', p,
    'rotation', to_jsonb(r),
    'history', h
  );
end;
$$;

-- Find next active participant, with optional one-time skip.
create or replace function public.find_next_active(
  p_brand_id uuid,
  p_current_id uuid,
  p_skip_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  result_id uuid;
  current_pos integer;
  total integer;
  step integer;
  candidate_id uuid;
begin
  select order_position into current_pos
  from public.participants where id=p_current_id and brand_id=p_brand_id;

  if current_pos is null then
    select id into result_id from public.participants
    where brand_id=p_brand_id and status='active'
    order by order_position limit 1;
    return result_id;
  end if;

  select count(*) into total from public.participants where brand_id=p_brand_id;
  if total=0 then return null; end if;

  for step in 1..total loop
    select id into candidate_id
    from public.participants
    where brand_id=p_brand_id
      and order_position = ((current_pos - 1 + step) % total) + 1
      and status='active'
    limit 1;

    if candidate_id is not null and candidate_id <> p_current_id then
      if p_skip_id is null or candidate_id <> p_skip_id then
        return candidate_id;
      end if;
    end if;
  end loop;

  return null;
end;
$$;

-- ------------------------------------------------------------
-- Normal participant state
-- ------------------------------------------------------------
create or replace function public.set_participant_status(
  p_brand_id uuid,
  p_participant_id uuid,
  p_status text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.rotation_state;
  next_id uuid;
begin
  if p_status not in ('active','inactive','calling') then
    raise exception 'Estado inválido';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_brand_id::text,0));

  if not exists(select 1 from public.participants where id=p_participant_id and brand_id=p_brand_id) then
    raise exception 'Participante no pertenece a esta marca';
  end if;

  select * into r from public.rotation_state where brand_id=p_brand_id for update;

  if p_status='inactive' and r.current_participant_id=p_participant_id then
    update public.participants set status='inactive' where id=p_participant_id;

    next_id := public.find_next_active(p_brand_id,p_participant_id,r.skip_next_participant_id);

    update public.rotation_state
      set current_participant_id=next_id,
          covered_by_participant_id=null,
          skip_next_participant_id=null
    where brand_id=p_brand_id;

    insert into public.turn_history(brand_id,participant_id,action,related_participant_id)
    values(p_brand_id,p_participant_id,'status_changed',next_id);

  else
    update public.participants set status=p_status where id=p_participant_id;

    insert into public.turn_history(brand_id,participant_id,action)
    values(p_brand_id,p_participant_id,'status_changed');
  end if;

  return public.bootstrap_brand((select key from public.brands where id=p_brand_id));
end;
$$;

-- ------------------------------------------------------------
-- Advance turn. Critical operation is locked per brand.
-- ------------------------------------------------------------
create or replace function public.advance_turn(
  p_brand_id uuid,
  p_actor_id uuid,
  p_admin_password text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.rotation_state;
  next_id uuid;
  actor_is_admin boolean := false;
  old_id uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_brand_id::text,0));

  actor_is_admin := public.check_admin_password(p_admin_password);

  select * into r from public.rotation_state where brand_id=p_brand_id for update;
  if r.id is null then raise exception 'Rueda inexistente'; end if;

  if not actor_is_admin and r.current_participant_id <> p_actor_id then
    raise exception 'Solo la persona que tiene el turno puede avanzar';
  end if;

  if not actor_is_admin and r.covered_by_participant_id is not null then
    raise exception 'Primero registrá ATENDÍ POR';
  end if;

  old_id := r.current_participant_id;
  next_id := public.find_next_active(p_brand_id, r.current_participant_id, r.skip_next_participant_id);

  if next_id is null then
    raise exception 'NO HAY PARTICIPANTES ACTIVOS';
  end if;

  update public.participants
  set status=case when id=old_id and status='calling' then 'active' else status end
  where id=old_id;

  update public.rotation_state
  set current_participant_id=next_id,
      covered_by_participant_id=null,
      skip_next_participant_id=null
  where brand_id=p_brand_id;

  insert into public.turn_history(brand_id,participant_id,action,related_participant_id)
  values(p_brand_id,old_id,'turn_advanced',next_id);

  insert into public.turn_history(brand_id,participant_id,action)
  values(p_brand_id,next_id,'turn_received');

  return public.bootstrap_brand((select key from public.brands where id=p_brand_id));
end;
$$;

-- ------------------------------------------------------------
-- EN LLAMADA: current participant becomes calling and next active
-- receives the turn, linked to the caller.
-- ------------------------------------------------------------
create or replace function public.start_calling(
  p_brand_id uuid,
  p_actor_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.rotation_state;
  next_id uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_brand_id::text,0));
  select * into r from public.rotation_state where brand_id=p_brand_id for update;

  if r.current_participant_id <> p_actor_id then
    raise exception 'Solo la persona que tiene el turno puede marcar EN LLAMADA';
  end if;
  if r.covered_by_participant_id is not null then
    raise exception 'Ya existe una cobertura activa';
  end if;

  next_id := public.find_next_active(p_brand_id,p_actor_id,r.skip_next_participant_id);
  if next_id is null then
    raise exception 'NO HAY OTRO PARTICIPANTE ACTIVO PARA CUBRIR';
  end if;

  update public.participants set status='calling' where id=p_actor_id;
  update public.rotation_state
  set current_participant_id=next_id,
      covered_by_participant_id=p_actor_id,
      skip_next_participant_id=null
  where brand_id=p_brand_id;

  insert into public.turn_history(brand_id,participant_id,action,related_participant_id)
  values(p_brand_id,p_actor_id,'calling_started',next_id);

  insert into public.turn_history(brand_id,participant_id,action,related_participant_id)
  values(p_brand_id,next_id,'turn_received',p_actor_id);

  return public.bootstrap_brand((select key from public.brands where id=p_brand_id));
end;
$$;

-- ------------------------------------------------------------
-- ATENDÍ POR: return to the covered participant and set a
-- persistent one-time skip of the covering participant.
-- ------------------------------------------------------------
create or replace function public.attended_for(
  p_brand_id uuid,
  p_actor_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.rotation_state;
  covered_id uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_brand_id::text,0));
  select * into r from public.rotation_state where brand_id=p_brand_id for update;

  if r.current_participant_id <> p_actor_id then
    raise exception 'Solo quien está cubriendo puede usar ATENDÍ POR';
  end if;
  covered_id := r.covered_by_participant_id;
  if covered_id is null then
    raise exception 'No hay una cobertura activa';
  end if;

  update public.participants set status='active' where id=covered_id;
  update public.participants set status='active' where id=p_actor_id;

  update public.rotation_state
  set current_participant_id=covered_id,
      covered_by_participant_id=null,
      skip_next_participant_id=p_actor_id
  where brand_id=p_brand_id;

  insert into public.turn_history(brand_id,participant_id,action,related_participant_id)
  values(p_brand_id,p_actor_id,'attended_for',covered_id);

  insert into public.turn_history(brand_id,participant_id,action)
  values(p_brand_id,covered_id,'turn_received');

  return public.bootstrap_brand((select key from public.brands where id=p_brand_id));
end;
$$;

-- ------------------------------------------------------------
-- Admin
-- ------------------------------------------------------------
create or replace function public.admin_verify(p_brand_id uuid, p_password text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists(select 1 from public.brands where id=p_brand_id) then raise exception 'Marca inexistente'; end if;
  if not public.check_admin_password(p_password) then raise exception 'CONTRASEÑA INCORRECTA'; end if;
  return jsonb_build_object('ok',true);
end;
$$;

create or replace function public.admin_save_participant(
  p_brand_id uuid, p_password text, p_participant_id uuid, p_name text, p_order_position integer
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  max_pos integer;
begin
  if not public.check_admin_password(p_password) then raise exception 'CONTRASEÑA INCORRECTA'; end if;
  if trim(coalesce(p_name,''))='' then raise exception 'El nombre no puede estar vacío'; end if;

  perform pg_advisory_xact_lock(hashtextextended(p_brand_id::text,0));
  select coalesce(max(order_position),0) into max_pos from public.participants where brand_id=p_brand_id;

  if p_participant_id is null then
    insert into public.participants(brand_id,name,order_position)
    values(p_brand_id,trim(p_name),greatest(1,coalesce(p_order_position,max_pos+1)));
  else
    update public.participants set name=trim(p_name), order_position=greatest(1,p_order_position)
    where id=p_participant_id and brand_id=p_brand_id;
    if not found then raise exception 'Participante no encontrado'; end if;
  end if;

  -- Normalize positions to 1..N after any edit.
  with ordered as (
    select id, row_number() over(order by order_position,id) as rn
    from public.participants where brand_id=p_brand_id
  )
  update public.participants p
  set order_position=o.rn
  from ordered o where p.id=o.id;

  return public.bootstrap_brand((select key from public.brands where id=p_brand_id));
end;
$$;

create or replace function public.admin_delete_participant(
  p_brand_id uuid, p_password text, p_participant_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.rotation_state;
  next_id uuid;
begin
  if not public.check_admin_password(p_password) then raise exception 'CONTRASEÑA INCORRECTA'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_brand_id::text,0));
  select * into r from public.rotation_state where brand_id=p_brand_id for update;

  delete from public.participants where id=p_participant_id and brand_id=p_brand_id;
  if not found then raise exception 'Participante no encontrado'; end if;

  if r.current_participant_id=p_participant_id then
    select id into next_id from public.participants
    where brand_id=p_brand_id and status='active'
    order by order_position limit 1;
    update public.rotation_state
    set current_participant_id=next_id, covered_by_participant_id=null, skip_next_participant_id=null
    where brand_id=p_brand_id;
  end if;

  with ordered as (
    select id,row_number() over(order by order_position,id) rn from public.participants where brand_id=p_brand_id
  )
  update public.participants p set order_position=o.rn from ordered o where p.id=o.id;

  return public.bootstrap_brand((select key from public.brands where id=p_brand_id));
end;
$$;

create or replace function public.admin_set_participant_status(
  p_brand_id uuid, p_password text, p_participant_id uuid, p_status text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.check_admin_password(p_password) then raise exception 'CONTRASEÑA INCORRECTA'; end if;
  return public.set_participant_status(p_brand_id,p_participant_id,p_status);
end;
$$;

create or replace function public.admin_set_turn(
  p_brand_id uuid, p_password text, p_participant_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.check_admin_password(p_password) then raise exception 'CONTRASEÑA INCORRECTA'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_brand_id::text,0));

  if not exists(select 1 from public.participants where id=p_participant_id and brand_id=p_brand_id and status='active') then
    raise exception 'El participante debe estar ACTIVO';
  end if;

  update public.participants
  set status='active'
  where brand_id=p_brand_id and status='calling';

  update public.rotation_state
  set current_participant_id=p_participant_id,
      covered_by_participant_id=null,
      skip_next_participant_id=null
  where brand_id=p_brand_id;

  insert into public.turn_history(brand_id,participant_id,action)
  values(p_brand_id,p_participant_id,'turn_received');

  return public.bootstrap_brand((select key from public.brands where id=p_brand_id));
end;
$$;

create or replace function public.admin_reset_rotation(
  p_brand_id uuid, p_password text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  first_id uuid;
begin
  if not public.check_admin_password(p_password) then raise exception 'CONTRASEÑA INCORRECTA'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_brand_id::text,0));

  update public.participants set status='active' where brand_id=p_brand_id;
  select id into first_id from public.participants where brand_id=p_brand_id order by order_position limit 1;

  update public.rotation_state
  set current_participant_id=first_id, covered_by_participant_id=null, skip_next_participant_id=null
  where brand_id=p_brand_id;

  insert into public.turn_history(brand_id,participant_id,action)
  values(p_brand_id,first_id,'rotation_reset');

  return public.bootstrap_brand((select key from public.brands where id=p_brand_id));
end;
$$;

create or replace function public.admin_reorder_participants(
  p_brand_id uuid, p_password text, p_ordered_ids uuid[]
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  i integer;
  pid uuid;
begin
  if not public.check_admin_password(p_password) then raise exception 'CONTRASEÑA INCORRECTA'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_brand_id::text,0));

  if coalesce(array_length(p_ordered_ids,1),0) <> (select count(*) from public.participants where brand_id=p_brand_id) then
    raise exception 'La lista de orden no coincide con el equipo';
  end if;

  for i in 1..array_length(p_ordered_ids,1) loop
    pid := p_ordered_ids[i];
    if not exists(select 1 from public.participants where id=pid and brand_id=p_brand_id) then
      raise exception 'Participante inválido en el orden';
    end if;
    update public.participants set order_position=100000+i where id=pid and brand_id=p_brand_id;
  end loop;

  for i in 1..array_length(p_ordered_ids,1) loop
    update public.participants set order_position=i where id=p_ordered_ids[i] and brand_id=p_brand_id;
  end loop;

  return public.bootstrap_brand((select key from public.brands where id=p_brand_id));
end;
$$;

-- ------------------------------------------------------------
-- Realtime + RLS
-- ------------------------------------------------------------
alter table public.brands enable row level security;
alter table public.participants enable row level security;
alter table public.rotation_state enable row level security;
alter table public.turn_history enable row level security;
alter table public.app_settings enable row level security;

drop policy if exists "public read brands" on public.brands;
create policy "public read brands" on public.brands for select to anon, authenticated using (true);

drop policy if exists "public read participants" on public.participants;
create policy "public read participants" on public.participants for select to anon, authenticated using (true);

drop policy if exists "public read rotation" on public.rotation_state;
create policy "public read rotation" on public.rotation_state for select to anon, authenticated using (true);

drop policy if exists "public read history" on public.turn_history;
create policy "public read history" on public.turn_history for select to anon, authenticated using (true);

-- No direct public INSERT/UPDATE/DELETE policies are created.
-- All writes go through SECURITY DEFINER RPCs.

grant usage on schema public to anon, authenticated;
grant select on public.brands, public.participants, public.rotation_state, public.turn_history to anon, authenticated;

grant execute on function public.bootstrap_brand(text) to anon, authenticated;
grant execute on function public.set_participant_status(uuid,uuid,text) to anon, authenticated;
grant execute on function public.advance_turn(uuid,uuid,text) to anon, authenticated;
grant execute on function public.start_calling(uuid,uuid) to anon, authenticated;
grant execute on function public.attended_for(uuid,uuid) to anon, authenticated;
grant execute on function public.admin_verify(uuid,text) to anon, authenticated;
grant execute on function public.admin_save_participant(uuid,text,uuid,text,integer) to anon, authenticated;
grant execute on function public.admin_delete_participant(uuid,text,uuid) to anon, authenticated;
grant execute on function public.admin_set_participant_status(uuid,text,uuid,text) to anon, authenticated;
grant execute on function public.admin_set_turn(uuid,text,uuid) to anon, authenticated;
grant execute on function public.admin_reset_rotation(uuid,text) to anon, authenticated;
grant execute on function public.admin_reorder_participants(uuid,text,uuid[]) to anon, authenticated;

-- Internal helpers are not exposed directly.
revoke execute on function public.check_admin_password(text) from public, anon, authenticated;
revoke execute on function public.find_next_active(uuid,uuid,uuid) from public, anon, authenticated;
revoke execute on function public.touch_updated_at() from public, anon, authenticated;

-- Make sure Realtime sees the three operational tables.
do $$
begin
  begin
    alter publication supabase_realtime add table public.participants;
  exception when duplicate_object then null;
  end;
  begin
    alter publication supabase_realtime add table public.rotation_state;
  exception when duplicate_object then null;
  end;
  begin
    alter publication supabase_realtime add table public.turn_history;
  exception when duplicate_object then null;
  end;
end $$;

-- Optional starter team. Uncomment if you want the exact examples
-- from the specification to exist immediately.
-- insert into public.participants(brand_id,name,order_position)
-- select b.id, x.name, x.pos
-- from public.brands b
-- cross join lateral (values
--   ('MAXI',1),('RODRIGO',2),('JUAN',3),('AGUSTÍN',4)
-- ) x(name,pos)
-- where b.key='peugeot'
-- on conflict do nothing;
--
-- insert into public.participants(brand_id,name,order_position)
-- select b.id, x.name, x.pos
-- from public.brands b
-- cross join lateral (values
--   ('LAURA',1),('MARTÍN',2),('PEDRO',3),('CARLA',4)
-- ) x(name,pos)
-- where b.key='fiat'
-- on conflict do nothing;
