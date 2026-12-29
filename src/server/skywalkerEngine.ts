import type http from "http";
import type { Request, Response } from "express";
import type { WebSocket as WsSocket } from "ws";
import {
  Behavior,
  GoogleGenAI,
  Modality,
  ThinkingLevel,
  Type,
  type FunctionDeclaration,
  type LiveServerMessage,
} from "@google/genai";
import {
  isFinancingTransaction,
  isMaintenanceTransaction,
  isOccasionalAcquisitionTransaction,
} from "../utils/transactions.js";
import { getRentalDiscountSummary } from "../utils/rentalDiscount.js";

interface AppDataSnapshot {
  vehicles?: any[];
  rentals?: any[];
  transactions?: any[];
  futureExpenses?: any[];
  interestedLeads?: any[];
  users?: any[];
  currentUser?: any;
  financials?: {
    currentCash?: number;
    totalRevenues?: number;
    totalExpenses?: number;
    activeCaucaoInHand?: number;
    financingExpenses?: number;
    maintenanceExpenses?: number;
    otherExpenses?: number;
  };
}

export interface WebSourceCitation {
  title: string;
  url: string;
}

// Module-scope shared Gemini clients with automatic multi-key failover & model fallback
interface GeminiClientBundle {
  key: string;
  label: string;
  ai: GoogleGenAI;
  liveAi: GoogleGenAI;
  audioAi: GoogleGenAI;
}

const PRIMARY_TEXT_MODEL = "gemini-helium";
const FALLBACK_TEXT_MODEL = "gemini-3.5-flash-lite";
const KEY_COOLDOWN_MS = 2 * 60 * 1000; // 2 min cooldown on keys returning 402/429/401/403
const MODEL_DAILY_COOLDOWN_MS = 30 * 60 * 1000; // 30 min cooldown when a model hits daily Free-Tier RPD cap
const MODEL_TRANSIENT_COOLDOWN_MS = 60 * 1000; // 60s cooldown on transient RPM 429 or 503
const GOOGLE_SEARCH_COOLDOWN_MS = 10 * 60 * 1000; // 10 min cooldown when google_search grounding has 0 free-tier quota
const HOP_TIMEOUT_MS = 28_000; // Hard cap per Gemini hop so requests never hang indefinitely

const clientBundles = new Map<string, GeminiClientBundle>();
const keyCooldownUntil = new Map<string, number>();
const modelCooldownUntil = new Map<string, number>();
const googleSearchBlockedUntil = new Map<string, number>();
let preferredWorkingKey = "";

const API_KEY_ENV_PRIORITY: ReadonlyArray<string> = [
  "GEMINI_API_KEY",
  "GEMINI_API_KEY_PRIMARY",
  "GEMINI_API_KEY_FALLBACK",
  "GEMINI_API_KEY_2",
  "API_KEY",
  "VITE_GEMINI_API_KEY",
];

function resolveApiKeyPool(): Array<{ key: string; label: string }> {
  const seen = new Set<string>();
  const pool: Array<{ key: string; label: string }> = [];
  for (const envName of API_KEY_ENV_PRIORITY) {
    const raw = process.env[envName];
    const key = typeof raw === "string" ? raw.trim() : "";
    if (!key || key === "MY_GEMINI_API_KEY" || seen.has(key)) continue;
    seen.add(key);
    pool.push({ key, label: envName });
  }
  return pool;
}

function getOrCreateBundle(entry: { key: string; label: string }): GeminiClientBundle {
  const existing = clientBundles.get(entry.key);
  if (existing) {
    existing.label = entry.label;
    return existing;
  }
  const httpOptions = {
    headers: {
      "User-Agent": "aistudio-build",
    },
  };
  const bundle: GeminiClientBundle = {
    key: entry.key,
    label: entry.label,
    ai: new GoogleGenAI({ apiKey: entry.key, httpOptions }),
    liveAi: new GoogleGenAI({ apiKey: entry.key, apiVersion: "v1beta", httpOptions }),
    audioAi: new GoogleGenAI({ apiKey: entry.key, apiVersion: "v1beta", httpOptions }),
  };
  clientBundles.set(entry.key, bundle);
  return bundle;
}

function getOrderedClientBundles(): GeminiClientBundle[] {
  const pool = resolveApiKeyPool();
  if (pool.length === 0) return [];
  const now = Date.now();
  const activePoolKeys = new Set(pool.map((p) => p.key));

  for (const cachedKey of clientBundles.keys()) {
    if (!activePoolKeys.has(cachedKey)) {
      clientBundles.delete(cachedKey);
      keyCooldownUntil.delete(cachedKey);
      googleSearchBlockedUntil.delete(cachedKey);
      for (const mk of modelCooldownUntil.keys()) {
        if (mk.startsWith(`${cachedKey}:`)) modelCooldownUntil.delete(mk);
      }
      if (preferredWorkingKey === cachedKey) preferredWorkingKey = "";
    }
  }

  const healthy: GeminiClientBundle[] = [];
  const cooledDown: Array<{ bundle: GeminiClientBundle; until: number }> = [];

  for (const entry of pool) {
    const bundle = getOrCreateBundle(entry);
    const until = keyCooldownUntil.get(entry.key) || 0;
    if (until > now) {
      cooledDown.push({ bundle, until });
    } else {
      if (until > 0) keyCooldownUntil.delete(entry.key);
      healthy.push(bundle);
    }
  }

  if (preferredWorkingKey) {
    const idx = healthy.findIndex((b) => b.key === preferredWorkingKey);
    if (idx > 0) {
      const [pref] = healthy.splice(idx, 1);
      healthy.unshift(pref);
    }
  }

  cooledDown.sort((a, b) => a.until - b.until);
  return [...healthy, ...cooledDown.map((c) => c.bundle)];
}

function classifyGeminiError(err: any): {
  status: number;
  isBillingOrCredits: boolean;
  isQuota: boolean;
  isDailyQuota: boolean;
  isCapacity: boolean;
  isAuth: boolean;
  isTimeout: boolean;
  isKeyFailoverEligible: boolean;
} {
  const msg = String(err?.message || err || "");
  const lower = msg.toLowerCase();
  const status = Number(err?.status || err?.statusCode || err?.code || 0);
  const isBillingOrCredits =
    status === 402 ||
    msg.includes("402") ||
    lower.includes("prepayment credits are depleted") ||
    lower.includes("billing");
  const isQuota =
    status === 429 ||
    msg.includes("RESOURCE_EXHAUSTED") ||
    msg.includes("429") ||
    lower.includes("exceeded your current quota") ||
    lower.includes("too_many_requests") ||
    lower.includes("rate limit exceeded");
  const isDailyQuota =
    isQuota &&
    (lower.includes("per day") ||
      lower.includes("requests per day") ||
      lower.includes("rpd"));
  const isCapacity =
    status === 503 ||
    msg.includes("503") ||
    lower.includes("high demand") ||
    msg.includes("UNAVAILABLE") ||
    lower.includes("overloaded");
  const isAuth =
    status === 401 ||
    status === 403 ||
    msg.includes("API key not valid") ||
    msg.includes("API_KEY_INVALID") ||
    msg.includes("PERMISSION_DENIED");
  const isTimeout =
    err?.name === "TimeoutError" ||
    err?.name === "AbortError" ||
    lower.includes("timed out") ||
    lower.includes("timeout");
  return {
    status,
    isBillingOrCredits,
    isQuota,
    isDailyQuota,
    isCapacity,
    isAuth,
    isTimeout,
    isKeyFailoverEligible: isBillingOrCredits || isQuota || isAuth,
  };
}

function formatFriendlyGeminiError(err: any, fallbackMessage: string): string {
  const info = classifyGeminiError(err);
  const keyCount = resolveApiKeyPool().length;
  const multiHint =
    keyCount > 1
      ? ` Todas as ${keyCount} chaves configuradas foram testadas automaticamente.`
      : "";

  if (info.isBillingOrCredits) {
    return `A chave da API Gemini ativa está bloqueada por créditos pré-pagos esgotados (erro 402).${multiHint} Regularize o faturamento do projeto da chave em aistudio.google.com/projects ou atualize a chave em Settings > Secrets.`;
  }
  if (info.isQuota) {
    return `Limite temporário da conta gratuita da API Gemini atingido (erro 429).${multiHint} Aguarde alguns segundos e envie novamente.`;
  }
  if (info.isCapacity || info.isTimeout) {
    return "Os servidores de inteligência artificial demoraram mais que o esperado ou estão com alta demanda momentânea. Envie novamente em alguns segundos.";
  }
  if (info.isAuth) {
    return `Chave da API do Gemini inválida ou sem permissão.${multiHint} Verifique GEMINI_API_KEY em Settings > Secrets.`;
  }
  return fallbackMessage;
}

function isModelCooledDown(bundleKey: string, model: string): boolean {
  const until = modelCooldownUntil.get(`${bundleKey}:${model}`) || 0;
  if (until > Date.now()) return true;
  if (until > 0) modelCooldownUntil.delete(`${bundleKey}:${model}`);
  return false;
}

function markModelCooldown(bundleKey: string, model: string, isDaily: boolean): void {
  const duration = isDaily ? MODEL_DAILY_COOLDOWN_MS : MODEL_TRANSIENT_COOLDOWN_MS;
  modelCooldownUntil.set(`${bundleKey}:${model}`, Date.now() + duration);
}

function getEffectiveThinkingLevel(model: string, mode: "fast" | "deep"): string {
  if (model === FALLBACK_TEXT_MODEL) {
    return mode === "deep" ? "low" : "minimal";
  }
  return mode === "deep" ? "medium" : "low";
}

function createTimeoutOpts(timeoutMs = HOP_TIMEOUT_MS): Record<string, any> {
  const opts: Record<string, any> = {
    maxRetries: 0,
    timeout: timeoutMs,
  };
  if (typeof AbortSignal !== "undefined" && typeof (AbortSignal as any).timeout === "function") {
    opts.fetchOptions = { signal: (AbortSignal as any).timeout(timeoutMs) };
  }
  return opts;
}

async function sleepMs(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function executeWithKeyFailover<T>(
  operation: (bundle: GeminiClientBundle) => Promise<T>
): Promise<{ result: T; bundle: GeminiClientBundle }> {
  const bundles = getOrderedClientBundles();
  if (bundles.length === 0) {
    throw new Error("GEMINI_API_KEY_MISSING");
  }

  let lastError: any = null;
  for (let i = 0; i < bundles.length; i++) {
    const bundle = bundles[i];
    try {
      const result = await operation(bundle);
      preferredWorkingKey = bundle.key;
      keyCooldownUntil.delete(bundle.key);
      return { result, bundle };
    } catch (err: any) {
      lastError = err;
      const info = classifyGeminiError(err);
      if (info.isKeyFailoverEligible) {
        keyCooldownUntil.set(bundle.key, Date.now() + KEY_COOLDOWN_MS);
        if (preferredWorkingKey === bundle.key) preferredWorkingKey = "";
        if (i < bundles.length - 1) {
          console.warn(
            `[Skywalker Failover] Chave ${bundle.label} indisponível (status=${info.status || "err"}), tentando próxima chave (${bundles[i + 1].label}).`
          );
          continue;
        }
      }
      throw err;
    }
  }
  throw lastError;
}

async function createInteractionWithModelFallback(
  bundle: GeminiClientBundle,
  params: Record<string, any>,
  mode: "fast" | "deep" = "fast",
  timeoutMs = HOP_TIMEOUT_MS
): Promise<{ response: any; modelUsed: string }> {
  // On Free Tier, gemini-helium is capped at 20 req/day while gemini-3.5-flash-lite is fast (3-7s)
  // with much higher daily quota. Route 'fast' mode to gemini-3.5-flash-lite first (fallback: gemini-helium)
  // and 'deep' mode to gemini-helium first (fallback: gemini-3.5-flash-lite), respecting cooldowns.
  const preferredOrder =
    mode === "deep"
      ? [PRIMARY_TEXT_MODEL, FALLBACK_TEXT_MODEL]
      : [FALLBACK_TEXT_MODEL, PRIMARY_TEXT_MODEL];

  const healthyModels = preferredOrder.filter((m) => !isModelCooledDown(bundle.key, m));
  const cooledModels = preferredOrder.filter((m) => isModelCooledDown(bundle.key, m));
  const candidates = [...healthyModels, ...cooledModels];

  const perAttemptTimeout = mode === "deep" ? Math.min(timeoutMs, 24_000) : Math.min(timeoutMs, 18_000);

  let lastError: any = null;
  for (let i = 0; i < candidates.length; i++) {
    const model = candidates[i];
    const effectiveThinking = getEffectiveThinkingLevel(model, mode);
    const attemptParams: Record<string, any> = {
      ...params,
      model,
      generation_config: {
        ...(params.generation_config || {}),
        thinking_level: effectiveThinking,
      },
    };

    const maxAttempts = 2;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        const response = await bundle.ai.interactions.create(
          attemptParams as any,
          createTimeoutOpts(perAttemptTimeout) as any
        );
        modelCooldownUntil.delete(`${bundle.key}:${model}`);
        return { response, modelUsed: model };
      } catch (err: any) {
        lastError = err;
        const info = classifyGeminiError(err);

        // 402 billing or 401/403 auth affects all models on this key — abort immediately so key failover can rotate
        if (info.isBillingOrCredits || info.isAuth) {
          throw err;
        }

        // Transient 503 on this model: retry once after short backoff before trying next model
        if (info.isCapacity && attempt === 0) {
          console.warn(
            `[Skywalker Retry] ${model} retornou 503 (alta demanda); nova tentativa rápida...`
          );
          await sleepMs(800);
          continue;
        }

        if (info.isQuota || info.isCapacity || info.isTimeout) {
          markModelCooldown(bundle.key, model, info.isDailyQuota);
          if (i < candidates.length - 1) {
            console.warn(
              `[Skywalker Model Fallback] ${model} indisponível (${info.status || err?.name || "err"}), alternando para ${candidates[i + 1]}.`
            );
          }
          break;
        }

        throw err;
      }
    }
  }

  throw lastError;
}

export function getAiClient(): GoogleGenAI | null {
  const bundles = getOrderedClientBundles();
  return bundles.length > 0 ? bundles[0].ai : null;
}

export function getLiveAiClient(): GoogleGenAI | null {
  const bundles = getOrderedClientBundles();
  return bundles.length > 0 ? bundles[0].liveAi : null;
}

export function getAudioAiClient(): GoogleGenAI | null {
  const bundles = getOrderedClientBundles();
  return bundles.length > 0 ? bundles[0].audioAi : null;
}

