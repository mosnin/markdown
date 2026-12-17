-- Explicit opt in per workspace, organization and stream. Administrators manage
-- these bindings. The application cannot grant itself publishing rights.
create table public.record_publications (
 workspace_id uuid references public.workspaces(id) on delete cascade,
 org_id text not null,
 origin text check(origin in ('custom','assurance')),
 primary key(workspace_id,origin)
);
create table public.record_notices (
 id uuid primary key default gen_random_uuid(),
 workspace_id uuid not null references public.workspaces(id) on delete cascade,
 org_id text not null, origin text not null, stream uuid not null,
 seq integer not null, created_at timestamptz not null,
 unique(workspace_id, origin, stream, seq)
);
alter table public.record_notices enable row level security;
alter table public.record_publications enable row level security;
revoke all on public.record_notices, public.record_publications from public, anon, authenticated, service_role;
grant select on public.record_notices, public.record_publications to service_role;

alter table public.admetos_outbox drop constraint admetos_outbox_type_check;
alter table public.admetos_outbox add constraint admetos_outbox_type_check check(type in (
 'session.started','session.ended','log_entry.created','note.created',
 'verification.passed','verification.failed','drift.detected','revision.recorded'
));

create function public.enqueue_record_notice() returns trigger language plpgsql
security definer set search_path=public,pg_temp as $$
declare
 channel text := tg_argv[0];
 organization text;
 stream_id uuid;
 notice uuid;
begin
 select p.org_id into organization from public.record_publications p
 join public.workspaces w on w.id=p.workspace_id
 join public.admetos_identities i on i.user_id=w.owner_id and i.org_id=p.org_id
 where p.workspace_id=new.workspace_id and p.origin=channel;
 if organization is null then return new; end if;
 if channel='assurance' then
   if new.snapshot#>>'{contract,org}' is distinct from organization then return new; end if;
   stream_id := new.run;
 else
   stream_id := new.id;
 end if;
 insert into public.record_notices(workspace_id,org_id,origin,stream,seq,created_at)
 values(new.workspace_id,organization,channel,stream_id,new.seq,new.created_at) returning id into notice;
 perform public.admetos_outbox_enqueue(new.workspace_id,'revision.recorded','revision',notice,new.created_at);
 return new;
end $$;
revoke all on function public.enqueue_record_notice() from public,anon,authenticated,service_role;
create trigger custom_notice after insert on public.record_entries
 for each row execute function public.enqueue_record_notice('custom');
create trigger assurance_notice after insert on public.assurance_events
 for each row execute function public.enqueue_record_notice('assurance');

select public.apply_identity_gate('public.record_notices'::regclass);
select public.apply_identity_gate('public.record_publications'::regclass);
