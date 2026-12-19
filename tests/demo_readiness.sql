-- Read-only. Check application dependencies before considering a demo promotion.
-- A matching signature still requires tests with each intended identity.
with required(feature,signature) as (values
 ('Account plans and deals','office_list(text,bigint)'),
 ('Account plans and deals','office_save(text,bigint,text,integer,jsonb)'),
 ('Branch administration','branch_apply(bigint,uuid,text,jsonb,text)'),
 ('Branch administration','branch_review()'),
 ('Applications','receive_application(bigint,uuid,jsonb)'),
 ('Applications','decide_intake(uuid,integer,text,uuid,text)'),
 ('Applications','intake_queue()'),
 ('Applications','my_intake_receipts()'),
 ('Placement','placement_review(bigint,uuid,bigint,integer,boolean,boolean,date,jsonb)'),
 ('Placement','place_hired_application(bigint,uuid,bigint,timestamptz,date,numeric,numeric,timestamptz,text,boolean,bigint)'),
 ('Placement','change_scheduled_placement(bigint,uuid,bigint,timestamptz,bigint,text,text,boolean)'),
 ('Client time','client_time_queue()'),
 ('Client time','decide_client_time(bigint,text,text,text)'),
 ('Payroll','save_paid_draft(jsonb)')
), resolved as (
 select *,to_regprocedure('public.'||signature) as fn from required
)
select feature,split_part(signature,'(',1) as routine,
 case when fn is null then 'missing signature'
      when not has_function_privilege('authenticated',fn,'execute') then 'no authenticated access'
      else 'verify behavior' end as status
 from resolved order by 1,2;