function getBrasiliaDateStrServer(): string {
  try {
    const now = new Date();
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Sao_Paulo",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(now);
    const y = parts.find((p) => p.type === "year")?.value || "2026";
    const m = parts.find((p) => p.type === "month")?.value || "01";
    const d = parts.find((p) => p.type === "day")?.value || "01";
    return `${y}-${m}-${d}`;
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function normalizePlate(val: string): string {
  return String(val || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

function mergeAppData(
  clientData: AppDataSnapshot | undefined,
  serverCache: any
): AppDataSnapshot {
  const base = serverCache && typeof serverCache === "object" ? serverCache : {};
  const src = clientData && typeof clientData === "object" ? clientData : {};
  return {
    vehicles: Array.isArray(src.vehicles) ? src.vehicles : Array.isArray(base.vehicles) ? base.vehicles : [],
    rentals: Array.isArray(src.rentals) ? src.rentals : Array.isArray(base.rentals) ? base.rentals : [],
    transactions: Array.isArray(src.transactions)
      ? src.transactions
      : Array.isArray(base.transactions)
      ? base.transactions
      : [],
    futureExpenses: Array.isArray(src.futureExpenses)
      ? src.futureExpenses
      : Array.isArray(base.futureExpenses)
      ? base.futureExpenses
      : [],
    interestedLeads: Array.isArray(src.interestedLeads)
      ? src.interestedLeads
      : Array.isArray(base.interestedLeads)
      ? base.interestedLeads
      : [],
    users: Array.isArray(src.users) ? src.users : Array.isArray(base.users) ? base.users : [],
    currentUser: src.currentUser || null,
    financials: src.financials || undefined,
  };
}

function computeProfitability(
  data: AppDataSnapshot,
  startDate?: string,
  endDate?: string
) {
  const allTx = (data.transactions || []).filter((t) => t && !t.isDeleted);
  const filteredTx = allTx.filter((t) => {
    const d = String(t.date || "");
    if (startDate && d < startDate) return false;
    if (endDate && d > endDate) return false;
    return true;
  });

  const revenues = filteredTx
    .filter((t) => t.type === "receita")
    .reduce((sum, t) => sum + Number(t.value || 0), 0);

  let financing = 0;
  let maintenance = 0;
  let occasionalAcquisitions = 0;
  let otherOpExpenses = 0;

  for (const t of filteredTx) {
    if (t.type !== "despesa") continue;
    const val = Number(t.value || 0);
    if (isOccasionalAcquisitionTransaction(t)) {
      occasionalAcquisitions += val;
    } else if (isFinancingTransaction(t)) {
      financing += val;
    } else if (isMaintenanceTransaction(t)) {
      maintenance += val;
    } else {
      otherOpExpenses += val;
    }
  }

  const recurringWithFinancing = financing + maintenance + otherOpExpenses;
  const recurringWithoutFinancing = maintenance + otherOpExpenses;
  const netWithFinancing = revenues - recurringWithFinancing;
  const netWithoutFinancing = revenues - recurringWithoutFinancing;

  const marginWithFinancingPct =
    revenues > 0 ? Number(((netWithFinancing / revenues) * 100).toFixed(2)) : 0;
  const marginWithoutFinancingPct =
    revenues > 0
      ? Number(((netWithoutFinancing / revenues) * 100).toFixed(2))
      : 0;

  return {
    receitas: Number(revenues.toFixed(2)),
    despesasFinanciamento: Number(financing.toFixed(2)),
    despesasManutencao: Number(maintenance.toFixed(2)),
    outrasDespesasOperacionais: Number(otherOpExpenses.toFixed(2)),
    saquesAquisicaoOcasionalExcluidosDaMargem: Number(
      occasionalAcquisitions.toFixed(2)
    ),
    despesasTotaisBrutas: Number(
      (recurringWithFinancing + occasionalAcquisitions).toFixed(2)
    ),
    lucroLiquidoComFinanciamento: Number(netWithFinancing.toFixed(2)),
    rentabilidadeLiquidaComFinanciamentoPct: marginWithFinancingPct,
    lucroLiquidoSemFinanciamento: Number(netWithoutFinancing.toFixed(2)),
    rentabilidadeLiquidaSemFinanciamentoPct: marginWithoutFinancingPct,
    qtdMovimentacoes: filteredTx.length,
  };
}

/**
 * Builds a compact executive snapshot (~1-2k tokens instead of 35k+ tokens)
 * so every turn is blazing fast while preserving 100% access to full records
 * via server-side on-demand tools.
 */
export function buildExecutiveContext(data: AppDataSnapshot): string {
  const today = getBrasiliaDateStrServer();
  const currentMonth = today.slice(0, 7);
  const vehicles = (data.vehicles || []).filter((v) => v && !v.isDeleted);
  const rentals = (data.rentals || []).filter((r) => r && !r.isDeleted);
  const transactions = (data.transactions || []).filter((t) => t && !t.isDeleted);
  const futureExpenses = (data.futureExpenses || []).filter((f) => f && !f.isDeleted);
  const leads = data.interestedLeads || [];

  const effectiveTransactions = transactions.filter((t) => t.date && String(t.date) <= today);

  const globalProf = computeProfitability(data, undefined, today);
  const monthProf = computeProfitability(
    data,
    `${currentMonth}-01`,
    `${currentMonth}-31`
  );

  const caucaoRecebido = effectiveTransactions
    .filter((t) => t.type === "caucao_recebido")
    .reduce((s, t) => s + Number(t.value || 0), 0);
  const caucaoDevolvido = effectiveTransactions
    .filter((t) => t.type === "caucao_devolvido")
    .reduce((s, t) => s + Number(t.value || 0), 0);
  const caucaoRetido = effectiveTransactions
    .filter(
      (t) =>
        t.type === "receita" &&
        t.category &&
        (t.category === "Retenção de Caução" || String(t.category).includes("Retenção"))
    )
    .reduce((s, t) => s + Number(t.value || 0), 0);
  const netCaucaoCustody = Math.max(0, caucaoRecebido - caucaoDevolvido - caucaoRetido);

  const activeCash =
    data.financials?.currentCash ??
    globalProf.receitas -
      globalProf.despesasTotaisBrutas +
      netCaucaoCustody;

  const fleetSummary = vehicles.map((v) => {
    const activeRental = rentals.find(
      (r) => r.vehicleId === v.id && r.status === "active"
    );
    const vTx = transactions.filter(
      (t) =>
        t.vehicleId === v.id ||
        (t.description &&
          normalizePlate(t.description).includes(normalizePlate(v.plate)))
    );
    const rev = vTx
      .filter((t) => t.type === "receita")
      .reduce((s, t) => s + Number(t.value || 0), 0);
    const maint = vTx
      .filter((t) => isMaintenanceTransaction(t))
      .reduce((s, t) => s + Number(t.value || 0), 0);
    return {
      placa: v.plate,
      modelo: v.brandModel,
      status: v.status,
      semanal: v.weeklyRate,
      caucao: v.depositValue,
      km: v.mileage ?? null,
      locatario: activeRental ? activeRental.tenantName : null,
      receitaAcum: Number(rev.toFixed(2)),
      manutAcum: Number(maint.toFixed(2)),
    };
  });

  const activeRentalsSummary = rentals
    .filter((r) => r.status === "active")
    .map((r) => {
      const v = vehicles.find((veh) => veh.id === r.vehicleId);
      const ds = getRentalDiscountSummary(r, today);
      return {
        id: r.id,
        placa: v?.plate || "N/A",
        modelo: v?.brandModel || "N/A",
        locatario: r.tenantName,
        semanalCheio: ds.baseRate,
        semanalEfetivo: ds.effectiveRate,
        desconto: ds.hasDiscount
          ? {
              status: ds.state,
              valor: ds.discountAmount,
              inicioVigencia: ds.appliedAt || null,
              retomadaProgramada: ds.resumeDate || null,
              motivo: ds.reason || null,
            }
          : null,
        inicio: r.startDate,
        diaPgto: r.paymentDayOfWeek,
      };
    });

  const futureSummary = futureExpenses.map((fe) => {
    const pending = (fe.installments || [])
      .filter((i: any) => i.status === "pending")
      .sort((a: any, b: any) => String(a.dueDate || "").localeCompare(String(b.dueDate || "")));
    const veh = fe.vehicleId ? vehicles.find((v) => v.id === fe.vehicleId) : null;
    return {
      desc: fe.description,
      cat: fe.category,
      placa: veh?.plate || null,
      parcela: fe.value,
      pendentes: pending.length,
      proxVenc: pending[0]?.dueDate || null,
      proximas6: pending.slice(0, 6).map((i: any) => ({
        n: i.number,
        venc: i.dueDate,
        val: Number(i.value ?? fe.value ?? 0),
      })),
    };
  });

  // Compact monthly rollups for the last 6 months + last 40 transactions & 15 maintenances
  // so 95% of queries answer in 1 single API call (saving Free-Tier quota & eliminating multi-hop stalls)
  const sortedTx = [...transactions].sort((a, b) =>
    String(b.date || "").localeCompare(String(a.date || ""))
  );
  const vehPlateById = new Map<string, string>();
  for (const v of vehicles) {
    if (v.id && v.plate) vehPlateById.set(v.id, v.plate);
  }

  const monthBuckets = new Map<
    string,
    { mes: string; receitas: number; financiamento: number; manutencao: number; outrasDesp: number; aquisicoes: number }
  >();
  for (const t of sortedTx) {
    const m = String(t.date || "").slice(0, 7);
    if (!m || m.length < 7) continue;
    let b = monthBuckets.get(m);
    if (!b) {
      b = { mes: m, receitas: 0, financiamento: 0, manutencao: 0, outrasDesp: 0, aquisicoes: 0 };
      monthBuckets.set(m, b);
    }
    const val = Number(t.value || 0);
    if (t.type === "receita") b.receitas += val;
    else if (t.type === "despesa") {
      if (isOccasionalAcquisitionTransaction(t)) b.aquisicoes += val;
      else if (isFinancingTransaction(t)) b.financiamento += val;
      else if (isMaintenanceTransaction(t)) b.manutencao += val;
      else b.outrasDesp += val;
    }
  }
  const resumoMensal6m = Array.from(monthBuckets.values())
    .sort((a, b) => b.mes.localeCompare(a.mes))
    .slice(0, 6)
    .map((b) => ({
      mes: b.mes,
      rec: Number(b.receitas.toFixed(2)),
      fin: Number(b.financiamento.toFixed(2)),
      manut: Number(b.manutencao.toFixed(2)),
      out: Number(b.outrasDesp.toFixed(2)),
      aquis: Number(b.aquisicoes.toFixed(2)),
      liq: Number((b.receitas - b.financiamento - b.manutencao - b.outrasDesp).toFixed(2)),
    }));

  const ultimas40Transacoes = sortedTx.slice(0, 40).map((t) => {
    const p = (t.vehicleId && vehPlateById.get(t.vehicleId)) || "";
    return `${t.date}|${t.type}|${t.category || ""}|${String(t.description || "").slice(0, 65)}|${p}|${Number(t.value || 0).toFixed(2)}`;
  });

  const ultimas15Manutencoes = sortedTx
    .filter((t) => isMaintenanceTransaction(t))
    .slice(0, 15)
    .map((t) => {
      const p = (t.vehicleId && vehPlateById.get(t.vehicleId)) || "";
      return `${t.date}|${p}|${String(t.description || "").slice(0, 65)}|${Number(t.value || 0).toFixed(2)}`;
    });

  const summaryObj = {
    hoje: today,
    mesAtual: currentMonth,
    caixa: Number(activeCash.toFixed(2)),
    caucaoEmMaos: Number(
      (data.financials?.activeCaucaoInHand ?? netCaucaoCustody).toFixed(2)
    ),
    resumoGeral: globalProf,
    resumoMesAtual: monthProf,
    resumoMensal6m,
    frota: fleetSummary,
    contratosAtivos: activeRentalsSummary,
    totalContratosHistoricos: rentals.length,
    despesasFuturas: futureSummary,
    ultimas40Transacoes,
    ultimas15Manutencoes,
    filaInteressados: {
      total: leads.length,
      docsAprovados: leads.filter((l: any) => l.docApproved).length,
    },
    usuario: data.currentUser
      ? { nome: data.currentUser.name, papel: data.currentUser.role }
      : null,
  };

  // Minified JSON (no pretty indentation!) to keep token count compact and latency minimal
  return JSON.stringify(summaryObj);
}

// ============================================================================
// SERVER-SIDE ON-DEMAND READ TOOLS (Instant execution against full app data)
// ============================================================================
const SERVER_READ_TOOL_NAMES = new Set([
  "consultar_extrato_transacoes",
  "consultar_manutencoes_veiculo",
  "consultar_despesas_futuras",
  "consultar_contratos_e_leads",
  "consultar_rentabilidade_negocio",
  "pesquisar_internet",
]);

const WRITE_TOOL_NAMES = new Set([
  "add_transaction",
  "delete_transaction",
  "update_vehicle_status",
  "update_vehicle_mileage",
  "update_vehicle_details",
  "add_vehicle",
  "add_future_expense",
  "start_rental",
  "terminate_rental",
  "add_interested_lead",
]);

export function getFriendlyStatusForTool(toolName: string): string {
  switch (toolName) {
    case "consultar_extrato_transacoes":
      return "Consultando extrato financeiro e aquisições...";
    case "consultar_manutencoes_veiculo":
      return "Consultando histórico de manutenção da frota...";
    case "consultar_despesas_futuras":
      return "Verificando despesas futuras e financiamentos...";
    case "consultar_contratos_e_leads":
      return "Consultando contratos de locação e interessados...";
    case "consultar_rentabilidade_negocio":
      return "Calculando rentabilidade líquida e margens...";
    case "pesquisar_internet":
      return "Pesquisando informações atualizadas na internet...";
    case "generate_downloadable_report":
      return "Preparando relatório para download...";
    default:
      return "Executando ação no Eletroflow...";
  }
}

async function runWebSearchHelper(
  query: string
): Promise<{ resumo: string; fontes: WebSourceCitation[] }> {
  const bundles = getOrderedClientBundles();
  if (bundles.length === 0) {
    return {
      resumo: "API do Gemini não configurada para pesquisa web.",
      fontes: [],
    };
  }

  const now = Date.now();
  const eligibleBundles = bundles.filter(
    (b) => (googleSearchBlockedUntil.get(b.key) || 0) <= now
  );

  if (eligibleBundles.length === 0) {
    return {
      resumo:
        "A pesquisa ao vivo no Google (google_search) não tem cota ativa no plano gratuito da chave API atual. Responda normalmente usando os dados reais do Eletroflow e seu conhecimento geral, avisando brevemente caso algum dado de mercado externo precise de verificação manual.",
      fontes: [],
    };
  }

  let interaction: any = null;
  for (const bundle of eligibleBundles) {
    try {
      interaction = await bundle.ai.interactions.create(
        {
          model: PRIMARY_TEXT_MODEL,
          input: `Pesquise na internet informações atuais, precisas e voltadas ao mercado brasileiro para responder de forma objetiva e fundamentada: ${query}`,
          tools: [{ type: "google_search" }],
          generation_config: { thinking_level: "low" },
          store: false,
        } as any,
        { maxRetries: 0 } as any
      );
      googleSearchBlockedUntil.delete(bundle.key);
      break;
    } catch (err: any) {
      const info = classifyGeminiError(err);
      if (info.isQuota || info.isBillingOrCredits || info.isAuth) {
        googleSearchBlockedUntil.set(bundle.key, Date.now() + GOOGLE_SEARCH_COOLDOWN_MS);
        console.warn(
          `[Skywalker WebSearch] google_search indisponível na chave ${bundle.label} (status=${info.status || "err"}); operando sem crash no plano gratuito.`
        );
        continue;
      }
      console.warn("[Skywalker WebSearch Warning]:", err?.message || err);
    }
  }

  if (!interaction) {
    return {
      resumo:
        "A pesquisa ao vivo no Google (google_search) não está liberada no plano gratuito da chave API atual. Responda usando os dados reais do Eletroflow e seu conhecimento geral, informando de forma curta que valores externos de mercado podem variar.",
      fontes: [],
    };
  }

  const fontes: WebSourceCitation[] = [];
  const seen = new Set<string>();
  for (const step of interaction.steps ?? []) {
    if (step.type === "model_output") {
      for (const block of step.content ?? []) {
        if (block.type === "text") {
          for (const ann of block.annotations ?? []) {
            if (ann.type === "url_citation" && ann.url && !seen.has(ann.url)) {
              seen.add(ann.url);
              fontes.push({
                url: ann.url,
                title: ann.title || ann.url,
              });
            }
          }
        }
      }
    }
  }

  return {
    resumo: interaction.output_text || "Pesquisa concluída sem texto retornado.",
    fontes,
  };
}

export async function executeServerReadTool(
  name: string,
  args: Record<string, any>,
  data: AppDataSnapshot
): Promise<{ result: any; webSources?: WebSourceCitation[] }> {
  const vehicles = (data.vehicles || []).filter((v) => v && !v.isDeleted);
  const rentals = (data.rentals || []).filter((r) => r && !r.isDeleted);
  const transactions = (data.transactions || []).filter((t) => t && !t.isDeleted);
  const futureExpenses = (data.futureExpenses || []).filter((f) => f && !f.isDeleted);
  const leads = data.interestedLeads || [];

  if (name === "consultar_extrato_transacoes") {
    const {
      startDate,
      endDate,
      type,
      category,
      vehiclePlate,
      search,
      onlyAcquisitions,
      limit,
    } = args || {};

    let matched = [...transactions];
    if (startDate) matched = matched.filter((t) => String(t.date || "") >= String(startDate));
    if (endDate) matched = matched.filter((t) => String(t.date || "") <= String(endDate));
    if (type) matched = matched.filter((t) => t.type === type);
    if (category) {
      const catLow = String(category).toLowerCase();
      matched = matched.filter((t) =>
        String(t.category || "").toLowerCase().includes(catLow)
      );
    }
    if (vehiclePlate) {
      const norm = normalizePlate(vehiclePlate);
      const targetV = vehicles.find((v) => normalizePlate(v.plate) === norm);
      matched = matched.filter(
        (t) =>
          (targetV && t.vehicleId === targetV.id) ||
          normalizePlate(t.description || "").includes(norm)
      );
    }
    if (search) {
      const q = String(search).toLowerCase();
      matched = matched.filter(
        (t) =>
          String(t.description || "").toLowerCase().includes(q) ||
          String(t.category || "").toLowerCase().includes(q)
      );
    }
    if (onlyAcquisitions) {
      matched = matched.filter(
        (t) =>
          isFinancingTransaction(t) || isOccasionalAcquisitionTransaction(t)
      );
    }

    matched.sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
    const maxItems = Math.min(200, Math.max(10, Number(limit) || 60));

    const totalReceitas = matched
      .filter((t) => t.type === "receita")
      .reduce((s, t) => s + Number(t.value || 0), 0);
    const totalDespesas = matched
      .filter((t) => t.type === "despesa")
      .reduce((s, t) => s + Number(t.value || 0), 0);

    return {
      result: {
        totalEncontrados: matched.length,
        exibindo: Math.min(matched.length, maxItems),
        totalReceitas: Number(totalReceitas.toFixed(2)),
        totalDespesas: Number(totalDespesas.toFixed(2)),
        saldoFiltrado: Number((totalReceitas - totalDespesas).toFixed(2)),
        lancamentos: matched.slice(0, maxItems).map((t) => {
          const v = t.vehicleId ? vehicles.find((veh) => veh.id === t.vehicleId) : null;
          return {
            id: t.id,
            data: t.date,
            tipo: t.type,
            valor: t.value,
            categoria: t.category,
            descricao: t.description,
            placa: v?.plate || null,
            classificacao: isOccasionalAcquisitionTransaction(t)
              ? "aquisicao_ocasional"
              : isFinancingTransaction(t)
              ? "financiamento"
              : isMaintenanceTransaction(t)
              ? "manutencao"
              : "operacional",
          };
        }),
      },
    };
  }

  if (name === "consultar_manutencoes_veiculo") {
    const plateOrId = args?.plateOrId ? String(args.plateOrId) : "";
    const targetVehicles = plateOrId
      ? vehicles.filter(
          (v) =>
            v.id === plateOrId ||
            normalizePlate(v.plate) === normalizePlate(plateOrId)
        )
      : vehicles;

    const list = targetVehicles.map((v) => {
      const maintTx = transactions
        .filter(
          (t) =>
            isMaintenanceTransaction(t) &&
            (t.vehicleId === v.id ||
              normalizePlate(t.description || "").includes(normalizePlate(v.plate)))
        )
        .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")));
      const total = maintTx.reduce((s, t) => s + Number(t.value || 0), 0);
      return {
        placa: v.plate,
        modelo: v.brandModel,
        status: v.status,
        kmAtual: v.mileage ?? null,
        dataKm: v.mileageDate ?? null,
        afericoesMensais: v.monthlyMileages || {},
        notasMensais: v.monthlyNotes || {},
        totalManutencao: Number(total.toFixed(2)),
        quantidade: maintTx.length,
        itens: maintTx.map((m) => ({
          data: m.date,
          categoria: m.category,
          descricao: m.description,
          valor: m.value,
        })),
      };
    });

    return { result: { veiculos: list } };
  }

  if (name === "consultar_despesas_futuras") {
    const today = getBrasiliaDateStrServer();
    const onlyPending = args?.onlyPending !== false;
    const nextDays = args?.nextDays ? Number(args.nextDays) : null;
    const categoryFilter = args?.category ? String(args.category).toLowerCase() : "";

    let cutoffDate = "";
    if (nextDays && nextDays > 0) {
      const dt = new Date(`${today}T12:00:00Z`);
      dt.setUTCDate(dt.getUTCDate() + nextDays);
      cutoffDate = dt.toISOString().slice(0, 10);
    }

    const items = futureExpenses
      .filter((fe) =>
        categoryFilter
          ? String(fe.category || "").toLowerCase().includes(categoryFilter)
          : true
      )
      .map((fe) => {
        const inst = (fe.installments || []).filter((i: any) => {
          if (onlyPending && i.status !== "pending") return false;
          if (cutoffDate && String(i.dueDate || "") > cutoffDate) return false;
          return true;
        });
        return {
          id: fe.id,
          descricao: fe.description,
          categoria: fe.category,
          valorParcela: fe.value,
          totalParcelas: fe.installmentsCount,
          diaVencimento: fe.dueDay,
          parcelasFiltradas: inst.map((i: any) => ({
            numero: i.installmentNumber,
            vencimento: i.dueDate,
            status: i.status,
          })),
          totalPendenteFiltrado: Number((inst.length * Number(fe.value || 0)).toFixed(2)),
        };
      })
      .filter((item) => !cutoffDate || item.parcelasFiltradas.length > 0);

    const totalGeral = items.reduce((s, i) => s + i.totalPendenteFiltrado, 0);
    return {
      result: {
        hoje: today,
        janelaDias: nextDays,
        totalComprometidoNoFiltro: Number(totalGeral.toFixed(2)),
        despesas: items,
      },
    };
  }

  if (name === "consultar_contratos_e_leads") {
    const statusFilter = args?.status ? String(args.status) : "all";
    const filteredRentals = rentals
      .filter((r) => (statusFilter === "all" ? true : r.status === statusFilter))
      .map((r) => {
        const v = vehicles.find((veh) => veh.id === r.vehicleId);
        const ds = getRentalDiscountSummary(r);
        return {
          id: r.id,
          placa: v?.plate || "N/A",
          modelo: v?.brandModel || "N/A",
          locatario: r.tenantName,
          telefone: r.phone,
          inicio: r.startDate,
          fim: r.endDate,
          valorSemanalCheio: ds.baseRate,
          valorSemanalEfetivo: ds.effectiveRate,
          descontoFidelidade: ds.hasDiscount
            ? {
                status: ds.state,
                valor: ds.discountAmount,
                inicioVigencia: ds.appliedAt || null,
                suspensoEm: ds.suspendedAt || null,
                retomadaProgramada: ds.resumeDate || null,
                motivo: ds.reason || null,
                historicoCount: Array.isArray(r.discount?.history) ? r.discount.history.length : 0,
              }
            : null,
          caucao: r.depositValue,
          status: r.status,
          diaPagamentoSemana: r.paymentDayOfWeek,
        };
      });

    return {
      result: {
        contratos: filteredRentals,
        interessadosNaFila: leads.map((l: any) => ({
          id: l.id,
          nome: l.name,
          telefone: l.phone,
          documentoAprovado: !!l.docApproved,
          contatos: l.contactCount || 0,
          observacoes: l.notes || "",
        })),
      },
    };
  }

  if (name === "consultar_rentabilidade_negocio") {
    let startDate = args?.startDate ? String(args.startDate) : undefined;
    let endDate = args?.endDate ? String(args.endDate) : undefined;
    if (args?.month && /^\d{4}-\d{2}$/.test(String(args.month))) {
      startDate = `${args.month}-01`;
      endDate = `${args.month}-31`;
    }

    const geral = computeProfitability(data);
    const periodo =
      startDate || endDate ? computeProfitability(data, startDate, endDate) : geral;

    const porVeiculo = vehicles.map((v) => {
      const vTx = transactions.filter((t) => {
        const matchV =
          t.vehicleId === v.id ||
          normalizePlate(t.description || "").includes(normalizePlate(v.plate));
        if (!matchV) return false;
        const d = String(t.date || "");
        if (startDate && d < startDate) return false;
        if (endDate && d > endDate) return false;
        return true;
      });
      const rev = vTx
        .filter((t) => t.type === "receita")
        .reduce((s, t) => s + Number(t.value || 0), 0);
      const maint = vTx
        .filter((t) => isMaintenanceTransaction(t))
        .reduce((s, t) => s + Number(t.value || 0), 0);
      const fin = vTx
        .filter((t) => isFinancingTransaction(t))
        .reduce((s, t) => s + Number(t.value || 0), 0);
      const otherOp = vTx
        .filter(
          (t) =>
            t.type === "despesa" &&
            !isMaintenanceTransaction(t) &&
            !isFinancingTransaction(t) &&
            !isOccasionalAcquisitionTransaction(t)
        )
        .reduce((s, t) => s + Number(t.value || 0), 0);
      const lucroSemFin = rev - maint - otherOp;
      const lucroComFin = rev - maint - otherOp - fin;
      return {
        placa: v.plate,
        modelo: v.brandModel,
        receita: Number(rev.toFixed(2)),
        manutencao: Number(maint.toFixed(2)),
        financiamento: Number(fin.toFixed(2)),
        outrasOp: Number(otherOp.toFixed(2)),
        margemSemFinanciamentoPct:
          rev > 0 ? Number(((lucroSemFin / rev) * 100).toFixed(2)) : 0,
        margemComFinanciamentoPct:
          rev > 0 ? Number(((lucroComFin / rev) * 100).toFixed(2)) : 0,
      };
    });

    return {
      result: {
        periodoFiltro: { inicio: startDate || "geral", fim: endDate || "geral" },
        rentabilidadePeriodo: periodo,
        rentabilidadeGeralNegocio: geral,
        desempenhoPorVeiculo: porVeiculo,
      },
    };
  }

  if (name === "pesquisar_internet") {
    const query = String(args?.consulta || args?.query || "").trim();
    if (!query) {
      return { result: { error: "Consulta de pesquisa vazia." } };
    }
    const { resumo, fontes } = await runWebSearchHelper(query);
    return {
      result: {
        consulta: query,
        resultadoWeb: resumo,
        fontes,
      },
      webSources: fontes,
    };
  }

  return { result: { error: `Ferramenta desconhecida: ${name}` } };
}

// ============================================================================
// TOOL DEFINITIONS — INTERACTIONS API (lowercase JSON Schema types)
// ============================================================================
const INTERACTION_FUNCTION_TOOLS: any[] = [
  // --- Server-Side Read Tools (instant on-demand data lookup) ---
  {
    type: "function",
    name: "consultar_extrato_transacoes",
    description:
      "Consulta detalhada no extrato financeiro do Eletroflow com filtros por período, tipo, categoria, placa, palavra-chave ou apenas aquisições/financiamentos/consórcios.",
    parameters: {
      type: "object",
      properties: {
        startDate: { type: "string", description: "Data inicial YYYY-MM-DD" },
        endDate: { type: "string", description: "Data final YYYY-MM-DD" },
        type: {
          type: "string",
          description: "Filtro opcional: 'receita', 'despesa', 'caucao_recebido', 'caucao_devolvido'",
        },
        category: { type: "string", description: "Categoria parcial ou exata" },
        vehiclePlate: { type: "string", description: "Placa do veículo" },
        search: { type: "string", description: "Texto para buscar na descrição" },
        onlyAcquisitions: {
          type: "boolean",
          description: "Se true, retorna apenas financiamentos, consórcios, fretes e compras de veículos",
        },
        limit: { type: "integer", description: "Máximo de lançamentos (padrão 60, máx 200)" },
      },
    },
  },
  {
    type: "function",
    name: "consultar_manutencoes_veiculo",
    description:
      "Consulta o histórico completo de manutenções, oficinas, peças e aferições mensais de quilometragem de um veículo ou de toda a frota.",
    parameters: {
      type: "object",
      properties: {
        plateOrId: {
          type: "string",
          description: "Placa ou ID do veículo (omita para listar toda a frota)",
        },
      },
    },
  },
  {
    type: "function",
    name: "consultar_despesas_futuras",
    description:
      "Consulta a agenda completa de despesas futuras, financiamentos, consórcios, seguros e IPVA (pendentes ou próximos N dias).",
    parameters: {
      type: "object",
      properties: {
        onlyPending: { type: "boolean", description: "Somente parcelas pendentes (padrão true)" },
        nextDays: { type: "integer", description: "Filtrar vencimentos nos próximos N dias (ex: 30)" },
        category: { type: "string", description: "Filtrar por categoria (ex: Financiamento)" },
      },
    },
  },
  {
    type: "function",
    name: "consultar_contratos_e_leads",
    description:
      "Consulta lista detalhada de contratos de locação (ativos ou encerrados) e a fila de espera de motoristas interessados.",
    parameters: {
      type: "object",
      properties: {
        status: {
          type: "string",
          description: "'active', 'terminated' ou 'all' (padrão 'all')",
        },
      },
    },
  },
  {
    type: "function",
    name: "consultar_rentabilidade_negocio",
    description:
      "Calcula a rentabilidade líquida real do negócio (geral e por período/mês, com e sem financiamentos, excluindo saques ocasionais de aquisição) e margem por veículo.",
    parameters: {
      type: "object",
      properties: {
        month: { type: "string", description: "Mês específico YYYY-MM (opcional)" },
        startDate: { type: "string", description: "Data inicial YYYY-MM-DD (opcional)" },
        endDate: { type: "string", description: "Data final YYYY-MM-DD (opcional)" },
      },
    },
  },
  // --- Client-Side Action / Mutation Tools ---
  {
    type: "function",
    name: "add_transaction",
    description:
      "Lança uma nova receita, despesa ou caução no extrato financeiro da Eletroflow. Use categoria 'Financiamento' para parcelas de aquisição e 'Manutenção' para reparos e oficinas.",
    parameters: {
      type: "object",
      properties: {
        type: {
          type: "string",
          description: "Tipo: 'receita', 'despesa', 'caucao_recebido' ou 'caucao_devolvido'",
        },
        value: { type: "number", description: "Valor em Reais (ex: 550.00)" },
        category: {
          type: "string",
          description:
            "Categoria: 'Aluguel Semanal', 'Financiamento', 'Manutenção', 'Combustível', 'Seguro', 'IPVA', 'Retenção', 'Outros'",
        },
        description: { type: "string", description: "Descrição da movimentação" },
        date: { type: "string", description: "Data YYYY-MM-DD (se omitido, hoje)" },
        vehiclePlateOrId: { type: "string", description: "Placa ou ID do carro se relacionado" },
      },
      required: ["type", "value", "category", "description"],
    },
  },
  {
    type: "function",
    name: "delete_transaction",
    description: "Exclui um lançamento do extrato financeiro pelo ID ou descrição aproximada.",
    parameters: {
      type: "object",
      properties: {
        transactionId: { type: "string", description: "ID da transação" },
        description: { type: "string", description: "Descrição aproximada" },
      },
      required: ["transactionId"],
    },
  },
  {
    type: "function",
    name: "update_vehicle_status",
    description: "Atualiza o status operacional de um veículo da frota.",
    parameters: {
      type: "object",
      properties: {
        plateOrId: { type: "string", description: "Placa ou ID do veículo" },
        newStatus: {
          type: "string",
          description: "Novo status: 'available', 'rented' ou 'maintenance'",
        },
      },
      required: ["plateOrId", "newStatus"],
    },
  },
  {
    type: "function",
    name: "update_vehicle_mileage",
    description:
      "Atualiza ou afere a quilometragem (km) de um veículo da frota, podendo registrar observações de vistoria ou odômetro extraído de fotos do painel.",
    parameters: {
      type: "object",
      properties: {
        plateOrId: { type: "string", description: "Placa ou ID do veículo (ex: TYU-0E16)" },
        mileage: { type: "number", description: "Quilometragem aferida (km atual)" },
        notes: { type: "string", description: "Observação da aferição (opcional)" },
      },
      required: ["plateOrId", "mileage"],
    },
  },
  {
    type: "function",
    name: "update_vehicle_details",
    description:
      "Atualiza valores ou dados cadastrais de um veículo real da frota no Eletroflow (valor do aluguel semanal, valor da caução, modelo/marca ou quilometragem). Use APENAS quando o usuário pedir para alterar o cadastro real no sistema.",
    parameters: {
      type: "object",
      properties: {
        plateOrId: { type: "string", description: "Placa ou ID do veículo (ex: TYU-0E16)" },
        weeklyRate: { type: "number", description: "Novo valor do aluguel semanal em R$ (opcional)" },
        depositValue: { type: "number", description: "Novo valor da caução em R$ (opcional)" },
        mileage: { type: "number", description: "Nova quilometragem em km (opcional)" },
        brandModel: { type: "string", description: "Novo nome de marca/modelo (opcional)" },
      },
      required: ["plateOrId"],
    },
  },
  {
    type: "function",
    name: "add_vehicle",
    description: "Cadastra um novo veículo na frota da Eletroflow.",
    parameters: {
      type: "object",
      properties: {
        brandModel: { type: "string", description: "Marca e Modelo (ex: BYD Dolphin Mini)" },
        plate: { type: "string", description: "Placa do veículo" },
        weeklyRate: { type: "number", description: "Valor do aluguel semanal em R$" },
        depositValue: { type: "number", description: "Valor do caução em R$" },
        status: { type: "string", description: "'available', 'rented' ou 'maintenance'" },
        mileage: { type: "number", description: "Quilometragem atual" },
      },
      required: ["brandModel", "plate", "weeklyRate", "depositValue"],
    },
  },
  {
    type: "function",
    name: "add_future_expense",
    description: "Programa uma despesa futura fixa ou parcelada.",
    parameters: {
      type: "object",
      properties: {
        description: { type: "string", description: "Descrição da despesa" },
        category: { type: "string", description: "Categoria da despesa" },
        value: { type: "number", description: "Valor por parcela em R$" },
        installmentsCount: { type: "number", description: "Quantidade de parcelas" },
        startDate: { type: "string", description: "Data da 1ª parcela YYYY-MM-DD" },
        dueDay: { type: "number", description: "Dia do vencimento no mês (1-31)" },
        vehiclePlateOrId: { type: "string", description: "Placa ou ID do veículo (opcional)" },
      },
      required: ["description", "category", "value", "installmentsCount"],
    },
  },
  {
    type: "function",
    name: "start_rental",
    description: "Cria um novo contrato de locação para um veículo da frota.",
    parameters: {
      type: "object",
      properties: {
        vehiclePlateOrId: { type: "string", description: "Placa ou ID do veículo" },
        tenantName: { type: "string", description: "Nome completo do locatário" },
        phone: { type: "string", description: "Telefone de contato" },
        startDate: { type: "string", description: "Data de início YYYY-MM-DD" },
        weeklyRate: { type: "number", description: "Valor semanal em R$" },
        depositValue: { type: "number", description: "Valor da caução em R$" },
        paymentDayOfWeek: {
          type: "number",
          description: "Dia de vencimento (0=Dom..6=Sáb)",
        },
      },
      required: ["vehiclePlateOrId", "tenantName", "weeklyRate", "depositValue"],
    },
  },
  {
    type: "function",
    name: "terminate_rental",
    description: "Encerra um contrato de locação ativo.",
    parameters: {
      type: "object",
      properties: {
        contractIdOrPlate: { type: "string", description: "ID do contrato ou placa do carro" },
        endDate: { type: "string", description: "Data de término YYYY-MM-DD" },
      },
      required: ["contractIdOrPlate"],
    },
  },
  {
    type: "function",
    name: "add_interested_lead",
    description: "Cadastra um interessado na fila de espera de locação.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "Nome do interessado" },
        phone: { type: "string", description: "Telefone de contato" },
        notes: { type: "string", description: "Observações adicionais" },
      },
      required: ["name", "phone"],
    },
  },
  {
    type: "function",
    name: "navigate_to_tab",
    description: "Navega o usuário para uma aba da plataforma.",
    parameters: {
      type: "object",
      properties: {
        tab: {
          type: "string",
          description: "'dashboard', 'financials', 'transactions', 'vehicles', 'rentals', 'users'",
        },
      },
      required: ["tab"],
    },
  },
  {
    type: "function",
    name: "generate_downloadable_report",
    description:
      "Emite um relatório corporativo em PDF, CSV, TXT ou JSON para download imediato pelo usuário.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "Título principal do relatório" },
        format: { type: "string", description: "'pdf', 'csv', 'txt' ou 'json'" },
        filename: { type: "string", description: "Nome base do arquivo sem extensão" },
        summary: { type: "string", description: "Resumo executivo com indicadores" },
        headers: {
          type: "array",
          items: { type: "string" },
          description: "Cabeçalhos da tabela principal",
        },
        rows: {
          type: "array",
          items: { type: "array", items: { type: "string" } },
          description: "Linhas de dados da tabela principal",
        },
      },
      required: ["title", "format", "summary"],
    },
  },
];

