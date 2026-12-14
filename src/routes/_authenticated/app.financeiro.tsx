import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useOrg } from "@/modules/core/org-context";
import { listMadeleine, recordMadeleine, startMadeleine } from "@/modules/financeiro/madeleine.functions";
import { packagePrice, parseReais, summarizeMadeleine, type ActionKind } from "@/modules/financeiro/madeleine";
import { madeleinePilotEnabled } from "@/modules/financeiro/pilot-config";

export const Route = createFileRoute("/_authenticated/app/financeiro")({
  head: () => ({ meta: [{ title: "Financeiro Madeleine — Ateliê" }] }),
  component: FinanceRoute,
});

const money = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const cash = (cents: number) => money.format(cents / 100);
const dateLabel = (value: string) => value.split("-").reverse().join("/");
const today = () => new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit",
}).format(new Date());
const formatError = (error: unknown) => error instanceof Error ? error.message : "Não foi possível salvar.";
const card = "space-y-3 rounded-lg border bg-card p-4 text-card-foreground";

type Data = Awaited<ReturnType<typeof listMadeleine>>;
type Work = Data["works"][number];
type Action = { kind: ActionKind; target: string; title: string; max?: number };

const eventNames: Record<ActionKind, string> = {
  sign: "Assinatura de teste registrada",
  receipt: "Recebimento registrado",
  void_receipt: "Recebimento estornado",
  confirm_cost: "Custo confirmado",
  pay_cost: "Custo pago",
  void_cost_payment: "Pagamento de custo estornado",
  deliver: "Entrega concluída",
  add_delivery: "Entregável incluído",
};

function FinanceRoute() {
  const { org, can } = useOrg();
  if (!madeleinePilotEnabled) return <p>O piloto está disponível no ambiente de homologação.</p>;
  if (!can("financeiro.read")) return <p>Você não tem acesso ao Financeiro desta organização.</p>;
  return <Pilot key={org.id} orgId={org.id} canCreate={can("financeiro.create") && can("crm.read")} canUpdate={can("financeiro.update")} />;
}

function Pilot({ orgId, canCreate, canUpdate }: { orgId: string; canCreate: boolean; canUpdate: boolean }) {
  const load = useServerFn(listMadeleine);
  const start = useServerFn(startMadeleine);
  const qc = useQueryClient();
  const key = ["financeiro-madeleine", orgId];
  const query = useQuery({ queryKey: key, queryFn: () => load({ data: { organizationId: orgId } }) });
  const [selected, setSelected] = useState("");
  const create = useMutation({
    mutationFn: (data: { dealId: string; eventDate: string }) => start({ data: { organizationId: orgId, ...data } }),
    onSuccess: async (id) => { setSelected(id); await qc.invalidateQueries({ queryKey: key }); },
  });
  if (query.isLoading) return <p role="status">Carregando o Financeiro…</p>;
  if (query.isError || !query.data) return <p role="alert">Não foi possível carregar o piloto. Confira se o piloto foi habilitado para esta organização e se você tem acesso ao Financeiro.</p>;
  const { works, deals } = query.data;
  const work = works.find((row) => row.id === selected) ?? works[0];
  const opportunity = deals.find((row) => row.id === work?.deal_id);
  const available = deals.filter((deal) => deal.eligible && !works.some((row) => row.deal_id === deal.id));

  return (
    <section className="mx-auto max-w-6xl space-y-6">
      <header className="space-y-2">
        <h1 className="text-3xl sm:text-4xl">Financeiro · Madeleine</h1>
        <p className="text-sm text-muted-foreground">Piloto interno. Use uma oportunidade e datas fictícias.</p>
      </header>

      {canCreate && <section className={card} aria-labelledby="start-madeleine-title">
        <h2 id="start-madeleine-title" className="text-xl">Iniciar um trabalho fictício</h2>
        {available.length ? (
          <form className="grid gap-3 sm:grid-cols-[2fr_1fr_auto] sm:items-end" onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            create.mutate({ dealId: String(data.get("deal")), eventDate: String(data.get("date")) });
          }}>
            <label className="grid min-w-0 gap-1 text-sm">Oportunidade ganha
              <select name="deal" className="min-w-0 rounded-md border bg-background p-2" defaultValue="" required>
                <option value="" disabled>Selecione no CRM</option>
                {available.map((deal) => <option key={deal.id} value={deal.id}>{deal.title} · {deal.contact}</option>)}
              </select>
            </label>
            <label className="grid min-w-0 gap-1 text-sm">Data do evento <Input name="date" type="date" required /></label>
            <Button type="submit" disabled={create.isPending}>Iniciar Madeleine</Button>
          </form>
        ) : <p className="text-sm text-muted-foreground">Cadastre um contato fictício e marque a oportunidade como ganha no <Link className="underline" to="/app/crm/pipeline">funil do CRM</Link>.</p>}
        {create.error && <p role="alert" className="text-sm text-destructive">{formatError(create.error)}</p>}
      </section>}

      {works.length > 1 && (
        <label className="grid max-w-md gap-1 text-sm">Trabalho em consulta
          <select className="rounded-md border bg-background p-2" value={work?.id ?? ""} onChange={(e) => setSelected(e.target.value)}>
            {works.map((row) => <option key={row.id} value={row.id}>
              {deals.find((deal) => deal.id === row.deal_id)?.title ?? "Madeleine"} · {dateLabel(row.event_date)}
            </option>)}
          </select>
        </label>
      )}

      {work && <WorkDetails key={work.id} work={work} opportunity={opportunity} orgId={orgId} canUpdate={canUpdate} />}
    </section>
  );
}

