import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { AppError, fromDbError } from "@/lib/errors";
import { actionKinds, eventSchema } from "./madeleine";
import { madeleinePilotEnabled } from "./pilot-config";

const org = z.object({ organizationId: z.string().uuid() });

function requirePilot() {
  if (!madeleinePilotEnabled) throw new AppError("forbidden", "Piloto indisponível neste ambiente.");
}

function pilotError(error: { code?: string; message?: string; details?: string } | null) {
  if (error?.code === "22023") {
    return new AppError("validation", "Confira os dados e a situação atual do trabalho.");
  }
  if (error?.code === "P0002") return new AppError("not_found", "Trabalho ou oportunidade indisponível.");
  return fromDbError(error);
}

export const listMadeleine = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => org.parse(i))
  .handler(async ({ data, context }) => {
    requirePilot();
    const { supabase } = context;
    const permitted = await supabase.rpc("financeiro_madeleine_enabled", {
      _org: data.organizationId,
    });
    if (permitted.error) throw fromDbError(permitted.error);
    if (!permitted.data) throw new AppError("forbidden", "O piloto precisa estar habilitado para esta organização.");

    const works = await supabase.from("financeiro_madeleine_works")
      .select("id,deal_id,event_date,events").eq("organization_id", data.organizationId)
      .order("created_at", { ascending: false });
    if (works.error) throw fromDbError(works.error);

    const deals = await supabase.from("crm_deals")
      .select("id,title,contact_id,won_at,lost_at,crm_contacts(id,name,archived_at),crm_pipeline_stages(kind,archived_at)")
      .eq("organization_id", data.organizationId)
      .limit(500).order("created_at", { ascending: false });
    if (deals.error) throw fromDbError(deals.error);
    return {
      works: works.data.map((work) => ({ ...work, events: z.array(eventSchema).parse(work.events) })),
      deals: deals.data.map((deal) => ({
        id: deal.id, title: deal.title, contact: deal.crm_contacts?.name ?? null,
        contactId: deal.crm_contacts?.id ?? null,
        eligible: Boolean(deal.won_at && !deal.lost_at && deal.crm_contacts && !deal.crm_contacts.archived_at && deal.crm_pipeline_stages?.kind === "won" && !deal.crm_pipeline_stages.archived_at),
      })),
    };
  });

export const startMadeleine = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => org.extend({ dealId: z.string().uuid(), eventDate: z.string().date() }).parse(i))
  .handler(async ({ data, context }) => {
    requirePilot();
    const result = await context.supabase.rpc("financeiro_start_madeleine", {
      _org: data.organizationId, _deal: data.dealId, _event_date: data.eventDate,
    });
    if (result.error) throw pilotError(result.error);
    return result.data;
  });

export const recordMadeleine = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => org.extend({
    workId: z.string().uuid(), operation: z.string().uuid(), kind: z.enum(actionKinds),
    target: z.string().max(48), date: z.string().date(),
    cents: z.number().int().positive().max(270000).optional(),
    label: z.string().trim().min(1).max(120).optional(),
  }).parse(i))
  .handler(async ({ data, context }) => {
    requirePilot();
    const result = await context.supabase.rpc("financeiro_record_madeleine", {
      _org: data.organizationId, _work: data.workId, _operation: data.operation,
      _kind: data.kind, _target: data.target, _date: data.date,
      ...(data.cents === undefined ? {} : { _cents: data.cents }),
      ...(data.label === undefined ? {} : { _label: data.label }),
    });
    if (result.error) throw pilotError(result.error);
  });