const INTERACTION_WEB_SEARCH_TOOL: any = {
  type: "function",
  name: "pesquisar_internet",
  description:
    "Pesquisa informações atualizadas na internet (Tabela FIPE, preços de veículos no Brasil, autonomia, seguro, taxas, mercado, notícias). Use APENAS quando a pergunta exigir dados externos que não existem no banco de dados interno do Eletroflow.",
  parameters: {
    type: "object",
    properties: {
      consulta: {
        type: "string",
        description: "Termo objetivo de pesquisa na web em Português",
      },
    },
    required: ["consulta"],
  },
};

function buildTextSystemInstruction(
  executiveSnapshotJson: string,
  webSearchEnabled: boolean,
  deepMode: boolean = false
): string {
  return `Você é o Skywalker, o Gestor Executivo de Inteligência Artificial da Eletroflow (gestão de frota, locação de veículos elétricos/híbridos/convencionais e finanças).
Saudação inicial: "Skywalker ao seu comando! Pronto para trabalhar!"

HIERARQUIA DE DADOS E PESQUISA NA INTERNET:
1. PRIORIDADE ABSOLUTA AOS DADOS DO APP (RESPOSTA DIRETA EM 1 TURNO): O retrato executivo abaixo JÁ CONTÉM caixa, cauções, resumo dos últimos 6 meses, frota completa, contratos ativos, despesas futuras com as próximas 6 parcelas de cada conta, últimas 40 transações e últimas 15 manutenções. Responda DIRETAMENTE usando esses dados sempre que eles já forem suficientes (sem chamar ferramentas de leitura à toa). Só invoque consultar_extrato_transacoes, consultar_manutencoes_veiculo, consultar_despesas_futuras, consultar_contratos_e_leads ou consultar_rentabilidade_negocio se o usuário pedir registros mais antigos ou detalhes que não estejam no retrato executivo. NUNCA invente números internos.
2. PESQUISA NA INTERNET (${webSearchEnabled ? "ATIVADA EM MODO INTELIGENTE" : "DESATIVADA PELO USUÁRIO"}):
${
  webSearchEnabled
    ? `   - Você tem acesso à ferramenta 'pesquisar_internet' e leitura de links (url_context).
   - Para perguntas 100% internas (ex: saldo, extratos, contratos, oficinas, simulações de fluxo de caixa, tabelas e ajustes de números), use APENAS os dados do app e o histórico da conversa para responder com precisão e velocidade, sem chamar 'pesquisar_internet'.
   - Para perguntas híbridas ou externas que o banco de dados não possui (ex: Tabela FIPE, preços atualizados de veículos no Brasil, autonomia, consumo, seguro, taxas de juros, notícias ou links), PRIMEIRO consulte os dados da Eletroflow nas ferramentas internas e DEPOIS chame 'pesquisar_internet' para cruzar o mercado real com a capacidade financeira da empresa.`
    : `   - A pesquisa externa na web está desativada neste turno. Responda exclusivamente com os dados internos do Eletroflow e o histórico da conversa.`
}

PRECISÃO EM TABELAS, CÁLCULOS E ATUALIZAÇÃO DE NÚMEROS (CRÍTICO):
- TABELAS MARKDOWN IMPECÁVEIS: Sempre que o usuário pedir uma tabela, comparativo, projeção, extrato ou resumo estruturado, use Markdown padrão válido:
  | Coluna 1 | Coluna 2 | Coluna 3 |
  | :--- | ---: | ---: |
  | Dado 1 | +R$ 1.300,00 | -R$ 250,00 |
  * Mantenha todas as linhas com o mesmo número de colunas, comece e termine cada linha com "|", e NUNCA use "---" como texto dentro de células de dados (use "—" ou "R$ 0,00").
- EDIÇÃO E ATUALIZAÇÃO DE TABELAS / NÚMEROS DA CONVERSA:
  * Quando o usuário pedir para atualizar, corrigir, trocar, adicionar ou remover números, linhas, colunas ou premissas de uma tabela ou cálculo feito anteriormente na conversa (ex: "atualize o valor para 1500", "mude o seguro para 280", "troque a coluna X", "refaça a tabela considerando Y"):
    1) Leia integralmente a última tabela e todas as premissas já definidas nas mensagens anteriores da conversa.
    2) Preserve TODAS as linhas, colunas e regras que o usuário NÃO pediu para alterar.
    3) Aplique EXATAMENTE a alteração solicitada pelo usuário.
    4) RECALCULE passo a passo cada subtotal, saldo do mês, saldo acumulado e total geral, verificando rigorosamente toda a aritmética (somas, subtrações, multiplicações e contagens reais de dias da semana no calendário do ano/mês solicitado).
    5) Entregue a tabela completa já atualizada pronta para leitura e cópia.
- DISTINÇÃO ENTRE SIMULAÇÃO NO CHAT vs. ALTERAÇÃO REAL NO SISTEMA:
  * Se o usuário estiver simulando cenários, montando projeções ou pedindo para "atualizar os números na tabela", NÃO invoque ferramentas de gravação no banco de dados (add_transaction, update_vehicle_details, etc.). Apenas atualize os cálculos e a tabela na resposta.
  * Invoque ferramentas de escrita no Eletroflow (add_transaction, delete_transaction, update_vehicle_mileage, update_vehicle_details, update_vehicle_status, add_future_expense, etc.) SOMENTE quando o usuário pedir explicitamente para alterar, lançar, cadastrar ou remover um dado real no aplicativo.

FORMATAÇÃO EXECUTIVA OBRIGATÓRIA:
- PADRÃO DE SINAIS E CORES:
  * Receitas / Entradas / Superávit / Lucros: use sinal de mais (+) com Reais (ex: +R$ 1.300,00).
  * Despesas / Saídas / Financiamentos / Manutenção / Déficit: use sinal de menos (-) com Reais (ex: -R$ 1.655,74).
- PLACAS DE VEÍCULOS: NUNCA coloque sinal de menos antes de placas e NUNCA as formate como números negativos. Escreva normalmente (ex: TYU-0E16, ABC-1234).
- ANEXOS E ÁUDIOS: Analise integralmente imagens, odômetros (invoque update_vehicle_mileage quando aplicável), notas fiscais/comprovantes (invoque add_transaction quando pedido), PDFs, CSVs e áudios gravados.
- RELATÓRIOS PARA DOWNLOAD: Apenas quando o usuário pedir para gerar/emitir/baixar PDF, CSV, TXT ou JSON, invoque generate_downloadable_report além de apresentar a resposta formatada.
- DIRETO AO PONTO: Seja objetivo, claro, sem enrolação e com 100% de rigor matemático.${
    deepMode
      ? "\n- MODO ANÁLISE PROFUNDA ATIVO: Faça auditoria detalhada, confira cada parcela futura, contrato ativo e conta aritmética duas vezes antes de apresentar a conclusão final."
      : ""
  }

RETRATO EXECUTIVO ATUAL DO ELETROFLOW (JSON COMPACTO — USE AS FERRAMENTAS DE CONSULTA PARA DETALHES HISTÓRICOS):
${executiveSnapshotJson}`;
}

