-- 公式サイトのメンバー管理画面から、ポータルの利用可・停止を切り替えるための関数。
-- 2026-12-23 本番適用済み（migration vocalink_members）。
-- Edge Function「vocalink-members」のservice roleだけが呼び出せる。
-- 担当ロールと申請履歴は変えない。Ownerは変更できない。
-- Rollback（先にEdge Functionを止める）:
--   drop function public.vocalink_set_portal_member(text, text);
--   drop function public.vocalink_portal_members();
begin;
create function public.vocalink_portal_members()
returns table (email text, status text, is_owner boolean)
language sql stable security definer set search_path = '' as $$
  select lower(u.email), m.status, exists (
    select 1 from private.employee_member_roles r where r.user_id = m.user_id and r.role_key = 'owner')
  from public.team_members m join auth.users u on u.id = m.user_id;
$$;

create function public.vocalink_set_portal_member(p_email text, p_status text) returns text
language plpgsql security definer set search_path = '' as $$
declare target uuid;
begin
  if p_status is null or p_status not in ('active', 'suspended') then
    raise exception 'Invalid status' using errcode = '22023';
  end if;
  select u.id into target from auth.users u where lower(u.email) = lower(btrim(p_email)) for update;
  if target is null then return 'missing'; end if;
  if exists (select 1 from private.employee_member_roles r where r.user_id = target and r.role_key = 'owner') then
    return 'owner';
  end if;
  if p_status = 'active' then
    insert into public.team_members (user_id, status) values (target, 'active')
    on conflict (user_id) do update set status = excluded.status;
  else
    update public.team_members set status = 'suspended' where user_id = target;
  end if;
  return 'ok';
end $$;

revoke all on function public.vocalink_portal_members(), public.vocalink_set_portal_member(text, text)
  from public, anon, authenticated;
grant execute on function public.vocalink_portal_members(), public.vocalink_set_portal_member(text, text) to service_role;
notify pgrst, 'reload schema';
commit;
