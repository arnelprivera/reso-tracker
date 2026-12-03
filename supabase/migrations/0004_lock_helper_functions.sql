revoke execute on function public.is_admin() from public, anon;
revoke execute on function public.is_approved() from public, anon;
grant execute on function public.is_admin() to authenticated;
grant execute on function public.is_approved() to authenticated;
revoke execute on function public.today_ph() from public, anon;
grant execute on function public.today_ph() to authenticated;