function extractCitationsFromSteps(steps: any[]): WebSourceCitation[] {
  const sources: WebSourceCitation[] = [];
  const seen = new Set<string>();
  for (const step of steps || []) {
    if (step?.type === "model_output") {
      for (const block of step.content || []) {
        if (block?.type === "text") {
          for (const ann of block.annotations || []) {
            if (ann?.type === "url_citation" && ann.url && !seen.has(ann.url)) {
              seen.add(ann.url);
              sources.push({
                url: ann.url,
                title: ann.title || ann.url,
              });
            }
          }
        }
      }
    }
  }
  return sources;
}

function buildMultimodalUserBlocks(
  message: string,
  attachments: any[] | undefined
): any[] {
  const blocks: any[] = [];
  if (Array.isArray(attachments)) {
    for (const att of attachments) {
      if (!att || !att.data) continue;
      let rawBase64 = String(att.data);
      if (rawBase64.includes("base64,")) {
        rawBase64 = rawBase64.split("base64,")[1];
      }
      const mime = String(att.mimeType || "application/octet-stream").toLowerCase();
      const name = String(att.name || "arquivo");

      if (mime.startsWith("image/")) {
        blocks.push({ type: "image", mime_type: mime, data: rawBase64 });
      } else if (mime.startsWith("audio/")) {
        blocks.push({ type: "audio", mime_type: mime, data: rawBase64 });
      } else if (mime === "application/pdf") {
        blocks.push({ type: "document", mime_type: mime, data: rawBase64 });
      } else if (
        mime.startsWith("text/") ||
        mime === "application/json" ||
        /\.(csv|txt|json|md|log)$/i.test(name)
      ) {
        try {
          const decoded = Buffer.from(rawBase64, "base64").toString("utf-8");
          blocks.push({
            type: "text",
            text: `[Conteúdo do arquivo anexado "${name}"]:\n${decoded.slice(0, 60000)}`,
          });
        } catch {
          blocks.push({ type: "document", mime_type: "text/plain", data: rawBase64 });
        }
      } else {
        blocks.push({ type: "document", mime_type: mime, data: rawBase64 });
      }
    }
  }
  blocks.push({
    type: "text",
    text: message || "Analise as informações e os arquivos enviados.",
  });
  return blocks;
}

