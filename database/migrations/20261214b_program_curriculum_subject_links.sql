-- Link year-specific curriculum entries to the existing program-scoped subjects registry.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '2min';

create table if not exists public.program_curriculum_subjects as
select
  null::bigint as curriculum_id,
  s.id as subject_id,
  s.code,
  s.name,
  s.units,
  s.lecture_units,
  s.lab_units,
  s.hours,
  s.year_level,
  null::text as semester,
  null::integer as sort_order
from public.subjects s
where false;

alter table public.program_curriculum_subjects
  alter column curriculum_id set not null,
  alter column subject_id set not null,
  alter column code set not null,
  alter column name set not null,
  alter column units set not null,
  alter column lecture_units set not null,
  alter column lab_units set not null,
  alter column hours set not null,
  alter column year_level set not null,
  alter column semester set not null,
  alter column sort_order set not null;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'program_curriculum_subjects_pkey'
      and conrelid = 'public.program_curriculum_subjects'::regclass
  ) then
    alter table public.program_curriculum_subjects
      add constraint program_curriculum_subjects_pkey primary key (curriculum_id, subject_id);
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'program_curriculum_subjects_curriculum_fk'
      and conrelid = 'public.program_curriculum_subjects'::regclass
  ) then
    alter table public.program_curriculum_subjects
      add constraint program_curriculum_subjects_curriculum_fk
      foreign key (curriculum_id) references public.program_curricula(id) on delete restrict;
  end if;
  if not exists (
    select 1 from pg_constraint
    where conname = 'program_curriculum_subjects_subject_fk'
      and conrelid = 'public.program_curriculum_subjects'::regclass
  ) then
    alter table public.program_curriculum_subjects
      add constraint program_curriculum_subjects_subject_fk
      foreign key (subject_id) references public.subjects(id) on delete restrict;
  end if;
end
$$;

create unique index if not exists program_curriculum_subjects_order_key
  on public.program_curriculum_subjects (curriculum_id, sort_order);
create index if not exists program_curriculum_subjects_subject_idx
  on public.program_curriculum_subjects (subject_id);

alter table public.program_curriculum_subjects enable row level security;
revoke all on public.program_curriculum_subjects from anon, authenticated;
grant select on public.program_curriculum_subjects to service_role;

-- Keep the original JSON snapshots intact as a rollback/reference copy. New writes
-- use the subject-link table and get an empty legacy value by default.
do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'program_curricula' and column_name = 'subjects'
  ) then
    alter table public.program_curricula alter column subjects set default '[]'::jsonb;
  end if;
end
$$;

-- Preserve curricula created using the initial JSON snapshot schema, if any exist.
do $$
declare
  v_curriculum record;
  v_item jsonb;
  v_subject_id public.subjects.id%type;
  v_position integer;
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'program_curricula' and column_name = 'subjects'
  ) then
    for v_curriculum in
      select id, department_id, subjects
      from public.program_curricula
      order by id
    loop
      v_position := 0;
      for v_item in select value from jsonb_array_elements(v_curriculum.subjects)
      loop
        select s.id into v_subject_id
        from public.subjects s
        where s.department_id = v_curriculum.department_id
          and lower(trim(s.code)) = lower(trim(v_item->>'code'))
          and lower(trim(s.name)) = lower(trim(v_item->>'name'))
        order by s.id
        limit 1;

        if v_subject_id is null then
          insert into public.subjects (
            code, name, department_id, units, lecture_units, lab_units, hours, year_level, required_equipment_type
          ) values (
            trim(v_item->>'code'),
            trim(v_item->>'name'),
            v_curriculum.department_id,
            (v_item->>'units')::numeric,
            (v_item->>'lectureUnits')::numeric,
            (v_item->>'labUnits')::numeric,
            (v_item->>'hours')::numeric,
            (v_item->>'yearLevel')::integer,
            null
          )
          returning id into v_subject_id;
        end if;

        insert into public.program_curriculum_subjects (
          curriculum_id, subject_id, code, name, units, lecture_units, lab_units,
          hours, year_level, semester, sort_order
        ) values (
          v_curriculum.id,
          v_subject_id,
          trim(v_item->>'code'),
          trim(v_item->>'name'),
          (v_item->>'units')::numeric,
          (v_item->>'lectureUnits')::numeric,
          (v_item->>'labUnits')::numeric,
          (v_item->>'hours')::numeric,
          (v_item->>'yearLevel')::integer,
          coalesce(v_item->>'semester', '1st'),
          v_position
        )
        on conflict (curriculum_id, subject_id) do nothing;

        v_subject_id := null;
        v_position := v_position + 1;
      end loop;
    end loop;

  end if;
end
$$;

create or replace function public.save_program_curriculum(
  p_department_id integer,
  p_academic_year text,
  p_subjects jsonb,
  p_source_curriculum_id bigint,
  p_created_by integer
)
returns bigint
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_curriculum_id bigint;
  v_item jsonb;
  v_subject_id public.subjects.id%type;
  v_position integer := 0;
  v_code text;
  v_name text;
begin
  if p_subjects is null or jsonb_typeof(p_subjects) <> 'array' or jsonb_array_length(p_subjects) = 0 then
    raise exception using errcode = '22023', message = 'At least one subject is required';
  end if;

  if p_source_curriculum_id is not null and not exists (
    select 1 from program_curricula
    where id = p_source_curriculum_id and department_id = p_department_id
  ) then
    raise exception using errcode = 'P0002', message = 'Source curriculum not found for this program';
  end if;

  insert into program_curricula (department_id, academic_year, source_curriculum_id, created_by)
  values (p_department_id, p_academic_year, p_source_curriculum_id, p_created_by)
  returning id into v_curriculum_id;

  for v_item in select value from jsonb_array_elements(p_subjects)
  loop
    v_code := trim(v_item->>'code');
    v_name := trim(v_item->>'name');
    perform pg_advisory_xact_lock(hashtext(
      'curriculum-subject:' || p_department_id::text || ':' || lower(v_code) || ':' || lower(v_name)
    ));

    select s.id into v_subject_id
    from subjects s
    where s.department_id = p_department_id
      and lower(trim(s.code)) = lower(v_code)
      and lower(trim(s.name)) = lower(v_name)
    order by s.id
    limit 1;

    if v_subject_id is null then
      insert into subjects (
        code, name, department_id, units, lecture_units, lab_units, hours, year_level, required_equipment_type
      ) values (
        v_code,
        v_name,
        p_department_id,
        (v_item->>'units')::numeric,
        (v_item->>'lectureUnits')::numeric,
        (v_item->>'labUnits')::numeric,
        (v_item->>'hours')::numeric,
        (v_item->>'yearLevel')::integer,
        null
      )
      returning id into v_subject_id;
    end if;

    insert into program_curriculum_subjects (
      curriculum_id, subject_id, code, name, units, lecture_units, lab_units,
      hours, year_level, semester, sort_order
    ) values (
      v_curriculum_id,
      v_subject_id,
      v_code,
      v_name,
      (v_item->>'units')::numeric,
      (v_item->>'lectureUnits')::numeric,
      (v_item->>'labUnits')::numeric,
      (v_item->>'hours')::numeric,
      (v_item->>'yearLevel')::integer,
      v_item->>'semester',
      v_position
    );

    v_subject_id := null;
    v_position := v_position + 1;
  end loop;

  return v_curriculum_id;
end;
$function$;

revoke execute on function public.save_program_curriculum(integer, text, jsonb, bigint, integer)
  from public, anon, authenticated;
grant execute on function public.save_program_curriculum(integer, text, jsonb, bigint, integer)
  to service_role;

commit;