function WorkDetails({ work, orgId, canUpdate, opportunity }: {
  work: Work; orgId: string; canUpdate: boolean; opportunity: Data["deals"][number] | undefined;
}) {
  const save = useServerFn(recordMadeleine);
  const qc = useQueryClient();
  const [action, setAction] = useState<Action | null>(null);
  const [inputError, setInputError] = useState("");
  const attempt = useRef<{ fingerprint: string; id: string } | null>(null);
  const submit = useMutation({
    mutationFn: (data: { operation: string; kind: ActionKind; target: string; date: string; cents?: number; label?: string }) =>
      save({ data: { ...data, organizationId: orgId, workId: work.id } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ["financeiro-madeleine", orgId] });
      attempt.current = null;
      setAction(null);
    },
  });
  const summary = summarizeMadeleine(work.event_date, work.events);
  const choose = (next: Action) => {
    setInputError("");
    submit.reset();
    setAction(next);
  };
  const showAction = (kind: ActionKind, target: string, title: string, max?: number) => canUpdate && (
    <Button type="button" size="sm" variant="outline" disabled={submit.isPending || (kind === "deliver" && target === "cobertura" && work.event_date > today())} onClick={() => choose({ kind, target, title, ...(max === undefined ? {} : { max }) })}>{title}</Button>
  );
  const commit = (form: HTMLFormElement, choice: Action) => {
    setInputError("");
    const data = new FormData(form);
    const cents = choice.kind === "receipt" ? parseReais(String(data.get("cents") ?? "")) : undefined;
    if (choice.kind === "receipt" && (!cents || cents > (choice.max ?? 0))) {
      setInputError("Informe um valor positivo até " + cash(choice.max ?? 0) + ".");
      return;
    }
    const payload = {
      kind: choice.kind, target: choice.target, date: String(data.get("date")),
      ...(cents ? { cents } : {}),
      ...(choice.kind === "add_delivery" || choice.kind.startsWith("void_") ? { label: String(data.get("label")).trim() } : {}),
    };
    if ((choice.kind === "add_delivery" || choice.kind.startsWith("void_")) && !payload.label) {
      setInputError(choice.kind === "add_delivery" ? "Informe o nome do entregável." : "Informe o motivo do estorno.");
      return;
    }
    const fingerprint = JSON.stringify(payload);
    if (attempt.current?.fingerprint !== fingerprint) attempt.current = { fingerprint, id: crypto.randomUUID() };
    submit.mutate({ ...payload, operation: attempt.current.id });
  };

  return (
    <div className="space-y-5">
      <section className={card}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-2xl">{opportunity?.title ?? "Trabalho Madeleine"}</h2>
            <p className="text-sm text-muted-foreground">
              Pacote Madeleine · 6 h de cobertura · Evento {dateLabel(work.event_date)}
              {opportunity?.contactId && opportunity.contact && <> · <Link className="underline"
                to="/app/crm/$contactId" params={{ contactId: opportunity.contactId }}>{opportunity.contact}</Link></>}
            </p>
          </div>
          <p className="rounded-md bg-muted px-3 py-2 text-sm font-medium">
            {summary.reserved ? "Data reservada · simulação" : "Reserva pendente de assinatura e sinal"}
          </p>
        </div>
        <p className="text-sm">{summary.signed ? "Assinatura simulada em " + dateLabel(summary.signed) : "Assinatura ainda pendente"}</p>
        {!summary.signed && showAction("sign", "", "Registrar assinatura simulada")}
      </section>

      {action && <section className={card} aria-labelledby="madeleine-action-title">
        <h2 id="madeleine-action-title" className="text-xl">{action.title}</h2>
        <form key={action.kind + action.target} className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); commit(e.currentTarget, action); }}>
          {action.kind === "receipt" && <label className="grid gap-1 text-sm">Valor em reais <Input name="cents" inputMode="decimal" placeholder="400,00" required /></label>}
          {action.kind.startsWith("void_") && <label className="grid gap-1 text-sm">Motivo do estorno <Input name="label" maxLength={120} required /></label>}
          {action.kind === "add_delivery" && <label className="grid gap-1 text-sm">Entregável <Input name="label" maxLength={120} required /></label>}
          <label className="grid gap-1 text-sm">{action.kind === "add_delivery" ? "Prazo" : "Data do registro"}
            <Input name="date" type="date" defaultValue={today()} min={action.kind === "deliver" && action.target === "cobertura" ? work.event_date : undefined} max={action.kind === "add_delivery" ? undefined : today()} required />
          </label>
          <Button type="submit" disabled={submit.isPending}>Confirmar</Button>
          <Button type="button" variant="ghost" disabled={submit.isPending} onClick={() => setAction(null)}>Cancelar</Button>
        </form>
        {(inputError || submit.error) && <p role="alert" className="text-sm text-destructive">{inputError || formatError(submit.error)}</p>}
      </section>}

      <section className={card} aria-labelledby="madeleine-summary-title">
        <h2 id="madeleine-summary-title" className="text-xl">Resumo do trabalho</h2>
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {([
            ["Contratado", packagePrice], ["Recebido", summary.received], ["A receber", summary.receivable],
            ["Gastos pagos", summary.paid], ["Custos confirmados", summary.confirmedCost],
            ["Custos previstos", summary.plannedCost], ["A pagar confirmado", summary.payable],
            ["Movimentação líquida", summary.net],
          ] as const).map(([label, value]) => <div className="rounded-md bg-muted p-3" key={label}>
            <dt className="text-xs text-muted-foreground">{label}</dt><dd className="text-lg font-medium tabular-nums">{cash(value)}</dd>
          </div>)}
        </dl>
        <p className="text-sm text-muted-foreground">Movimentação líquida deste trabalho = recebido menos pago.</p>
        <p className="text-sm">
          {!opportunity?.eligible ? "Resultado em revisão. Confira se a oportunidade vinculada está ganha e ativa no CRM." : summary.directResult === null ? "Resultado direto ainda não apurado. Confira os custos e conclua as entregas."
            : <>Resultado gerencial após custos diretos <strong>{cash(summary.directResult)}</strong>. Escopo do ensaio com três custos diretos.</>}
        </p>
      </section>

      <section className={card}>
        <h2 className="text-xl">Parcelas e recebimentos</h2>
        {summary.installments.map((row) => <article className="space-y-2 border-t pt-3" key={row.id}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div><h3 className="font-medium">{row.label} · {cash(row.cents)}</h3>
              <p className="text-sm text-muted-foreground">Vence em {dateLabel(row.due)} · {row.remaining ? "Em aberto " + cash(row.remaining) : "Quitada"}</p>
            </div>
            {row.remaining > 0 && showAction("receipt", row.id, "Receber " + row.label.toLowerCase(), row.remaining)}
          </div>
          {row.receipts.map((receipt) => <div className="flex flex-wrap items-center justify-between gap-2 text-sm" key={receipt.id}>
            <span>{dateLabel(receipt.date)} · {cash(receipt.cents ?? 0)}</span>
            {showAction("void_receipt", receipt.id, "Estornar recebimento")}
          </div>)}
        </article>)}
      </section>

      <section className={card}>
        <h2 className="text-xl">Custos do trabalho</h2>
        {summary.expenses.map((cost) => <article className="flex flex-wrap items-center justify-between gap-2 border-t pt-3" key={cost.id}>
          <div><h3 className="font-medium">{cost.label} · {cash(cost.cents)}</h3>
            <p className="text-sm text-muted-foreground">{cost.payment ? "Pago em " + dateLabel(cost.payment.date) : cost.confirmed ? "Confirmado · a pagar" : "Previsto"}</p>
          </div>
          {cost.payment ? showAction("void_cost_payment", cost.payment.id, "Estornar pagamento")
            : cost.confirmed ? showAction("pay_cost", cost.id, "Registrar pagamento")
            : showAction("confirm_cost", cost.id, "Confirmar custo")}
        </article>)}
      </section>

      <section className={card}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-xl">Entregáveis do trabalho</h2>
          {showAction("add_delivery", "", "Adicionar entregável")}
        </div>
        {summary.deliverables.map((row) => <article className="flex flex-wrap items-center justify-between gap-2 border-t pt-3" key={row.id}>
          <div><h3 className="font-medium">{row.label}</h3>
            <p className="text-sm text-muted-foreground">Prazo {dateLabel(row.due)} · {row.completed ? "Entregue em " + dateLabel(row.completed) : "Pendente"}</p>
          </div>
          {!row.completed && showAction("deliver", row.id, "Marcar entregue")}
        </article>)}
      </section>

      {work.events.length > 0 && <details className={card}>
        <summary className="cursor-pointer font-medium">Histórico do trabalho</summary>
        <ul className="space-y-2 text-sm">{[...work.events].reverse().map((e) => <li key={e.id}>
          {eventNames[e.kind]} · {dateLabel(e.date)}{e.cents === null ? "" : " · " + cash(e.cents)}{e.label ? " · " + e.label : ""}
        </li>)}</ul>
      </details>}
    </div>
  );
}