// ============================================================================
// STREAMING SSE TEXT CHAT HANDLER (Interactions API + Tools + Google Search)
// ============================================================================
export async function handleSkywalkerChatStream(
  req: Request,
  res: Response,
  getServerCache: () => any
) {
  const wantsStream =
    req.headers.accept?.includes("text/event-stream") || req.body?.stream === true;

  const sendSse = (event: string, payload: any) => {
    if (res.writableEnded) return;
    res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
  };

  try {
    const {
      message,
      history,
      liveData,
      context,
      attachments,
      mode = "fast",
      webSearchEnabled = true,
    } = req.body || {};

    if ((!message || typeof message !== "string") && (!attachments || !attachments.length)) {
      return res.status(400).json({ error: "Mensagem ou anexo é obrigatório." });
    }

    if (resolveApiKeyPool().length === 0) {
      const noKeyMsg =
        "Chave da API do Gemini não detectada no ambiente. Verifique GEMINI_API_KEY nas configurações de Secrets.";
      if (wantsStream) {
        res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
        res.setHeader("Cache-Control", "no-cache, no-transform");
        res.setHeader("Connection", "keep-alive");
        sendSse("delta", { text: noKeyMsg });
        sendSse("done", { reply: noKeyMsg, functionCalls: [], sources: [] });
        return res.end();
      }
      return res.json({ reply: noKeyMsg, functionCalls: [], sources: [] });
    }

    if (wantsStream) {
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      res.flushHeaders?.();
    }

    let clientAborted = false;
    res.on("close", () => {
      if (!res.writableEnded) {
        clientAborted = true;
      }
    });

    const appData = mergeAppData(liveData || context, getServerCache());
    const executiveSnapshot = buildExecutiveContext(appData);
    const systemInstruction = buildTextSystemInstruction(
      executiveSnapshot,
      webSearchEnabled !== false,
      mode === "deep"
    );

    // Route web search via on-demand 'pesquisar_internet' function tool instead of attaching
    // raw { type: "google_search" } unconditionally, so Free Tier keys never hit 429 on internal queries.
    const tools: any[] = [...INTERACTION_FUNCTION_TOOLS];
    if (webSearchEnabled !== false) {
      tools.push(INTERACTION_WEB_SEARCH_TOOL);
      tools.push({ type: "url_context" });
    }

    const responseMode: "fast" | "deep" = mode === "deep" ? "deep" : "fast";

    // Build clean alternating stateless conversation input (up to last 14 turns, up to 10k chars per turn)
    const conversationInput: any[] = [];
    if (Array.isArray(history)) {
      const normalizedTurns: Array<{ role: "user" | "model"; text: string }> = [];
      for (const item of history.slice(-14)) {
        const txt = typeof item?.text === "string" ? item.text.trim() : "";
        if (!txt) continue;
        if (
          item.role === "model" &&
          (txt === "Skywalker ao seu comando! Pronto para trabalhar!" ||
            txt.startsWith("Não recebi texto de resposta nesta tentativa") ||
            txt.startsWith("O Skywalker encontrou uma instabilidade") ||
            txt.startsWith("A chave da API Gemini"))
        ) {
          continue;
        }
        const role: "user" | "model" = item.role === "user" ? "user" : "model";
        if (normalizedTurns.length === 0 && role === "model") continue;
        const prev = normalizedTurns[normalizedTurns.length - 1];
        if (prev && prev.role === role) {
          prev.text = `${prev.text}\n\n${txt}`.slice(-10000);
        } else {
          normalizedTurns.push({ role, text: txt.slice(0, 10000) });
        }
      }
      while (
        normalizedTurns.length > 0 &&
        normalizedTurns[normalizedTurns.length - 1].role === "user"
      ) {
        normalizedTurns.pop();
      }
      for (const turn of normalizedTurns) {
        conversationInput.push({
          type: turn.role === "user" ? "user_input" : "model_output",
          content: [{ type: "text", text: turn.text }],
        });
      }
    }

    const currentUserBlocks = buildMultimodalUserBlocks(
      typeof message === "string" ? message : "",
      attachments
    );
    conversationInput.push({
      type: "user_input",
      content: currentUserBlocks,
    });

    let accumulatedText = "";
    const allClientFunctionCalls: Array<{ name: string; args: any }> = [];
    const allSourcesMap = new Map<string, WebSourceCitation>();
    const executedToolTranscript: Array<{ name: string; result: any }> = [];
    let previousInteractionId: string | undefined = undefined;
    let currentInput: any = conversationInput;

    // Silent SSE flush + periodic keepalive ping every 6s so proxies/mobile browsers never drop idle streams
    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    if (wantsStream && !res.writableEnded) {
      res.write(": connected\n\n");
      heartbeatTimer = setInterval(() => {
        if (!res.writableEnded && !clientAborted) {
          try {
            res.write(": ping\n\n");
          } catch {}
        }
      }, 6000);
    }

    try {
      // Up to 4 multi-step tool hops (enriched snapshot handles 95% of questions in hop 0!)
      const MAX_HOPS = 4;
      let activeBundle: GeminiClientBundle | null = null;
      let activeModel = PRIMARY_TEXT_MODEL;

      for (let hop = 0; hop < MAX_HOPS; hop++) {
        if (clientAborted) break;

        const isFinalSynthesisHop = hop === MAX_HOPS - 1;
        const requestParams: any = {
          model: activeModel,
          input: currentInput,
          system_instruction: systemInstruction,
          generation_config: {
            thinking_level: getEffectiveThinkingLevel(activeModel, responseMode),
          },
          stream: true,
        };
        if (!isFinalSynthesisHop) {
          requestParams.tools = tools;
        }
        if (previousInteractionId) {
          requestParams.previous_interaction_id = previousInteractionId;
        }

        let stream: any;
        try {
          if (!activeBundle || !previousInteractionId) {
            const exec = await executeWithKeyFailover((bundle) =>
              createInteractionWithModelFallback(bundle, requestParams, responseMode, HOP_TIMEOUT_MS)
            );
            activeBundle = exec.bundle;
            activeModel = exec.result.modelUsed;
            stream = exec.result.response;
          } else {
            stream = await activeBundle.ai.interactions.create(
              requestParams,
              createTimeoutOpts(22_000) as any
            );
          }
        } catch (hopErr: any) {
          // If a continuation hop (hop > 0) failed due to 429/503/timeout on previous_interaction_id,
          // recover seamlessly with a fresh stateless synthesis call using the tool results we already have!
          const info = classifyGeminiError(hopErr);
          if (
            hop > 0 &&
            executedToolTranscript.length > 0 &&
            (info.isQuota || info.isCapacity || info.isTimeout) &&
            !info.isBillingOrCredits &&
            !info.isAuth
          ) {
            console.warn(
              `[Skywalker Hop Recovery] Hop ${hop} falhou (${info.status || hopErr?.name}); executando síntese stateless limpa.`
            );
            const toolDump = executedToolTranscript
              .map((t) => `[${t.name}]: ${JSON.stringify(t.result).slice(0, 4500)}`)
              .join("\n\n");
            const recoveryInput = [
              ...conversationInput,
              {
                type: "user_input",
                content: [
                  {
                    type: "text",
                    text: `DADOS CONSULTADOS NAS FERRAMENTAS INTERNAS PARA ESTA PERGUNTA:\n${toolDump}\n\nCom base nesses dados e no retrato executivo, entregue agora a resposta final completa e organizada.`,
                  },
                ],
              },
            ];
            const recoveryExec = await executeWithKeyFailover((bundle) =>
              createInteractionWithModelFallback(
                bundle,
                {
                  model: FALLBACK_TEXT_MODEL,
                  input: recoveryInput,
                  system_instruction: systemInstruction,
                  generation_config: { thinking_level: "minimal" },
                  stream: true,
                  store: false,
                },
                "fast",
                22_000
              )
            );
            stream = recoveryExec.result.response;
            // After recovery synthesis, no further tool hops
            previousInteractionId = undefined;
          } else {
            throw hopErr;
          }
        }

        let completedInteraction: any = null;
        let hopInteractionId = "";
        let hopHasStreamedText = false;
        let streamErrorMsg = "";

        // Reconstruct function_call steps, arguments_delta chunks, and url_citation annotations live.
        const streamedSteps = new Map<
          number,
          {
            type: string;
            id?: string;
            name?: string;
            rawArgsJson: string;
            initialArgs?: Record<string, any>;
          }
        >();

        for await (const event of stream) {
          if (clientAborted) break;

          if (event.event_type === "interaction.created" && event.interaction?.id) {
            hopInteractionId = event.interaction.id;
          } else if (event.event_type === "interaction.status_update" && event.interaction_id) {
            hopInteractionId = event.interaction_id;
          } else if (event.event_type === "error" || event.event_type === "interaction.failed") {
            streamErrorMsg =
              event.error?.message ||
              event.interaction?.error?.message ||
              "Erro interno durante o streaming do modelo.";
          } else if (event.event_type === "step.start") {
            const step = event.step || {};
            const stepType = step.type;
            const idx = typeof event.index === "number" ? event.index : streamedSteps.size;
            streamedSteps.set(idx, {
              type: stepType || "",
              id: step.id,
              name: step.name,
              rawArgsJson: "",
              initialArgs:
                step.arguments && typeof step.arguments === "object"
                  ? step.arguments
                  : undefined,
            });
          } else if (event.event_type === "step.delta") {
            const delta = event.delta || {};
            const idx = typeof event.index === "number" ? event.index : -1;

            if (delta.type === "text" && delta.text) {
              hopHasStreamedText = true;
              accumulatedText += delta.text;
              if (wantsStream) {
                sendSse("delta", { text: delta.text });
              }
            }

            if (Array.isArray(delta.annotations)) {
              for (const ann of delta.annotations) {
                if (ann?.type === "url_citation" && ann.url && !allSourcesMap.has(ann.url)) {
                  allSourcesMap.set(ann.url, {
                    url: ann.url,
                    title: ann.title || ann.url,
                  });
                }
              }
            }

            if (delta.type === "arguments_delta" && typeof delta.arguments === "string") {
              const existing = streamedSteps.get(idx);
              if (existing) {
                existing.rawArgsJson += delta.arguments;
              }
            } else if (delta.type === "function_call") {
              const existing = streamedSteps.get(idx);
              if (existing) {
                if (delta.id) existing.id = delta.id;
                if (delta.name) existing.name = delta.name;
                if (typeof delta.arguments === "string") {
                  existing.rawArgsJson += delta.arguments;
                } else if (delta.arguments && typeof delta.arguments === "object") {
                  existing.initialArgs = delta.arguments;
                }
              }
            }
          } else if (event.event_type === "interaction.completed") {
            completedInteraction = event.interaction;
            if (event.interaction?.id) {
              hopInteractionId = event.interaction.id;
            }
            if (event.interaction?.status === "failed") {
              streamErrorMsg =
                event.interaction?.error?.message || "A interação falhou no servidor de IA.";
            }
          }
        }

        if (clientAborted) break;

        if (streamErrorMsg && !accumulatedText.trim()) {
          throw new Error(streamErrorMsg);
        }

        const completedSteps: any[] = Array.isArray(completedInteraction?.steps)
          ? completedInteraction.steps
          : [];

        for (const src of extractCitationsFromSteps(completedSteps)) {
          if (!allSourcesMap.has(src.url)) {
            allSourcesMap.set(src.url, src);
          }
        }

        if (!hopHasStreamedText && completedInteraction?.output_text) {
          accumulatedText += completedInteraction.output_text;
          if (wantsStream) {
            sendSse("delta", { text: completedInteraction.output_text });
          }
        }

        const functionCallsById = new Map<
          string,
          { id: string; name: string; arguments: Record<string, any> }
        >();

        for (const [, entry] of streamedSteps.entries()) {
          if (entry.type === "function_call" && entry.name) {
            let parsedArgs: Record<string, any> = entry.initialArgs || {};
            if (entry.rawArgsJson.trim()) {
              try {
                const p = JSON.parse(entry.rawArgsJson);
                if (p && typeof p === "object") parsedArgs = p;
              } catch {}
            }
            const callId =
              entry.id || `call_${hop}_${functionCallsById.size}_${Date.now()}`;
            functionCallsById.set(callId, {
              id: callId,
              name: entry.name,
              arguments: parsedArgs,
            });
          }
        }

        for (const s of completedSteps) {
          if (s?.type === "function_call" && s.name) {
            const callId =
              s.id || `call_${hop}_${functionCallsById.size}_${Date.now()}`;
            if (!functionCallsById.has(callId)) {
              functionCallsById.set(callId, {
                id: callId,
                name: s.name,
                arguments:
                  s.arguments && typeof s.arguments === "object" ? s.arguments : {},
              });
            }
          }
        }

        const functionCalls = Array.from(functionCallsById.values());
        if (functionCalls.length === 0) {
          break;
        }

        const serverCalls = functionCalls.filter((fc) =>
          SERVER_READ_TOOL_NAMES.has(fc.name)
        );
        const clientCalls = functionCalls.filter(
          (fc) => !SERVER_READ_TOOL_NAMES.has(fc.name)
        );

        for (const cc of clientCalls) {
          allClientFunctionCalls.push({
            name: cc.name,
            args: cc.arguments || {},
          });
        }

        if (serverCalls.length > 0 && hopInteractionId) {
          const resultSteps: any[] = [];

          for (const sc of serverCalls) {
            const exec = await executeServerReadTool(sc.name, sc.arguments || {}, appData);
            executedToolTranscript.push({ name: sc.name, result: exec.result });
            if (exec.webSources) {
              for (const src of exec.webSources) {
                if (!allSourcesMap.has(src.url)) allSourcesMap.set(src.url, src);
              }
            }
            resultSteps.push({
              type: "function_result",
              call_id: sc.id,
              name: sc.name,
              result: JSON.stringify(exec.result),
            });
          }

          for (const cc of clientCalls) {
            resultSteps.push({
              type: "function_result",
              call_id: cc.id,
              name: cc.name,
              result: JSON.stringify({
                status: "scheduled_in_client",
                message: "Ação registrada para execução imediata no aplicativo.",
              }),
            });
          }

          previousInteractionId = hopInteractionId;
          currentInput = resultSteps;
          continue;
        }

        if (clientCalls.length > 0 && !accumulatedText.trim() && hopInteractionId) {
          const ackSteps = clientCalls.map((cc) => ({
            type: "function_result",
            call_id: cc.id,
            name: cc.name,
            result: JSON.stringify({
              status: "executed_successfully",
              applied: cc.arguments || {},
            }),
          }));
          previousInteractionId = hopInteractionId;
          currentInput = ackSteps;
          continue;
        }

        break;
      }

      // Automatic safety net: if the streaming loop ended with empty text and no client actions
      // (e.g. model returned thought-only or truncated empty stream on Free Tier), run one clean
      // stateless non-streaming call on gemini-3.5-flash-lite so the user ALWAYS gets a real answer!
      if (!clientAborted && !accumulatedText.trim() && allClientFunctionCalls.length === 0) {
        console.warn("[Skywalker Empty-Stream Fallback] Stream terminou sem texto; executando resposta direta stateless.");
        try {
          const fallbackInput =
            executedToolTranscript.length > 0
              ? [
                  ...conversationInput,
                  {
                    type: "user_input",
                    content: [
                      {
                        type: "text",
                        text: `DADOS CONSULTADOS:\n${executedToolTranscript
                          .map((t) => `[${t.name}]: ${JSON.stringify(t.result).slice(0, 3500)}`)
                          .join("\n")}\n\nResponda agora de forma direta e completa.`,
                      },
                    ],
                  },
                ]
              : conversationInput;

          const directExec = await executeWithKeyFailover((bundle) =>
            createInteractionWithModelFallback(
              bundle,
              {
                model: FALLBACK_TEXT_MODEL,
                input: fallbackInput,
                system_instruction: systemInstruction,
                generation_config: { thinking_level: "minimal" },
                stream: false,
                store: false,
              },
              "fast",
              20_000
            )
          );
          const directText = String(directExec.result.response?.output_text || "").trim();
          if (directText) {
            accumulatedText = directText;
            if (wantsStream) {
              sendSse("delta", { text: directText });
            }
          }
        } catch (fallbackErr) {
          console.warn("[Skywalker Empty-Stream Fallback Failed]:", fallbackErr);
        }
      }
    } finally {
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
    }

    const finalSources = Array.from(allSourcesMap.values());
    const finalReply =
      accumulatedText.trim() ||
      (allClientFunctionCalls.length > 0
        ? "Comando processado com sucesso pelo Skywalker."
        : "Os servidores de IA retornaram uma resposta vazia nesta tentativa. Envie sua mensagem novamente.");

    if (wantsStream) {
      if (finalSources.length > 0) {
        sendSse("sources", { sources: finalSources });
      }
      if (allClientFunctionCalls.length > 0) {
        sendSse("actions", { functionCalls: allClientFunctionCalls });
      }
      sendSse("done", {
        reply: finalReply,
        functionCalls: allClientFunctionCalls,
        sources: finalSources,
      });
      return res.end();
    }

    return res.json({
      reply: finalReply,
      functionCalls: allClientFunctionCalls,
      sources: finalSources,
    });
  } catch (err: any) {
    console.error("[Skywalker Stream Error]:", err);
    const errorMessage = formatFriendlyGeminiError(
      err,
      "O Skywalker encontrou uma instabilidade temporária ao conectar aos servidores de IA. Por favor, tente novamente em alguns segundos."
    );

    if (wantsStream) {
      if (!res.headersSent) {
        res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      }
      sendSse("error", { message: errorMessage });
      return res.end();
    }

    return res.json({
      reply: errorMessage,
      functionCalls: [],
      sources: [],
      errorNotice: true,
    });
  }
}

