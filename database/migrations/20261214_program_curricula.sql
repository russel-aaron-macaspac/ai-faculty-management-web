-- Program-chair curricula are versioned by academic year and scoped to one department.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '2min';

create table if not exists public.program_curricula (
  id bigserial primary key,
  department_id integer not null references public.departments(department_id) on delete restrict,
  academic_year text not null,
  subjects jsonb not null,
  source_curriculum_id bigint references public.program_curricula(id) on delete set null,
  created_by integer references public.users(user_id) on delete set null,
  created_at timestamptz not null default now(),
  constraint program_curricula_academic_year_check check (
    case
      when academic_year ~ '^\d{4}-\d{4}$'
        then split_part(academic_year, '-', 2)::int = split_part(academic_year, '-', 1)::int + 1
      else false
    end
  ),
  constraint program_curricula_subjects_array_check check (jsonb_typeof(subjects) = 'array'),
  constraint program_curricula_department_year_key unique (department_id, academic_year)
);

create index if not exists program_curricula_department_created_idx
  on public.program_curricula (department_id, created_at desc);

alter table public.program_curricula enable row level security;
revoke all on public.program_curricula from anon, authenticated;
grant select on public.program_curricula to service_role;
grant usage, select on sequence public.program_curricula_id_seq to service_role;

commit;
