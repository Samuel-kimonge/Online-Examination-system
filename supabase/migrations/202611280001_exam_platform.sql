create extension if not exists pgcrypto with schema extensions;

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default '',
  role text not null default 'student' check (role in ('student', 'proctor', 'admin')),
  created_at timestamptz not null default now()
);

create table public.exams (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  course_code text not null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  duration_minutes integer not null check (duration_minutes between 1 and 600),
  is_published boolean not null default false,
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  check (ends_at > starts_at)
);

create table public.exam_enrollments (
  exam_id uuid not null references public.exams(id) on delete cascade,
  student_id uuid not null references public.profiles(id) on delete cascade,
  enrolled_at timestamptz not null default now(),
  primary key (exam_id, student_id)
);

create table public.exam_proctors (
  exam_id uuid not null references public.exams(id) on delete cascade,
  proctor_id uuid not null references public.profiles(id) on delete cascade,
  primary key (exam_id, proctor_id)
);

create table public.exam_questions (
  id uuid primary key default gen_random_uuid(),
  exam_id uuid not null references public.exams(id) on delete cascade,
  position integer not null check (position > 0),
  prompt text not null,
  options jsonb not null default '[]'::jsonb,
  points numeric(7,2) not null default 1 check (points >= 0),
  unique (exam_id, position)
);

create table public.exam_answer_keys (
  question_id uuid primary key references public.exam_questions(id) on delete cascade,
  answer jsonb not null
);

alter table public.exam_answer_keys enable row level security;
revoke all on public.exam_answer_keys from anon, authenticated;

create table public.exam_sessions (
  id uuid primary key default gen_random_uuid(),
  exam_id uuid not null references public.exams(id),
  student_id uuid not null references public.profiles(id),
  status text not null default 'active' check (status in ('active', 'submitted', 'frozen', 'expired')),
  started_at timestamptz not null default now(),
  submitted_at timestamptz,
  created_at timestamptz not null default now()
);

create unique index exam_sessions_one_active_per_student
  on public.exam_sessions (exam_id, student_id) where status = 'active';

create table public.exam_answers (
  session_id uuid not null references public.exam_sessions(id) on delete cascade,
  question_id uuid not null references public.exam_questions(id),
  response jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (session_id, question_id)
);

create table public.submissions (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null unique references public.exam_sessions(id),
  receipt_hash text not null,
  submitted_at timestamptz not null default now()
);

create table public.proctor_events (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.exam_sessions(id) on delete cascade,
  actor_id uuid not null default auth.uid() references public.profiles(id),
  event_type text not null check (event_type in (
    'warning', 'freeze', 'resume', 'focus_ping', 'tab_blur', 'identity_check', 'note'
  )),
  details jsonb not null default '{}'::jsonb check (jsonb_typeof(details) = 'object'),
  created_at timestamptz not null default now()
);

create index exam_sessions_student_idx on public.exam_sessions (student_id, started_at desc);
create index proctor_events_session_idx on public.proctor_events (session_id, created_at desc);

create function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, display_name)
  values (new.id, coalesce(new.raw_user_meta_data ->> 'display_name', ''));
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

create function public.is_exam_proctor(p_exam_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.exam_proctors ep
    where ep.exam_id = p_exam_id and ep.proctor_id = (select auth.uid())
  ) or exists (
    select 1 from public.profiles p
    where p.id = (select auth.uid()) and p.role = 'admin'
  );
$$;

create function public.start_exam_session(p_exam_id uuid)
returns public.exam_sessions language plpgsql security definer set search_path = '' as $$
declare
  v_student_id uuid := auth.uid();
  v_session public.exam_sessions;
begin
  if v_student_id is null then raise exception 'Authentication required' using errcode = '28000'; end if;
  if not exists (
    select 1 from public.exams e
    join public.exam_enrollments en on en.exam_id = e.id and en.student_id = v_student_id
    where e.id = p_exam_id and e.is_published
      and now() between e.starts_at and e.ends_at
  ) then raise exception 'Exam is unavailable or candidate is not enrolled' using errcode = '42501'; end if;

  select * into v_session from public.exam_sessions
    where exam_id = p_exam_id and student_id = v_student_id and status = 'active'
    limit 1;
  if found then return v_session; end if;

  insert into public.exam_sessions (exam_id, student_id)
    values (p_exam_id, v_student_id) returning * into v_session;
  return v_session;
end;
$$;

create function public.submit_exam_session(p_session_id uuid)
returns public.submissions language plpgsql security definer set search_path = '' as $$
declare
  v_session public.exam_sessions;
  v_submission public.submissions;
  v_answers text;
  v_submitted_at timestamptz := now();
begin
  select * into v_session from public.exam_sessions
    where id = p_session_id and student_id = auth.uid() for update;
  if not found then raise exception 'Session not found' using errcode = '42501'; end if;

  select * into v_submission from public.submissions where session_id = p_session_id;
  if found then return v_submission; end if;
  if v_session.status <> 'active' then raise exception 'Session is not active' using errcode = '55000'; end if;

  select coalesce(string_agg(question_id::text || ':' || response::text, '|' order by question_id), '')
    into v_answers from public.exam_answers where session_id = p_session_id;
  insert into public.submissions (session_id, receipt_hash, submitted_at)
    values (p_session_id,
      encode(extensions.digest(p_session_id::text || '|' || v_answers || '|' || v_submitted_at::text, 'sha256'), 'hex'),
      v_submitted_at)
    returning * into v_submission;
  update public.exam_sessions set status = 'submitted', submitted_at = v_submitted_at
    where id = p_session_id;
  return v_submission;