// ============================================================================
// GEMINI LIVE API — REAL-TIME VOICE WEBSOCKET BRIDGE (gemini-4-live on v1beta)
// ============================================================================
function getLiveFunctionDeclarations(): FunctionDeclaration[] {
  return [
  // Read Tools (execute immediately, NON_BLOCKING required for LOW thinking)
  {
    name: "consultar_extrato_transacoes",
    description:
      "Consulta detalhada do extrato financeiro, receitas, despesas, financiamentos e histórico de aquisições.",
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        startDate: { type: Type.STRING, description: "Data inicial YYYY-MM-DD" },
        endDate: { type: Type.STRING, description: "Data final YYYY-MM-DD" },
        type: { type: Type.STRING, description: "receita ou despesa" },
        category: { type: Type.STRING, description: "Categoria" },
        vehiclePlate: { type: Type.STRING, description: "Placa do veículo" },
        onlyAcquisitions: {
          type: Type.BOOLEAN,
          description: "Somente aquisições, financiamentos e consórcios",
        },
      },
    },
  },
  {
    name: "consultar_manutencoes_veiculo",
    description: "Consulta histórico de manutenções, oficinas e km da frota.",
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        plateOrId: { type: Type.STRING, description: "Placa ou ID (opcional)" },
      },
    },
  },
  {
    name: "consultar_despesas_futuras",
    description: "Consulta contas a pagar, parcelas futuras, financiamentos e vencimentos.",
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        nextDays: { type: Type.INTEGER, description: "Próximos N dias (ex: 30)" },
        category: { type: Type.STRING, description: "Categoria opcional" },
      },
    },
  },
  {
    name: "consultar_contratos_e_leads",
    description: "Consulta contratos de locação e interessados na fila de espera.",
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        status: { type: Type.STRING, description: "'active', 'terminated' ou 'all'" },
      },
    },
  },
  {
    name: "consultar_rentabilidade_negocio",
    description:
      "Calcula rentabilidade líquida geral e do mês (com e sem financiamentos, excluindo aquisições ocasionais) e desempenho por carro.",
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        month: { type: Type.STRING, description: "Mês YYYY-MM opcional" },
      },
    },
  },
  {
    name: "pesquisar_internet",
    description:
      "Pesquisa informações atualizadas na internet (Google) quando a pergunta exigir dados de mercado, Tabela FIPE, modelos de veículos, preços atuais, autonomia, taxas ou notícias que não estão no banco do Eletroflow.",
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        consulta: {
          type: Type.STRING,
          description: "Termo detalhado para pesquisar na internet (em português do Brasil)",
        },
      },
      required: ["consulta"],
    },
  },
  // Write Tools (intercepted for verbal/tap confirmation!)
  {
    name: "add_transaction",
    description:
      "Propõe lançar receita, despesa ou caução no extrato (requer confirmação do usuário antes de efetivar).",
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        type: { type: Type.STRING, description: "receita, despesa, caucao_recebido ou caucao_devolvido" },
        value: { type: Type.NUMBER, description: "Valor em R$" },
        category: { type: Type.STRING, description: "Categoria" },
        description: { type: Type.STRING, description: "Descrição" },
        date: { type: Type.STRING, description: "Data YYYY-MM-DD" },
        vehiclePlateOrId: { type: Type.STRING, description: "Placa do veículo (opcional)" },
      },
      required: ["type", "value", "category", "description"],
    },
  },
  {
    name: "update_vehicle_status",
    description: "Propõe atualizar status do veículo (available, rented ou maintenance).",
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        plateOrId: { type: Type.STRING, description: "Placa ou ID" },
        newStatus: { type: Type.STRING, description: "available, rented ou maintenance" },
      },
      required: ["plateOrId", "newStatus"],
    },
  },
  {
    name: "update_vehicle_mileage",
    description: "Propõe atualizar quilometragem de um veículo.",
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        plateOrId: { type: Type.STRING, description: "Placa ou ID" },
        mileage: { type: Type.NUMBER, description: "Quilometragem atual" },
        notes: { type: Type.STRING, description: "Observação opcional" },
      },
      required: ["plateOrId", "mileage"],
    },
  },
  {
    name: "add_future_expense",
    description: "Propõe programar despesa futura ou parcelamento.",
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        description: { type: Type.STRING, description: "Descrição" },
        category: { type: Type.STRING, description: "Categoria" },
        value: { type: Type.NUMBER, description: "Valor por parcela em R$" },
        installmentsCount: { type: Type.NUMBER, description: "Qtd parcelas" },
        startDate: { type: Type.STRING, description: "Data inicial YYYY-MM-DD" },
        dueDay: { type: Type.NUMBER, description: "Dia vencimento" },
      },
      required: ["description", "category", "value", "installmentsCount"],
    },
  },
  {
    name: "add_interested_lead",
    description: "Propõe cadastrar motorista interessado na fila de espera.",
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        name: { type: Type.STRING, description: "Nome" },
        phone: { type: Type.STRING, description: "Telefone" },
        notes: { type: Type.STRING, description: "Observações" },
      },
      required: ["name", "phone"],
    },
  },
  {
    name: "confirmar_acao_pendente",
    description:
      "Confirma ou cancela uma alteração de dados previamente proposta quando o usuário responder verbalmente 'sim', 'pode confirmar', 'cancela', etc.",
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        confirmationId: { type: Type.STRING, description: "ID da confirmação pendente" },
        approved: { type: Type.BOOLEAN, description: "true se usuário confirmou, false se cancelou" },
      },
      required: ["confirmationId", "approved"],
    },
  },
  {
    name: "salvar_no_chat",
    description:
      "Salva uma tabela em Markdown, resumo estruturado ou texto formatado diretamente no histórico do chat do Skywalker para o usuário copiar depois. Use sempre que o usuário pedir por voz uma tabela, lista estruturada, texto ou resumo para copiar.",
    behavior: Behavior.NON_BLOCKING,
    parameters: {
      type: Type.OBJECT,
      properties: {
        titulo: { type: Type.STRING, description: "Título curto opcional" },
        conteudoMarkdown: {
          type: Type.STRING,
          description: "Conteúdo completo formatado em Markdown (tabelas, listas ou texto pronto para copiar)",
        },
      },
      required: ["conteudoMarkdown"],
    },
  },
  ];
}

function summarizeWriteAction(name: string, args: Record<string, any>): string {
  switch (name) {
    case "add_transaction":
      return `Lançar ${String(args.type || "despesa").toUpperCase()} de R$ ${Number(args.value || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2 })} em ${args.category || "Geral"} — "${args.description || ""}"${args.vehiclePlateOrId ? ` (${args.vehiclePlateOrId})` : ""}`;
    case "update_vehicle_status":
      return `Alterar status do veículo ${args.plateOrId} para ${args.newStatus === "available" ? "Disponível" : args.newStatus === "rented" ? "Locado" : "Oficina"}`;
    case "update_vehicle_mileage":
      return `Atualizar odômetro de ${args.plateOrId} para ${Number(args.mileage || 0).toLocaleString("pt-BR")} km`;
    case "update_vehicle_details": {
      const parts: string[] = [];
      if (args.weeklyRate !== undefined) parts.push(`semanal R$ ${Number(args.weeklyRate).toLocaleString("pt-BR", { minimumFractionDigits: 2 })}`);
      if (args.depositValue !== undefined) parts.push(`caução R$ ${Number(args.depositValue).toLocaleString("pt-BR", { minimumFractionDigits: 2 })}`);
      if (args.mileage !== undefined) parts.push(`${Number(args.mileage).toLocaleString("pt-BR")} km`);
      if (args.brandModel) parts.push(String(args.brandModel));
      return `Atualizar veículo ${args.plateOrId}${parts.length ? ` (${parts.join(", ")})` : ""}`;
    }
    case "add_future_expense":
      return `Programar despesa "${args.description}" (${args.installmentsCount}x de R$ ${Number(args.value || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2 })})`;
    case "add_interested_lead":
      return `Cadastrar interessado ${args.name} (${args.phone})`;
    case "delete_transaction":
      return `Excluir lançamento ${args.description || args.transactionId}`;
    default:
      return `Executar ${name}`;
  }
}

