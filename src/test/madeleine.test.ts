import { describe, expect, it } from "vitest";
import { madeleineSchedule, summarizeMadeleine, type PilotEvent } from "@/modules/financeiro/madeleine";

const date = "2027-01-30";
const event = (id: string, kind: PilotEvent["kind"], target = "", cents: number | null = null): PilotEvent =>
  ({ id, kind, target, cents, date, label: null, actor: "operator", at: date });
const sign = event("sign", "sign");
const signal = event("sinal", "receipt", "sinal", 81000);
const balance = event("saldo", "receipt", "saldo", 189000);
const initial = [sign, signal];
const costs = [
  event("ct", "confirm_cost", "transporte"),
  event("pt", "pay_cost", "transporte"),
  event("cl", "confirm_cost", "locacao"),
  event("pl", "pay_cost", "locacao"),
];
const deliveries = [event("d1", "deliver", "cobertura"), event("d2", "deliver", "stories")];

describe("Madeleine — financeiro por trabalho", () => {
  it("sugere os prazos sem depender do fuso do navegador", () => {
    const schedule = madeleineSchedule(date);
    expect(schedule.installments.map((row) => [row.due, row.cents])).toEqual([
      ["2026-12-31", 81000],
      ["2027-01-29", 189000],
    ]);
    expect(schedule.deliverables.map((row) => row.due)).toEqual([
      date, "2027-01-31", "2027-02-06",
    ]);
  });

  it("reproduz os cinco marcos do ensaio", () => {
    const m3 = [...initial, balance, ...costs, ...deliveries, event("ce", "confirm_cost", "edicao")];
    const m4 = [...m3, event("pe", "pay_cost", "edicao"), event("d3", "deliver", "galeria")];
    const moments = [initial, [...initial, balance], [...initial, balance, ...costs], m3, m4];
    expect(moments.map((events) => {
      const s = summarizeMadeleine(date, events);
      return [s.received, s.receivable, s.paid, s.confirmedCost, s.plannedCost, s.payable, s.net, s.directResult];
    })).toEqual([
      [81000, 189000, 0, 0, 56000, 0, 81000, null],
      [270000, 0, 0, 0, 56000, 0, 270000, null],
      [270000, 0, 30000, 30000, 26000, 0, 240000, null],
      [270000, 0, 30000, 56000, 0, 26000, 240000, null],
      [270000, 0, 56000, 56000, 0, 0, 214000, 214000],
    ]);
  });

  it("acompanha baixas parciais, estornos e a reserva separadamente", () => {
    const partial = event("part1", "receipt", "sinal", 40000);
    const settled = [partial, event("part2", "receipt", "sinal", 41000)];
    expect(summarizeMadeleine(date, [sign, partial])).toMatchObject({ reserved: false, received: 40000 });
    expect(summarizeMadeleine(date, settled).reserved).toBe(false);
    expect(summarizeMadeleine(date, [sign, ...settled]).reserved).toBe(true);
    const reversed = summarizeMadeleine(date, [sign, ...settled, event("rv", "void_receipt", "part2")]);
    expect(reversed).toMatchObject({ reserved: false, received: 40000 });
    expect(reversed.installments[0]?.remaining).toBe(41000);
  });

  it("mantém entregas adicionais e reabre um custo com pagamento estornado", () => {
    const extra = { ...event("new-delivery", "add_delivery"), label: "Vídeo extra" };
    const s = summarizeMadeleine(date, [...costs, event("void", "void_cost_payment", "pt"), extra, event("done", "deliver", extra.id)]);
    expect(s.deliverables.at(-1)).toMatchObject({ id: extra.id, label: extra.label, completed: date });
    expect(s).toMatchObject({ paid: 12000, confirmedCost: 30000, payable: 18000 });
  });
});