end;
$$;

create function public.apply_proctor_session_control()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.event_type = 'freeze' then
    update public.exam_sessions set status = 'frozen'
      where id = new.session_id and status = 'active';
  elsif new.event_type = 'resume' then
    update public.exam_sessions set status = 'active'
      where id = new.session_id and status = 'frozen';
  end if;
  return new;
end;
$$;

create trigger apply_proctor_session_control_after_insert
  after insert on public.proctor_events
  for each row execute procedure public.apply_proctor_session_control();

create view public.proctor_session_overview with (security_invoker = true) as
  select s.id as session_id, s.exam_id, s.student_id, p.display_name, s.status,
         s.started_at, s.submitted_at,
         (select count(*)::integer from public.exam_answers a where a.session_id = s.id) as answered_count
  from public.exam_sessions s
  join public.profiles p on p.id = s.student_id
  where public.is_exam_proctor(s.exam_id);

  create view public.exam_session_questions with (security_invoker = true) as
    select s.id as session_id, q.id as question_id, q.position, q.prompt,
      q.options, q.points, a.response
    from public.exam_sessions s
    join public.exam_questions q on q.exam_id = s.exam_id
    left join public.exam_answers a on a.session_id = s.id and a.question_id = q.id
    where s.student_id = (select auth.uid()) and s.status = 'active';

alter table public.profiles enable row level security;
alter table public.exams enable row level security;
alter table public.exam_enrollments enable row level security;
alter table public.exam_proctors enable row level security;
alter table public.exam_questions enable row level security;
alter table public.exam_answer_keys enable row level security;
alter table public.exam_sessions enable row level security;
alter table public.exam_answers enable row level security;
alter table public.submissions enable row level security;
alter table public.proctor_events enable row level security;

create policy "Users can read their own profile" on public.profiles
  for select to authenticated using (id = (select auth.uid()));
create policy "Enrolled students and assigned proctors can read exams" on public.exams
  for select to authenticated using (
    (is_published and exists (
      select 1 from public.exam_enrollments en
      where en.exam_id = id and en.student_id = (select auth.uid())
    )) or public.is_exam_proctor(id)
  );
create policy "Students can read their enrollments" on public.exam_enrollments
  for select to authenticated using (student_id = (select auth.uid()));
create policy "Proctors can read their assignments" on public.exam_proctors
  for select to authenticated using (proctor_id = (select auth.uid()));
create policy "Candidates and assigned proctors can read questions" on public.exam_questions
  for select to authenticated using (
    exists (
      select 1 from public.exam_enrollments en
      where en.exam_id = exam_questions.exam_id and en.student_id = (select auth.uid())
    ) or public.is_exam_proctor(exam_id)
  );
create policy "Candidates and assigned proctors can read sessions" on public.exam_sessions
  for select to authenticated using (
    student_id = (select auth.uid()) or public.is_exam_proctor(exam_id)
  );
create policy "Candidates can read their answers and proctors can review them" on public.exam_answers
  for select to authenticated using (
    exists (select 1 from public.exam_sessions s where s.id = session_id
      and (s.student_id = (select auth.uid()) or public.is_exam_proctor(s.exam_id)))
  );
create policy "Candidates can save answers in their active sessions" on public.exam_answers
  for insert to authenticated with check (
    exists (select 1 from public.exam_sessions s join public.exam_questions q on q.exam_id = s.exam_id
      where s.id = session_id and q.id = question_id
        and s.student_id = (select auth.uid()) and s.status = 'active')
  );
create policy "Candidates can update answers in their active sessions" on public.exam_answers
  for update to authenticated using (
    exists (select 1 from public.exam_sessions s where s.id = session_id
      and s.student_id = (select auth.uid()) and s.status = 'active')
  ) with check (
    exists (select 1 from public.exam_sessions s join public.exam_questions q on q.exam_id = s.exam_id
      where s.id = session_id and q.id = question_id
        and s.student_id = (select auth.uid()) and s.status = 'active')
  );
create policy "Candidates and assigned proctors can read submissions" on public.submissions
  for select to authenticated using (
    exists (select 1 from public.exam_sessions s where s.id = session_id
      and (s.student_id = (select auth.uid()) or public.is_exam_proctor(s.exam_id)))
  );
create policy "Candidates and assigned proctors can read session events" on public.proctor_events
  for select to authenticated using (
    exists (select 1 from public.exam_sessions s where s.id = session_id
      and (s.student_id = (select auth.uid()) or public.is_exam_proctor(s.exam_id)))
  );
create policy "Session owners and assigned proctors can append events" on public.proctor_events
  for insert to authenticated with check (
    actor_id = (select auth.uid()) and exists (
      select 1 from public.exam_sessions s where s.id = session_id and (
        (s.student_id = (select auth.uid()) and event_type in ('tab_blur', 'identity_check'))
        or (public.is_exam_proctor(s.exam_id) and event_type in (
          'warning', 'freeze', 'resume', 'focus_ping', 'note'
        ))
      )
    )
  );

grant usage on schema public to authenticated;
grant select on public.profiles, public.exams, public.exam_enrollments, public.exam_proctors,
  public.exam_questions, public.exam_sessions, public.exam_answers, public.submissions,
  public.proctor_events, public.proctor_session_overview, public.exam_session_questions to authenticated;
grant insert, update on public.exam_answers to authenticated;
grant insert on public.proctor_events to authenticated;
grant execute on function public.start_exam_session(uuid) to authenticated;
grant execute on function public.submit_exam_session(uuid) to authenticated;