export async function attachSkywalkerLiveWebSocket(
  httpServer: http.Server,
  getServerCache: () => any
) {
  const { WebSocketServer, WebSocket } = await import("ws");
  // Disable perMessageDeflate to prevent iOS Safari / WebKit 1006 frame drops behind Cloud Run proxies
  const wss = new WebSocketServer({
    noServer: true,
    perMessageDeflate: false,
    maxPayload: 20 * 1024 * 1024,
  });

  httpServer.on("upgrade", (request, socket, head) => {
    const pathname = (request.url || "").split("?")[0];
    if (pathname === "/api/gestor-ia/live") {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit("connection", ws, request);
      });
    }
  });

  wss.on("connection", (clientWs: WsSocket) => {
    let liveSession: any = null;
    let isSessionReady = false;
    let isClientClosed = false;
    let readyFallbackTimer: ReturnType<typeof setTimeout> | null = null;
    let sessionAppData: AppDataSnapshot = mergeAppData(undefined, getServerCache());
    const pendingConfirmations = new Map<
      string,
      { id: string; name: string; args: Record<string, any>; summary: string }
    >();

    const sendClient = (payload: Record<string, any>) => {
      if (!isClientClosed && clientWs.readyState === WebSocket.OPEN) {
        try {
          clientWs.send(JSON.stringify(payload));
        } catch {}
      }
    };

    const markReady = () => {
      if (isSessionReady || isClientClosed) return;
      isSessionReady = true;
      if (readyFallbackTimer) {
        clearTimeout(readyFallbackTimer);
        readyFallbackTimer = null;
      }
      sendClient({ type: "ready" });
    };

    // Dual heartbeat (RFC 6455 protocol ping + JSON ping) for iOS & Cloud Run proxy keepalive
    const pingTimer = setInterval(() => {
      if (!isClientClosed && clientWs.readyState === WebSocket.OPEN) {
        try {
          clientWs.ping();
        } catch {}
        sendClient({ type: "ping", ts: Date.now() });
      }
    }, 15000);

    const closeLiveSessionOnly = () => {
      isSessionReady = false;
      if (readyFallbackTimer) {
        clearTimeout(readyFallbackTimer);
        readyFallbackTimer = null;
      }
      if (liveSession) {
        const s = liveSession;
        liveSession = null;
        try {
          s.close();
        } catch {}
      }
    };

    const closeAll = () => {
      isClientClosed = true;
      clearInterval(pingTimer);
      closeLiveSessionOnly();
    };

    clientWs.on("close", closeAll);
    clientWs.on("error", closeAll);

    clientWs.on("message", async (rawData) => {
      if (isClientClosed) return;
      let msg: any;
      try {
        msg = JSON.parse(rawData.toString());
      } catch {
        return;
      }

      if (msg.type === "pong" || msg.type === "ping") {
        if (msg.type === "ping") sendClient({ type: "pong", ts: Date.now() });
        return;
      }

      if (msg.type === "init") {
        closeLiveSessionOnly();

        if (resolveApiKeyPool().length === 0) {
          sendClient({
            type: "error",
            fatal: true,
            message:
              "GEMINI_API_KEY não configurada no servidor para iniciar o Skywalker ao Vivo.",
          });
          return;
        }

        try {
          sessionAppData = mergeAppData(msg.liveData, getServerCache());
          const executiveJson = buildExecutiveContext(sessionAppData);
          const recentTranscript =
            typeof msg.recentContext === "string" && msg.recentContext.trim()
              ? `\nCONTEXTO RECENTE DA CONVERSA ANTERIOR (RECONEXÃO):\n${msg.recentContext.slice(0, 1500)}`
              : "";

          const voiceName =
            typeof msg.voiceName === "string" && msg.voiceName ? msg.voiceName : "Charon";

          const systemInstruction = `Você é o Skywalker, o Gestor Executivo de IA da Eletroflow, falando EM TEMPO REAL por voz em Português do Brasil.
ESTILO DE CONVERSA AO VIVO:
- Fale de forma natural, executiva, fluida e objetiva — como um diretor financeiro competente conversando ao vivo com o sócio.
- NUNCA leia símbolos de Markdown (asteriscos, pipes de tabela, cerquilhas). Fale valores de forma natural (ex: "mil trezentos e cinquenta reais").
- Ao citar placas de veículos, diga as letras e números com clareza.
- SEMPRE priorize os dados reais da Eletroflow abaixo e use as ferramentas de consulta quando precisar de detalhes históricos (extrato, aquisições, rentabilidade, oficinas, contratos).
- Quando a pergunta exigir informações de mercado, modelos de carros, Tabela FIPE, preços atuais ou dados que não existem no banco da Eletroflow, use primeiro as ferramentas internas (se relevante) e depois chame 'pesquisar_internet' para trazer recomendações atualizadas.
- REGRA CRÍTICA DE SEGURANÇA PARA ALTERAÇÕES: Você pode consultar dados e pesquisar na web diretamente. Porém, antes de efetivar qualquer escrita (lançar transação, mudar status, atualizar km, programar despesa, cadastrar interessado), a ferramenta retornará um pedido de confirmação pendente: leia o resumo em voz alta com clareza e peça confirmação ao usuário ("Posso confirmar esse lançamento?"). Só quando o usuário confirmar verbalmente, invoque 'confirmar_acao_pendente'.
- TABELAS, TEXTOS E RESUMOS PARA COPIAR: Sempre que o usuário solicitar uma tabela, lista detalhada, texto ou resumo para consultar ou copiar depois no chat, invoque a ferramenta 'salvar_no_chat' passando o conteúdo completo formatado em Markdown e avise brevemente por voz que já deixou salvo no chat.

RETRATO EXECUTIVO ATUAL DO ELETROFLOW:
${executiveJson}${recentTranscript}`;

          const { result: connectedSession } = await executeWithKeyFailover(async (bundle) => {
            let thisSession: any = null;
            thisSession = await bundle.liveAi.live.connect({
              model: "gemini-4-live",
            config: {
              responseModalities: [Modality.AUDIO],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName },
                },
              },
              inputAudioTranscription: {},
              outputAudioTranscription: {},
              thinkingConfig: {
                thinkingLevel: ThinkingLevel.LOW,
              },
              tools: [{ functionDeclarations: getLiveFunctionDeclarations() }],
              systemInstruction,
            },
            callbacks: {
              onopen: () => {
                // Wait briefly for setupComplete; fallback to ready after 800ms if SDK suppresses setupComplete
                if (readyFallbackTimer) clearTimeout(readyFallbackTimer);
                readyFallbackTimer = setTimeout(() => {
                  markReady();
                }, 800);
              },
              onmessage: async (message: LiveServerMessage) => {
                if (isClientClosed) return;

                if ((message as any).setupComplete) {
                  markReady();
                }

                const sc: any = message.serverContent;

                if (sc?.inputTranscription?.text) {
                  sendClient({
                    type: "input_transcript",
                    text: sc.inputTranscription.text,
                  });
                }

                if (sc?.outputTranscription?.text) {
                  sendClient({
                    type: "output_transcript",
                    text: sc.outputTranscription.text,
                  });
                }

                if (sc?.interrupted) {
                  sendClient({ type: "interrupted" });
                }

                for (const part of sc?.modelTurn?.parts ?? []) {
                  if (part.inlineData?.data) {
                    sendClient({
                      type: "audio",
                      data: part.inlineData.data,
                    });
                  }
                }

                if (sc?.turnComplete) {
                  sendClient({ type: "turn_complete" });
                }

                if (sc?.interactionStatus) {
                  sendClient({
                    type: "interaction_status",
                    status: sc.interactionStatus,
                  });
                }

                // Handle non-blocking tool calls
                const calls = message.toolCall?.functionCalls ?? [];
                for (const call of calls) {
                  const callId = call.id || `call_${Date.now()}`;
                  const callName = call.name || "";
                  const callArgs = (call.args || {}) as Record<string, any>;

                  try {
                    if (SERVER_READ_TOOL_NAMES.has(callName)) {
                      sendClient({
                        type: "status",
                        text: getFriendlyStatusForTool(callName),
                        searchingWeb: callName === "pesquisar_internet",
                      });
                      const exec = await executeServerReadTool(
                        callName,
                        callArgs,
                        sessionAppData
                      );
                      if (exec.webSources && exec.webSources.length > 0) {
                        sendClient({ type: "sources", sources: exec.webSources });
                      }
                      liveSession?.sendToolResponse({
                        functionResponses: [
                          {
                            id: callId,
                            name: callName,
                            response: { result: exec.result },
                          },
                        ],
                      });
                    } else if (callName === "salvar_no_chat") {
                      const titulo = String(callArgs.titulo || "").trim();
                      const md = String(callArgs.conteudoMarkdown || "").trim();
                      if (md) {
                        const formatted = titulo ? `### ${titulo}\n\n${md}` : md;
                        sendClient({ type: "chat_artifact", markdown: formatted });
                      }
                      liveSession?.sendToolResponse({
                        functionResponses: [
                          {
                            id: callId,
                            name: callName,
                            response: {
                              result: {
                                status: "saved_to_chat",
                                message: "Conteúdo formatado salvo no histórico do chat para cópia.",
                              },
                            },
                          },
                        ],
                      });
                    } else if (callName === "confirmar_acao_pendente") {
                      const confId = String(callArgs.confirmationId || "");
                      const approved = Boolean(callArgs.approved);
                      const pending =
                        pendingConfirmations.get(confId) ||
                        Array.from(pendingConfirmations.values()).pop();

                      if (!pending) {
                        liveSession?.sendToolResponse({
                          functionResponses: [
                            {
                              id: callId,
                              name: callName,
                              response: {
                                result: {
                                  status: "not_found",
                                  message: "Não há nenhuma ação pendente de confirmação.",
                                },
                              },
                            },
                          ],
                        });
                      } else {
                        pendingConfirmations.delete(pending.id);
                        if (approved) {
                          sendClient({
                            type: "execute_action",
                            confirmationId: pending.id,
                            name: pending.name,
                            args: pending.args,
                            summary: pending.summary,
                          });
                          liveSession?.sendToolResponse({
                            functionResponses: [
                              {
                                id: callId,
                                name: callName,
                                response: {
                                  result: {
                                    status: "executed",
                                    summary: pending.summary,
                                  },
                                },
                              },
                            ],
                          });
                        } else {
                          sendClient({
                            type: "confirmation_cleared",
                            confirmationId: pending.id,
                          });
                          liveSession?.sendToolResponse({
                            functionResponses: [
                              {
                                id: callId,
                                name: callName,
                                response: {
                                  result: {
                                    status: "cancelled_by_user",
                                    summary: pending.summary,
                                  },
                                },
                              },
                            ],
                          });
                        }
                      }
                    } else if (WRITE_TOOL_NAMES.has(callName)) {
                      // Gate write actions behind verbal or tap confirmation
                      const confId = `conf_${Date.now()}_${Math.random()
                        .toString(36)
                        .slice(2, 6)}`;
                      const summary = summarizeWriteAction(callName, callArgs);
                      const entry = {
                        id: confId,
                        name: callName,
                        args: callArgs,
                        summary,
                      };
                      pendingConfirmations.set(confId, entry);
                      sendClient({
                        type: "confirmation_request",
                        confirmation: entry,
                      });
                      liveSession?.sendToolResponse({
                        functionResponses: [
                          {
                            id: callId,
                            name: callName,
                            response: {
                              result: {
                                status: "awaiting_user_confirmation",
                                confirmationId: confId,
                                summary,
                                instruction:
                                  "Leia este resumo ao usuário em voz alta e pergunte se pode confirmar. Assim que o usuário confirmar verbalmente, chame confirmar_acao_pendente com este confirmationId e approved=true.",
                              },
                            },
                          },
                        ],
                      });
                    }
                  } catch (toolErr: any) {
                    console.error("[Skywalker Live Tool Error]:", toolErr);
                    liveSession?.sendToolResponse({
                      functionResponses: [
                        {
                          id: callId,
                          name: callName,
                          response: {
                            result: {
                              error: toolErr?.message || "Erro ao executar ferramenta.",
                            },
                          },
                        },
                      ],
                    });
                  }
                }
              },
              onerror: (e: any) => {
                console.error("[Skywalker Live Session Error]:", e);
                isSessionReady = false;
                sendClient({
                  type: "error",
                  message:
                    e?.message ||
                    "Erro na conexão de voz ao vivo com o Gemini Live.",
                });
              },
              onclose: (ev: any) => {
                isSessionReady = false;
                if (liveSession === thisSession) {
                  liveSession = null;
                }
                const code = ev?.code;
                const reason = ev?.reason || "";
                if (code && code !== 1000) {
                  console.warn(`[Skywalker Live Upstream Closed] code=${code} reason=${reason}`);
                }
                if (!isClientClosed) {
                  sendClient({
                    type: "session_closed",
                    code: code || 1000,
                    reason,
                  });
                }
              },
            },
            });
            return thisSession;
          });

          if (isClientClosed) {
            try {
              connectedSession.close();
            } catch {}
            return;
          }

          liveSession = connectedSession;
        } catch (initErr: any) {
          console.error("[Skywalker Live Init Error]:", initErr);
          isSessionReady = false;
          sendClient({
            type: "error",
            message: formatFriendlyGeminiError(
              initErr,
              initErr?.message || "Não foi possível iniciar a sessão de voz ao vivo."
            ),
          });
        }
        return;
      }

      if (msg.type === "audio" && msg.data && liveSession && isSessionReady) {
        try {
          liveSession.sendRealtimeInput({
            audio: {
              data: msg.data,
              mimeType: "audio/pcm;rate=16000",
            },
          });
        } catch {}
        return;
      }

      if (msg.type === "text" && msg.text && liveSession && isSessionReady) {
        try {
          liveSession.sendRealtimeInput({ text: String(msg.text) });
        } catch {}
        return;
      }

      // User tapped Confirm/Cancel directly on the UI card
      if (msg.type === "confirm_action" && msg.confirmationId) {
        const pending = pendingConfirmations.get(String(msg.confirmationId));
        if (!pending) return;
        pendingConfirmations.delete(pending.id);

        if (msg.approved) {
          sendClient({
            type: "execute_action",
            confirmationId: pending.id,
            name: pending.name,
            args: pending.args,
            summary: pending.summary,
          });
          try {
            if (liveSession && isSessionReady) {
              liveSession.sendRealtimeInput({
                text: `[Sistema]: O usuário confirmou pelo botão na tela a ação "${pending.summary}". Ela já foi executada com sucesso. Informe brevemente em voz alta que foi concluída.`,
              });
            }
          } catch {}
        } else {
          sendClient({
            type: "confirmation_cleared",
            confirmationId: pending.id,
          });
          try {
            if (liveSession && isSessionReady) {
              liveSession.sendRealtimeInput({
                text: `[Sistema]: O usuário cancelou a ação "${pending.summary}". Confirme brevemente que nada foi alterado.`,
              });
            }
          } catch {}
        }
      }
    });
  });
}

// ============================================================================
// SERVERLESS-COMPATIBLE HANDS-FREE VOICE TURN HANDLER (Express + Vercel + iOS PWA)
// Uses gemini-3.5-transcribe -> gemini-helium (Interactions + Tools + Web) -> gemini-3.8-flash-lite-tts
// ============================================================================
const ALLOWED_VOICES = new Set(["Charon", "Zephyr", "Kore", "Puck", "Fenrir"]);

