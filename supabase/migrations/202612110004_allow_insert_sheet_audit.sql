alter table public.sheet_audit_log
  drop constraint if exists sheet_audit_log_operation_check;

alter table public.sheet_audit_log
  add constraint sheet_audit_log_operation_check
  check (operation in ('INSERT', 'UPDATE'));
