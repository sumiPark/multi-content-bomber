-- 0072 모아링크 공개 페이지 캐시 새로 고침 요청
--
-- 발행 워커(GitHub Actions)가 카드를 공개하거나 영상 링크를 채운 뒤, 공개 페이지 캐시(5분)를 바로 비우게 한다.
-- 워커는 Next 캐시를 직접 비울 수 없어서 앱(/api/cron/moa-revalidate)을 불러야 하는데,
-- 워커에 비밀값을 따로 두지 않도록 DB가 기존 비밀값(0020 episode_replies_cron_secret)으로 대신 부른다(pg_net, 기다리지 않음).
-- 이게 없으면 첫 댓글의 "프로필 링크에서 #N 검색"을 보고 바로 들어온 손님이 몇 분간 상품을 못 찾는다.

create or replace function public.request_moa_cache_refresh()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform net.http_post(
    url := 'https://mcb.cuma.co.kr/api/cron/moa-revalidate',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (
        select decrypted_secret
          from vault.decrypted_secrets
         where name = 'episode_replies_cron_secret'
      )
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 10000
  );
end;
$$;

revoke execute on function public.request_moa_cache_refresh() from public, anon, authenticated;
grant  execute on function public.request_moa_cache_refresh() to service_role;