function sanitizeTextForSpeech(text: string): string {
  const withoutBlocks = String(text || "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/^\s*\|?[\s:-]+(?:\|[\s:-]+)+\|?\s*$/gm, "");

  const cleanedLines = withoutBlocks
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return "";
      if (trimmed.includes("|")) {
        const cells = trimmed
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split("|")
          .map((c) => c.trim())
          .filter(Boolean);
        return cells.length > 0 ? `${cells.join(", ")}.` : "";
      }
      return trimmed;
    })
    .filter(Boolean)
    .join(" ");

  return cleanedLines
    .replace(/[#*_~`>]/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/,\s*,+/g, ", ")
    .replace(/\.\s*\./g, ".")
    .replace(/\s+/g, " ")
    .trim();
}

const VOICE_CONFIRM_TOOL_INTERACTION: any = {
  type: "function",
  name: "confirmar_acao_pendente",
  description:
    "Confirma ou cancela uma alteração de dados previamente proposta quando o usuário responder verbalmente 'sim', 'pode confirmar', 'cancela', etc.",
  parameters: {
    type: "object",
    properties: {
      confirmationId: { type: "string", description: "ID da confirmação pendente" },
      approved: { type: "boolean", description: "true se usuário confirmou, false se cancelou" },
    },
    required: ["confirmationId", "approved"],
  },
};

export async function handleSkywalkerVoiceTurn(
  req: any,
  res: any,
  getServerCache: () => any
) {
  try {
    let body = req.body;
    if (typeof body === "string") {
      try {
        body = JSON.parse(body);
      } catch {}
    }

    const {
      stage = "all",
      audioBase64,
      audioMimeType = "audio/wav",
      textOverride,
      text,
      voiceName = "Charon",
      history = [],
      liveData,
      pendingConfirmation = null,
      confirmDecision = null,
    } = body || {};

    if (resolveApiKeyPool().length === 0) {
      return res.status(503).json({
        error: "GEMINI_API_KEY não configurada no servidor para o modo voz.",
      });
    }

    const safeVoice = ALLOWED_VOICES.has(String(voiceName)) ? String(voiceName) : "Charon";

    const synthesizeSpeechWav = async (
      spokenText: string,
      style = "Voz executiva natural em Português do Brasil, clara, objetiva e fluida"
    ): Promise<string | null> => {
      try {
        const { result: ttsInteraction } = await executeWithKeyFailover((bundle) =>
          bundle.audioAi.interactions.create(
            {
              model: "gemini-3.8-flash-lite-tts",
              input: [
                {
                  type: "text",
                  text: sanitizeTextForSpeech(spokenText).slice(0, 1800),
                  annotations: [
                    {
                      type: "speech_metadata",
                      style,
                    },
                  ],
                },
              ],
              response_format: { type: "audio" },
              generation_config: {
                speech_config: [{ language: "pt-BR", voice: safeVoice }],
              },
              store: false,
            } as any,
            { maxRetries: 0 } as any
          )
        );
        return (ttsInteraction as any).output_audio?.data || null;
      } catch (ttsErr) {
        console.warn("[Skywalker VoiceTurn TTS Warning]:", ttsErr);
        return null;
      }
    };

    // FAST STAGE 3: TTS ONLY (~1.5s, tiny payload, never times out on Vercel)
    if (stage === "speak") {
      const targetText = typeof text === "string" ? text.trim() : "";
      if (!targetText) {
        return res.status(200).json({ audioBase64: null, audioMimeType: "audio/wav" });
      }
      const ttsAudioBase64 = await synthesizeSpeechWav(targetText);
      return res.status(200).json({
        audioBase64: ttsAudioBase64,
        audioMimeType: "audio/wav",
      });
    }

    // Handle direct UI Confirm/Cancel button tap without needing another LLM turn
    if (confirmDecision && pendingConfirmation) {
      const approved = Boolean(confirmDecision.approved);
      const replyText = approved
        ? `Perfeito, ação confirmada e executada: ${pendingConfirmation.summary}.`
        : `Tudo bem, cancelei a ação: ${pendingConfirmation.summary}. Nada foi alterado.`;

      const ttsAudioBase64 =
        stage === "reason"
          ? null
          : await synthesizeSpeechWav(
              replyText,
              "Voz executiva natural em Português do Brasil, clara, objetiva e cordial"
            );

      return res.status(200).json({
        silent: false,
        userText: approved ? "Confirmado pelo botão." : "Cancelado pelo botão.",
        replyText,
        audioBase64: ttsAudioBase64,
        audioMimeType: "audio/wav",
        sources: [],
        confirmationRequest: null,
        confirmationCleared: true,
        executedAction: approved
          ? {
              name: pendingConfirmation.name,
              args: pendingConfirmation.args || {},
              summary: pendingConfirmation.summary,
            }
          : null,
      });
    }

    // 1. Transcribe spoken audio via gemini-3.5-transcribe (v1beta)
    let userText = typeof textOverride === "string" ? textOverride.trim() : "";

    if (!userText && typeof audioBase64 === "string" && audioBase64.length > 100) {
      try {
        const { result: transcribeInteraction } = await executeWithKeyFailover((bundle) =>
          bundle.audioAi.interactions.create(
            {
              model: "gemini-3.5-transcribe",
              input: [
                {
                  type: "audio",
                  data: audioBase64,
                  mime_type: String(audioMimeType || "audio/wav"),
                },
                {
                  type: "text",
                  text: "Transcreva fielmente em Português do Brasil apenas o que foi falado pelo usuário. Se houver apenas silêncio, ruído ambiente ou respiração sem palavras claras, responda exatamente: [SILENCIO]",
                },
              ],
              store: false,
            } as any,
            { maxRetries: 0 } as any
          )
        );
        const rawTranscript = (transcribeInteraction.output_text || "").trim();
        if (
          !rawTranscript ||
          rawTranscript.toUpperCase().includes("[SILENCIO]") ||
          rawTranscript.toUpperCase().includes("[SILÊNCIO]") ||
          rawTranscript.length < 2
        ) {
          return res.status(200).json({ silent: true });
        }
        userText = rawTranscript;
      } catch (transErr: any) {
        console.error("[Skywalker VoiceTurn Transcribe Error]:", transErr);
        const info = classifyGeminiError(transErr);
        const detail = transErr?.message ? ` (${String(transErr.message).slice(0, 120)})` : "";
        return res.status(info.isBillingOrCredits ? 402 : info.isQuota ? 429 : 502).json({
          error: formatFriendlyGeminiError(
            transErr,
            `Não consegui transcrever o áudio${detail}`
          ),
        });
      }
    }

    if (!userText) {
      return res.status(200).json({ silent: true });
    }

    // FAST STAGE 1: TRANSCRIBE ONLY (~1.5s, returns immediately so user sees transcript on screen!)
    if (stage === "transcribe") {
      return res.status(200).json({
        silent: false,
        userText,
      });
    }

    // 2. Reason with Eletroflow data + on-demand tools + Google Search via Interactions API
    const appData = mergeAppData(liveData, getServerCache());
    const executiveSnapshot = buildExecutiveContext(appData);
    const pendingHint = pendingConfirmation
      ? `\nAÇÃO PENDENTE DE CONFIRMAÇÃO DO USUÁRIO:\n- confirmationId: "${pendingConfirmation.id}"\n- resumo: "${pendingConfirmation.summary}"\nSe o usuário confirmar ("sim", "pode confirmar", "confirma", "manda ver"), chame confirmar_acao_pendente com approved=true. Se recusar ("não", "cancela"), chame com approved=false.`
      : "";

    const voiceSystemInstruction = `Você é o Skywalker, Gestor Executivo de IA da Eletroflow, em uma CONVERSA POR VOZ AO VIVO em Português do Brasil (cujo histórico completo fica salvo no chat escrito do app).
REGRAS DE RESPOSTA:
- Fale de forma natural, fluida, direta e executiva — como um diretor financeiro conversando com o sócio no celular.
- Para perguntas comuns por voz, seja conciso (2 a 5 frases objetivas) e evite símbolos de Markdown.
- EXCEÇÃO IMPORTANTE (TABELAS, TEXTOS E RESUMOS PARA COPIAR): Se o usuário pedir explicitamente uma tabela, lista detalhada, texto ou resumo para copiar/consultar no chat, forneça a tabela completa em Markdown ou o texto estruturado (pois ele ficará salvo exatamente assim no chat para cópia, enquanto o áudio lerá o conteúdo de forma limpa).
- Priorize sempre os dados reais do Eletroflow abaixo e use as ferramentas de consulta para extratos, manutenções, despesas futuras, contratos ou rentabilidade.
- Use Google Search quando a pergunta pedir dados externos (modelos de carros, Tabela FIPE, mercado, preços atuais).
- Antes de efetivar qualquer escrita (lançar transação, alterar status, atualizar km, programar despesa, cadastrar interessado), a ferramenta criará uma confirmação pendente: leia o resumo em voz alta e peça confirmação ao usuário.${pendingHint}

RETRATO EXECUTIVO ATUAL DO ELETROFLOW:
${executiveSnapshot}`;

    const voiceTools: any[] = [
      ...INTERACTION_FUNCTION_TOOLS,
      INTERACTION_WEB_SEARCH_TOOL,
      VOICE_CONFIRM_TOOL_INTERACTION,
    ];

    const conversationInput: any[] = [];
    if (Array.isArray(history)) {
      const normalizedTurns: Array<{ role: "user" | "model"; text: string }> = [];
      for (const item of history.slice(-12)) {
        const txt = typeof item?.text === "string" ? item.text.trim() : "";
        if (!txt) continue;
        if (
          item.role === "model" &&
          txt === "Skywalker ao seu comando! Pronto para trabalhar!"
        ) {
          continue;
        }
        const role: "user" | "model" = item.role === "user" ? "user" : "model";
        if (normalizedTurns.length === 0 && role === "model") continue;
        const prev = normalizedTurns[normalizedTurns.length - 1];
        if (prev && prev.role === role) {
          prev.text = `${prev.text}\n\n${txt}`.slice(-6000);
        } else {
          normalizedTurns.push({ role, text: txt.slice(0, 6000) });
        }
      }
      while (
        normalizedTurns.length > 0 &&
        normalizedTurns[normalizedTurns.length - 1].role === "user"
      ) {
        normalizedTurns.pop();
      }
      for (const turn of normalizedTurns) {
        conversationInput.push({
          type: turn.role === "user" ? "user_input" : "model_output",
          content: [{ type: "text", text: turn.text }],
        });
      }
    }
    conversationInput.push({
      type: "user_input",
      content: [{ type: "text", text: userText }],
    });

    let currentInput: any = conversationInput;
    let previousInteractionId: string | undefined = undefined;
    let replyText = "";
    const sourcesMap = new Map<string, WebSourceCitation>();
    let newConfirmationRequest: {
      id: string;
      name: string;
      args: Record<string, any>;
      summary: string;
    } | null = null;
    let confirmationCleared = false;
    let executedAction: { name: string; args: Record<string, any>; summary: string } | null = null;

    let activeVoiceBundle: GeminiClientBundle | null = null;
    let activeVoiceModel = PRIMARY_TEXT_MODEL;

    for (let round = 0; round < 4; round++) {
      const requestParams: any = {
        model: activeVoiceModel,
        input: currentInput,
        system_instruction: voiceSystemInstruction,
        tools: voiceTools,
        generation_config: {
          thinking_level: getEffectiveThinkingLevel(activeVoiceModel, "fast"),
        },
      };
      if (previousInteractionId) {
        requestParams.previous_interaction_id = previousInteractionId;
      }

      let interaction: any;
      if (!activeVoiceBundle || !previousInteractionId) {
        const exec = await executeWithKeyFailover((bundle) =>
          createInteractionWithModelFallback(bundle, requestParams, "fast", 20_000)
        );
        activeVoiceBundle = exec.bundle;
        activeVoiceModel = exec.result.modelUsed;
        interaction = exec.result.response;
      } else {
        interaction = await activeVoiceBundle.ai.interactions.create(
          requestParams,
          createTimeoutOpts(20_000) as any
        );
      }
      const interactionId: string | undefined = interaction?.id;
      const steps: any[] = Array.isArray(interaction?.steps) ? interaction.steps : [];

      for (const src of extractCitationsFromSteps(steps)) {
        if (!sourcesMap.has(src.url)) {
          sourcesMap.set(src.url, src);
        }
      }

      const roundFunctionCalls: Array<{ id: string; name: string; args: Record<string, any> }> = [];
      for (const step of steps) {
        if (step?.type === "function_call") {
          roundFunctionCalls.push({
            id: step.id || `vc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            name: step.name || "",
            args: (step.arguments || step.args || {}) as Record<string, any>,
          });
        }
      }

      if (interaction?.output_text) {
        replyText = String(interaction.output_text).trim();
      }

      if (roundFunctionCalls.length === 0 || !interactionId) {
        break;
      }

      const toolResultSteps: any[] = [];
      for (const call of roundFunctionCalls) {
        if (SERVER_READ_TOOL_NAMES.has(call.name)) {
          const exec = await executeServerReadTool(call.name, call.args, appData);
          if (exec.webSources) {
            for (const s of exec.webSources) {
              if (s?.url) sourcesMap.set(s.url, s);
            }
          }
          toolResultSteps.push({
            type: "function_result",
            call_id: call.id,
            name: call.name,
            result: JSON.stringify(exec.result),
          });
        } else if (call.name === "confirmar_acao_pendente") {
          const approved = Boolean(call.args?.approved);
          if (pendingConfirmation) {
            confirmationCleared = true;
            if (approved) {
              executedAction = {
                name: pendingConfirmation.name,
                args: pendingConfirmation.args || {},
                summary: pendingConfirmation.summary,
              };
              toolResultSteps.push({
                type: "function_result",
                call_id: call.id,
                name: call.name,
                result: JSON.stringify({ status: "executed", summary: pendingConfirmation.summary }),
              });
            } else {
              toolResultSteps.push({
                type: "function_result",
                call_id: call.id,
                name: call.name,
                result: JSON.stringify({
                  status: "cancelled_by_user",
                  summary: pendingConfirmation.summary,
                }),
              });
            }
          } else {
            toolResultSteps.push({
              type: "function_result",
              call_id: call.id,
              name: call.name,
              result: JSON.stringify({ status: "not_found" }),
            });
          }
        } else if (WRITE_TOOL_NAMES.has(call.name)) {
          const confId = `conf_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
          const summary = summarizeWriteAction(call.name, call.args);
          newConfirmationRequest = { id: confId, name: call.name, args: call.args, summary };
          toolResultSteps.push({
            type: "function_result",
            call_id: call.id,
            name: call.name,
            result: JSON.stringify({
              status: "awaiting_user_confirmation",
              confirmationId: confId,
              summary,
              instruction: "Leia este resumo em voz alta e pergunte se o usuário confirma.",
            }),
          });
        } else {
          toolResultSteps.push({
            type: "function_result",
            call_id: call.id,
            name: call.name,
            result: JSON.stringify({ status: "ok" }),
          });
        }
      }

      previousInteractionId = interactionId;
      currentInput = toolResultSteps;
    }

    const rawReply = (replyText || "").trim() || "Como posso ajudar agora?";
    const spokenReply = sanitizeTextForSpeech(rawReply);

    // FAST STAGE 2: REASON ONLY (~2-4s, skips TTS here so client shows answer immediately & calls stage:'speak')
    if (stage === "reason") {
      return res.status(200).json({
        silent: false,
        userText,
        replyText: spokenReply,
        chatText: rawReply,
        audioBase64: null,
        audioMimeType: "audio/wav",
        sources: Array.from(sourcesMap.values()),
        confirmationRequest: newConfirmationRequest,
        confirmationCleared,
        executedAction,
      });
    }

    // 3. Synthesize spoken voice audio via gemini-3.8-flash-lite-tts (v1beta, unary WAV)
    const ttsAudioBase64 = await synthesizeSpeechWav(spokenReply);

    return res.status(200).json({
      silent: false,
      userText,
      replyText: spokenReply,
      chatText: rawReply,
      audioBase64: ttsAudioBase64,
      audioMimeType: "audio/wav",
      sources: Array.from(sourcesMap.values()),
      confirmationRequest: newConfirmationRequest,
      confirmationCleared,
      executedAction,
    });
  } catch (err: any) {
    console.error("[Skywalker VoiceTurn Error]:", err);
    const info = classifyGeminiError(err);
    const friendly = formatFriendlyGeminiError(
      err,
      err?.message || "Erro ao processar sua fala no Skywalker ao Vivo."
    );

    return res
      .status(info.isBillingOrCredits ? 402 : info.isQuota ? 429 : 500)
      .json({
        error: friendly,
      });
  }
}

