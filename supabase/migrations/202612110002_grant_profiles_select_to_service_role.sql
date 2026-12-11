-- Allow the server-side login and notification functions to read profiles.
-- This does not grant table access to anon or expose the service_role key.
grant select on table public.profiles to service_role;
