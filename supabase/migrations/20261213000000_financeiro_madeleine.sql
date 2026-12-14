create table public.financeiro_madeleine_pilot_orgs (
  organization_id uuid primary key references public.organizations (id) on delete cascade
);

alter table public.financeiro_madeleine_pilot_orgs enable row level security;
revoke all on table public.financeiro_madeleine_pilot_orgs from public, anon, authenticated, service_role;
grant select, insert, delete on table public.financeiro_madeleine_pilot_orgs to service_role;

create function public.financeiro_madeleine_enabled(_org uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select auth.uid() is not null
    and public.has_org_permission(_org, 'financeiro.read') is true
    and exists (select from public.financeiro_madeleine_pilot_orgs where organization_id = _org);
$$;

revoke all on function public.financeiro_madeleine_enabled(uuid) from public, anon, authenticated, service_role;
grant execute on function public.financeiro_madeleine_enabled(uuid) to authenticated;

-- Vínculo com o CRM protegido por organização, inclusive para escritas privilegiadas.
create unique index crm_deals_madeleine_org_id_idx on public.crm_deals (organization_id, id);

create table public.financeiro_madeleine_works (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  deal_id uuid not null,
  event_date date not null check (event_date between date '0001-01-01' and date '9999-12-31'),
  events jsonb not null default '[]'::jsonb check (jsonb_typeof(events) = 'array'),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  unique (organization_id, deal_id),
  foreign key (organization_id, deal_id) references public.crm_deals (organization_id, id)
);

alter table public.financeiro_madeleine_works enable row level security;
revoke all on table public.financeiro_madeleine_works from public, anon, authenticated, service_role;
grant select on table public.financeiro_madeleine_works to authenticated;

create policy financeiro_madeleine_read on public.financeiro_madeleine_works
  for select to authenticated
  using (public.financeiro_madeleine_enabled(organization_id));

create function public.financeiro_start_madeleine(_org uuid, _deal uuid, _event_date date)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  work_id uuid;
  work_date date;
begin
  if public.financeiro_madeleine_enabled(_org) is not true
    or public.has_org_permission(_org, 'financeiro.create') is not true
    or public.has_org_permission(_org, 'crm.read') is not true then
    raise exception using errcode = '42501', message = 'Sem permissão para iniciar o piloto.';
  end if;
  if _deal is null or _event_date is null
    or _event_date not between date '0001-01-01' and date '9999-12-31' then
    raise exception using errcode = '22023', message = 'Informe a oportunidade e a data do evento.';
  end if;

  select id, event_date into work_id, work_date
  from public.financeiro_madeleine_works
  where organization_id = _org and deal_id = _deal;

  if not found then
    -- Preserve a condição de aceite até a gravação do vínculo.
    perform 1 from public.crm_deals as deal
    join public.crm_pipeline_stages as stage on stage.id = deal.stage_id and stage.organization_id = _org
    join public.crm_contacts as contact on contact.id = deal.contact_id and contact.organization_id = _org
    where deal.id = _deal and deal.organization_id = _org
      and deal.won_at is not null and deal.lost_at is null
      and stage.kind = 'won' and stage.archived_at is null and contact.archived_at is null
    for share of deal, stage, contact;
    if not found then
      raise exception using errcode = 'P0002', message = 'Oportunidade ganha indisponível.';
    end if;

    insert into public.financeiro_madeleine_works (organization_id, deal_id, event_date, created_by)
    values (_org, _deal, _event_date, actor)
    on conflict (organization_id, deal_id) do nothing
    returning id, event_date into work_id, work_date;

    if not found then
      select id, event_date into strict work_id, work_date
      from public.financeiro_madeleine_works
      where organization_id = _org and deal_id = _deal;
    end if;
  end if;

  if work_date <> _event_date then
    raise exception using errcode = '23505', message = 'O trabalho já foi iniciado com outra data.';
  end if;
  return work_id;
end;
$$;

create function public.financeiro_record_madeleine(
  _org uuid, _work uuid, _operation uuid, _kind text, _target text, _date date,
  _cents integer default null, _label text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  ledger jsonb;
  work_date date;
  existing_event jsonb;
  reference_event jsonb;
  event_data jsonb;
  cents integer := _cents;
  label text := nullif(btrim(_label, E' \t\r\n'), '');
  receipt_limit integer;
  received bigint;
begin
  if public.financeiro_madeleine_enabled(_org) is not true
    or public.has_org_permission(_org, 'financeiro.update') is not true then
    raise exception using errcode = '42501', message = 'Sem permissão para registrar o andamento.';
  end if;
  if _work is null or _operation is null or _kind is null or _target is null or _date is null
    or _date not between date '0001-01-01' and date '9999-12-31'
    or (_kind <> 'add_delivery' and _date > (now() at time zone 'America/Sao_Paulo')::date) then
    raise exception using errcode = '22023', message = 'Informe uma operação com data válida.';
  end if;
  if (_kind <> 'receipt' and _cents is not null)
    or char_length(label) > 120
    or (label is null and _kind in ('add_delivery', 'void_receipt', 'void_cost_payment'))
    or (label is not null and _kind not in ('add_delivery', 'void_receipt', 'void_cost_payment')) then
    raise exception using errcode = '22023', message = 'Valor ou descrição inválida para esta operação.';
  end if;

  select events, event_date into ledger, work_date
  from public.financeiro_madeleine_works
  where organization_id = _org and id = _work
  for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'Trabalho indisponível.';
  end if;

  if _kind = 'pay_cost' then
    cents := case _target when 'transporte' then 18000 when 'locacao' then 12000 when 'edicao' then 26000 end;
  end if;
  event_data := jsonb_build_object(
    'id', _operation, 'kind', _kind, 'target', _target, 'date', _date,
    'cents', cents, 'label', label, 'actor', actor
  );
  select entry into existing_event from jsonb_array_elements(ledger) as entry
  where entry->>'id' = _operation::text;
  if found then
    if (existing_event - 'at') <> event_data then
      raise exception using errcode = '23505', message = 'Identificador já usado por outra operação.';
    end if;
    return;
  end if;

  case _kind
    when 'sign' then
      if _target <> '' or ledger @> '[{"kind":"sign"}]'::jsonb then
        raise exception using errcode = '22023', message = 'Registro de assinatura inválido.';
      end if;
    when 'receipt' then
      receipt_limit := case _target when 'sinal' then 81000 when 'saldo' then 189000 end;
      if receipt_limit is null or cents is null or cents <= 0 then
        raise exception using errcode = '22023', message = 'Informe a parcela e um valor positivo.';
      end if;
      select coalesce(sum((receipt->>'cents')::integer), 0) into received
      from jsonb_array_elements(ledger) as receipt
      where receipt->>'kind' = 'receipt' and receipt->>'target' = _target
        and not (ledger @> jsonb_build_array(jsonb_build_object('kind', 'void_receipt', 'target', receipt->>'id')));
      if received + cents > receipt_limit then
        raise exception using errcode = '22023', message = 'Valor acima do saldo da parcela.';
      end if;
    when 'confirm_cost' then
      if _target not in ('transporte', 'locacao', 'edicao')
        or ledger @> jsonb_build_array(jsonb_build_object('kind', 'confirm_cost', 'target', _target)) then
        raise exception using errcode = '22023', message = 'Confirmação de custo inválida.';
      end if;
    when 'pay_cost' then
      select entry into reference_event from jsonb_array_elements(ledger) as entry
      where entry->>'kind' = 'confirm_cost' and entry->>'target' = _target;
      if cents is null or reference_event is null or _date < (reference_event->>'date')::date
        or exists (
          select from jsonb_array_elements(ledger) as payment
          where payment->>'kind' = 'pay_cost' and payment->>'target' = _target
            and not (ledger @> jsonb_build_array(jsonb_build_object('kind', 'void_cost_payment', 'target', payment->>'id')))
        ) then
        raise exception using errcode = '22023', message = 'Pagamento inválido para este custo.';
      end if;
    when 'void_receipt', 'void_cost_payment' then
      select entry into reference_event from jsonb_array_elements(ledger) as entry
      where entry->>'id' = _target
        and entry->>'kind' = case _kind when 'void_receipt' then 'receipt' else 'pay_cost' end;
      if reference_event is null or _date < (reference_event->>'date')::date
        or ledger @> jsonb_build_array(jsonb_build_object('kind', _kind, 'target', _target)) then
        raise exception using errcode = '22023', message = 'Lançamento indisponível para correção nesta data.';
      end if;
    when 'deliver' then
      if (_target = 'cobertura' and _date < work_date)
        or (_target not in ('cobertura', 'stories', 'galeria')
          and not (ledger @> jsonb_build_array(jsonb_build_object('kind', 'add_delivery', 'id', _target))))
        or ledger @> jsonb_build_array(jsonb_build_object('kind', 'deliver', 'target', _target)) then
        raise exception using errcode = '22023', message = 'Entrega indisponível para conclusão.';
      end if;
    when 'add_delivery' then
      if _target <> '' then
        raise exception using errcode = '22023', message = 'Identificador inválido para nova entrega.';
      end if;
    else
      raise exception using errcode = '22023', message = 'Operação desconhecida.';
  end case;

  update public.financeiro_madeleine_works
  set events = ledger || jsonb_build_array(event_data || jsonb_build_object('at', clock_timestamp()))
  where organization_id = _org and id = _work;
end;
$$;

revoke all on function public.financeiro_start_madeleine(uuid, uuid, date) from public, anon, authenticated, service_role;
revoke all on function public.financeiro_record_madeleine(uuid, uuid, uuid, text, text, date, integer, text) from public, anon, authenticated, service_role;
grant execute on function public.financeiro_start_madeleine(uuid, uuid, date) to authenticated;
grant execute on function public.financeiro_record_madeleine(uuid, uuid, uuid, text, text, date, integer, text) to authenticated;
