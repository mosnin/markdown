-- One append is one checkpoint. A competing writer must reload the head.
create table public.assurance_events (
 workspace_id uuid not null references public.workspaces(id) on delete cascade,
 run uuid not null, seq integer not null check(seq>0), request uuid not null,
 actor uuid, client_id text, created_at timestamptz not null default now(),
 command jsonb not null, snapshot jsonb not null, check_id uuid, drift boolean not null,
 primary key(workspace_id,run,seq), unique(workspace_id,request)
);
create index assurance_recent on public.assurance_events(workspace_id,created_at desc);
alter table public.assurance_events enable row level security;
revoke all on public.assurance_events from public,anon,authenticated,service_role;
grant select,insert on public.assurance_events to service_role;

-- Workers can only stop a run. A newer user checkpoint wins any race.
create index assurance_state_lookup on public.state_checks(workspace_id,run_ref,created_at desc);
create function public.assurance_watch() returns integer
language sql security invoker set search_path=public,pg_temp as $$
 with heads as (
  select distinct on(workspace_id,run) workspace_id,run,seq,snapshot
  from public.assurance_events order by workspace_id,run,seq desc
 ), observed as (
  select h.*,c.id as check_id,
    exists(select 1 from public.context_records x
      where x.workspace_id=h.workspace_id and x.run_ref=h.run::text and x.drift_status='drifted') as drift,
    c.result='verified' and c.effect='record_exists' and c.subject=h.snapshot#>>'{contract,task}'
     and extract(epoch from c.created_at)*1000 >= (h.snapshot->>'since')::bigint
     and c.created_at between now()-make_interval(secs=>(h.snapshot#>>'{contract,freshnessSeconds}')::int) and now() as valid
  from heads h left join lateral (
    select * from public.state_checks c where c.workspace_id=h.workspace_id and c.run_ref=h.run::text
    order by created_at desc,id desc limit 1
  ) c on true
  where h.snapshot->>'stage' in ('running','review','approved','canary')
 ), blocked as (
  select *,case
    when drift then 'Context changed'
    when snapshot->>'stage'<>'running' and valid is not true then 'Task verification missing or stale'
    when snapshot->>'stage'='canary' and
      coalesce((snapshot#>>'{sample,at}')::timestamptz,to_timestamp((snapshot->>'canaryAt')::bigint/1000.0))
        < now()-make_interval(secs=>(snapshot#>>'{contract,freshnessSeconds}')::int)
      then 'Canary readings expired'
    end as reason
  from observed
 ), written as (
  insert into public.assurance_events(workspace_id,run,seq,request,actor,client_id,command,snapshot,check_id,drift)
  select workspace_id,run,seq+1,gen_random_uuid(),null,'poggle:watch',
    jsonb_build_object('action','stop','expected',seq,'run',run,'evidence',reason),
    (snapshot-'reviewer')||jsonb_build_object('stage','halted','reason',reason),check_id,drift
  from blocked where reason is not null on conflict do nothing returning 1
 )
 select count(*)::integer from written;
$$;
revoke all on function public.assurance_watch() from public,anon,authenticated;
grant execute on function public.assurance_watch() to service_role;

-- Custom records have no gate authority. Stream identity is (origin, id).
create table public.record_entries (
 workspace_id uuid not null references public.workspaces(id) on delete cascade,
 id uuid not null, seq integer not null check(seq>0), request uuid not null,
 actor uuid not null, client_id text, created_at timestamptz not null default now(),
 kind text not null, subject text not null, title text not null, payload jsonb not null,
 primary key(workspace_id,id,seq), unique(workspace_id,request)
);
create index record_recent on public.record_entries(workspace_id,created_at desc);
create index record_subject on public.record_entries(workspace_id,subject,created_at desc);
alter table public.record_entries enable row level security;
revoke all on public.record_entries from public,anon,authenticated,service_role;
grant select,insert on public.record_entries to service_role;

create view public.record_history with (security_invoker=true) as
 select workspace_id,'custom'::text origin,id,seq,actor,client_id,created_at,kind,subject,title,payload
 from public.record_entries
 union all
 select workspace_id,'assurance',run,seq,actor,client_id,created_at,'poggle.assurance.v1',
 snapshot#>>'{contract,task}',snapshot#>>'{contract,title}',
 jsonb_build_object('command',command,'snapshot',snapshot,'check',check_id,'drift',drift)
 from public.assurance_events;
revoke all on public.record_history from public,anon,authenticated,service_role;
grant select on public.record_history to service_role;

select public.apply_identity_gate('public.assurance_events'::regclass);
select public.apply_identity_gate('public.record_entries'::regclass);
