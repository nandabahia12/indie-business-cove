import { z } from "zod";

export const actionKinds = [
  "sign", "receipt", "void_receipt", "confirm_cost", "pay_cost",
  "void_cost_payment", "deliver", "add_delivery",
] as const;

export const eventSchema = z.object({
  id: z.string(),
  kind: z.enum(actionKinds),
  target: z.string(),
  date: z.string().date(),
  cents: z.number().int().nullable(),
  label: z.string().nullable(),
  actor: z.string(),
  at: z.string(),
});

export type PilotEvent = z.infer<typeof eventSchema>;
export type ActionKind = PilotEvent["kind"];

export const packagePrice = 270000;
const costs = [
  { id: "transporte", label: "Transporte", cents: 18000 },
  { id: "locacao", label: "Locação", cents: 12000 },
  { id: "edicao", label: "Edição terceirizada", cents: 26000 },
];

function shiftDate(date: string, days: number) {
  const value = new Date(date + "T12:00:00Z");
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export function madeleineSchedule(date: string) {
  return {
    installments: [
      { id: "sinal", label: "Sinal", due: shiftDate(date, -30), cents: 81000 },
      { id: "saldo", label: "Saldo", due: shiftDate(date, -1), cents: 189000 },
    ],
    deliverables: [
      { id: "cobertura", label: "Cobertura e publicação durante o evento", due: date },
      { id: "stories", label: "Stories editados", due: shiftDate(date, 1) },
      { id: "galeria", label: "Galeria digital", due: shiftDate(date, 7) },
    ],
  };
}

export function summarizeMadeleine(date: string, events: readonly PilotEvent[]) {
  const schedule = madeleineSchedule(date);
  const voided = new Set(events.filter((e) =>
    e.kind === "void_receipt" || e.kind === "void_cost_payment").map((e) => e.target));
  const active = events.filter((e) => !voided.has(e.id));
  const installments = schedule.installments.map((part) => {
    const receipts = active.filter((e) => e.kind === "receipt" && e.target === part.id);
    const received = receipts.reduce((sum, e) => sum + (e.cents ?? 0), 0);
    return { ...part, receipts, received, remaining: part.cents - received };
  });
  const expenses = costs.map((cost) => ({
    ...cost,
    confirmed: active.find((e) => e.kind === "confirm_cost" && e.target === cost.id),
    payment: active.find((e) => e.kind === "pay_cost" && e.target === cost.id),
  }));
  const deliverables = [
    ...schedule.deliverables,
    ...active.flatMap((e) => e.kind === "add_delivery" && e.label
      ? [{ id: e.id, label: e.label, due: e.date }] : []),
  ].map((row) => ({
    ...row, completed: active.find((e) => e.kind === "deliver" && e.target === row.id)?.date,
  }));
  const received = installments.reduce((sum, row) => sum + row.received, 0);
  const paid = expenses.reduce((sum, row) => sum + (row.payment ? row.cents : 0), 0);
  const confirmedCost = expenses.reduce((sum, row) => sum + (row.confirmed ? row.cents : 0), 0);
  const plannedCost = expenses.reduce((sum, row) => sum + (row.confirmed ? 0 : row.cents), 0);
  const signed = active.find((e) => e.kind === "sign")?.date;
  const closed = expenses.every((row) => row.confirmed) && deliverables.every((row) => row.completed);

  return {
    installments, expenses, deliverables, signed,
    reserved: Boolean(signed && installments[0]?.remaining === 0),
    received, receivable: packagePrice - received, paid, confirmedCost, plannedCost,
    payable: confirmedCost - paid, net: received - paid,
    directResult: closed ? packagePrice - confirmedCost : null,
  };
}

export function parseReais(value: string) {
  if (!/^\d{1,5}(?:[,.]\d{1,2})?$/.test(value.trim())) return null;
  const [whole, fraction = ""] = value.trim().split(/[,.]/);
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}
