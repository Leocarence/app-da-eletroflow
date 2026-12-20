import mongoose, { Schema } from 'mongoose';

let isConnected = false;
let lastError: string | null = null;
let lastAttemptTime = 0;
let connectPromise: Promise<boolean> | null = null;
const RETRY_COOLDOWN_MS = 3000;
const MAX_SNAPSHOTS = 20;

// One-time atomic browser cache restoration token — automatically disarms itself in MongoDB after 1 successful restore
export const ONE_TIME_CACHE_RESTORE_ID = "cache_restore_2026_12_19_v1";

/**
 * Returns connection diagnostics and status.
 */
export function getDbDiagnostics() {
  const uri = process.env.MONGODB_URI;
  let uriMasked = "Não definida";
  if (uri) {
    try {
      const url = new URL(uri);
      uriMasked = `${url.protocol}//***:***@${url.host}${url.pathname}`;
    } catch (e) {
      if (uri.includes('@')) {
        const parts = uri.split('@');
        uriMasked = `mongodb+srv://***:***@${parts[parts.length - 1]}`;
      } else {
        uriMasked = uri.substring(0, 15) + "...";
      }
    }
  }

  let networkTip: string | null = null;
  if (
    lastError &&
    (lastError.includes('whitelisted') ||
      lastError.includes('ServerSelection') ||
      lastError.includes('timeout') ||
      lastError.includes('ENOTFOUND') ||
      lastError.includes('ETIMEDOUT'))
  ) {
    networkTip =
      "Seu cluster MongoDB Atlas pode estar restringindo IPs. Para acesso de qualquer país ou nuvem, acesse o painel do MongoDB Atlas > Network Access > adicione 0.0.0.0/0 (Allow access from anywhere).";
  }

  return {
    connected: isConnected && mongoose.connection.readyState === 1,
    uriConfigured: !!uri,
    uriMasked,
    lastError,
    networkTip,
    readyState: mongoose.connection.readyState,
  };
}

/**
 * Connects to MongoDB if MONGODB_URI is defined.
 * Single-flight connection deduplication avoids cold-start race conditions.
 */
export async function connectToDatabase(): Promise<boolean> {
  if (isConnected && mongoose.connection.readyState === 1) return true;

  const uri = process.env.MONGODB_URI;
  if (!uri) {
    lastError =
      "Variável de ambiente MONGODB_URI não definida no servidor. Certifique-se de adicioná-la nas configurações do Google AI Studio.";
    isConnected = false;
    return false;
  }

  if (mongoose.connection.readyState === 1) {
    isConnected = true;
    lastError = null;
    return true;
  }

  if (connectPromise) {
    return connectPromise;
  }

  const now = Date.now();
  if (!isConnected && now - lastAttemptTime < RETRY_COOLDOWN_MS) {
    return false;
  }
  lastAttemptTime = now;

  connectPromise = (async () => {
    try {
      await mongoose.connect(uri, {
        serverSelectionTimeoutMS: 8000,
        connectTimeoutMS: 8000,
        socketTimeoutMS: 15000,
        dbName: 'eletroflow',
      });

      isConnected = true;
      lastError = null;
      console.log("[Database] Connected successfully to MongoDB!");
      return true;
    } catch (error: any) {
      isConnected = false;
      lastError = error?.message || String(error);
      console.error("[Database] Error connecting to MongoDB:", error);
      return false;
    } finally {
      connectPromise = null;
    }
  })();

  return connectPromise;
}

// Single cohesive document to hold the entire administrative state with optimistic version tracking
const EletroflowDataSchema = new Schema(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      default: "eletroflow_data",
    },
    version: {
      type: Number,
      default: 1,
    },
    lastCacheRestoreId: {
      type: String,
      default: "",
    },
    data: {
      type: Schema.Types.Mixed,
      required: true,
    },
    updatedAt: {
      type: Date,
      default: Date.now,
    },
  },
  { minimize: false, timestamps: { updatedAt: true, createdAt: false } }
);

export const EletroflowModel = (mongoose.models.EletroflowData ||
  mongoose.model("EletroflowData", EletroflowDataSchema)) as any;

// Automatic rolling safety snapshots stored before every mutation
const EletroflowSnapshotSchema = new Schema(
  {
    sourceKey: { type: String, required: true, default: "eletroflow_data", index: true },
    version: { type: Number, required: true },
    savedAt: { type: Date, default: Date.now, index: true },
    reason: { type: String, default: "auto-backup-before-write" },
    actorEmail: { type: String, default: "" },
    txCount: { type: Number, default: 0 },
    vehiclesCount: { type: Number, default: 0 },
    rentalsCount: { type: Number, default: 0 },
    cashEstimate: { type: Number, default: 0 },
    data: { type: Schema.Types.Mixed, required: true },
  },
  { minimize: false, collection: "eletroflow_snapshots" }
);

export const EletroflowSnapshotModel = (mongoose.models.EletroflowSnapshot ||
  mongoose.model("EletroflowSnapshot", EletroflowSnapshotSchema)) as any;

export function computeDataEtag(version: number, updatedAt?: Date | string | null): string {
  const ts = updatedAt ? new Date(updatedAt).getTime() : 0;
  return `"v${version}_${Number.isFinite(ts) ? ts : 0}"`;
}

export function normalizeEtag(etag?: string | null): string {
  if (!etag) return "";
  return String(etag).replace(/^W\//, "").trim();
}

export function estimateCashFromPayload(data: any): number {
  const txs = Array.isArray(data?.transactions) ? data.transactions : [];
  let rev = 0;
  let exp = 0;
  let cRec = 0;
  let cDev = 0;
  let cRet = 0;
  for (const t of txs) {
    if (!t || typeof t !== "object") continue;
    const v = Number(t.value || 0);
    if (!Number.isFinite(v)) continue;
    if (t.type === "receita") {
      rev += v;
      if (t.category && (t.category === "Retenção de Caução" || String(t.category).includes("Retenção"))) {
        cRet += v;
      }
    } else if (t.type === "despesa") {
      exp += v;
    } else if (t.type === "caucao_recebido") {
      cRec += v;
    } else if (t.type === "caucao_devolvido") {
      cDev += v;
    }
  }
  return Number((rev + Math.max(0, cRec - cDev - cRet) - exp).toFixed(2));
}

function containsUnsafeMongoKeys(value: any, depth = 0): boolean {
  if (depth > 8 || value === null || typeof value !== "object") return false;
  if (Array.isArray(value)) {
    for (let i = 0; i < Math.min(value.length, 50); i++) {
      if (containsUnsafeMongoKeys(value[i], depth + 1)) return true;
    }
    return false;
  }
  for (const key of Object.keys(value)) {
    if (key.startsWith("$") || key.includes(".")) {
      return true;
    }
    if (containsUnsafeMongoKeys(value[key], depth + 1)) return true;
  }
  return false;
}

export function validatePayloadShape(payload: any): { valid: boolean; error?: string; cleanPayload?: any } {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { valid: false, error: "Payload inválido: esperado objeto JSON." };
  }
  if (!Array.isArray(payload.vehicles) || !Array.isArray(payload.rentals) || !Array.isArray(payload.transactions)) {
    return {
      valid: false,
      error: "Payload incompleto: vehicles, rentals e transactions devem ser listas válidas.",
    };
  }
  if (containsUnsafeMongoKeys(payload)) {
    return { valid: false, error: "Payload rejeitado por conter chaves inválidas." };
  }

  const cleanPayload = {
    vehicles: payload.vehicles,
    rentals: payload.rentals,
    transactions: payload.transactions,
    futureExpenses: Array.isArray(payload.futureExpenses) ? payload.futureExpenses : [],
    users: Array.isArray(payload.users) ? payload.users : [],
    accessLogs: Array.isArray(payload.accessLogs) ? payload.accessLogs : [],
    interestedLeads: Array.isArray(payload.interestedLeads) ? payload.interestedLeads : [],
  };

  return { valid: true, cleanPayload };
}

function getLatestNonAutoTxDate(data: any): string {
  const txs = Array.isArray(data?.transactions) ? data.transactions : [];
  let latest = "";
  for (const t of txs) {
    if (!t || typeof t !== "object" || !t.date) continue;
    const id = String(t.id || "");
    if (id.startsWith("t_auto_")) continue;
    if (String(t.date) > latest) latest = String(t.date);
  }
  return latest;
}

export function checkDataLossGuard(
  existingData: any,
  incomingData: any,
  forceReplace: boolean
): { allowed: boolean; reason?: string } {
  if (forceReplace || !existingData || typeof existingData !== "object") {
    return { allowed: true };
  }

  const existingTx = Array.isArray(existingData.transactions) ? existingData.transactions.length : 0;
  const incomingTx = Array.isArray(incomingData.transactions) ? incomingData.transactions.length : 0;
  const existingVehicles = Array.isArray(existingData.vehicles) ? existingData.vehicles.length : 0;
  const incomingVehicles = Array.isArray(incomingData.vehicles) ? incomingData.vehicles.length : 0;
  const existingRentals = Array.isArray(existingData.rentals) ? existingData.rentals.length : 0;
  const incomingRentals = Array.isArray(incomingData.rentals) ? incomingData.rentals.length : 0;

  if (existingVehicles > 0 && incomingVehicles === 0) {
    return {
      allowed: false,
      reason: `Proteção anti-sobrescrita: tentativa de zerar ${existingVehicles} veículo(s) cadastrados.`,
    };
  }

  if (existingRentals > 0 && incomingRentals === 0) {
    return {
      allowed: false,
      reason: `Proteção anti-sobrescrita: tentativa de zerar ${existingRentals} contrato(s) cadastrados.`,
    };
  }

  const droppedTx = existingTx - incomingTx;
  if (existingTx >= 10 && droppedTx > 5 && droppedTx / existingTx > 0.15) {
    return {
      allowed: false,
      reason: `Proteção anti-sobrescrita: tentativa de remover ${droppedTx} lançamentos de uma só vez (${existingTx} -> ${incomingTx}).`,
    };
  }

  const existingLatest = getLatestNonAutoTxDate(existingData);
  const incomingLatest = getLatestNonAutoTxDate(incomingData);
  if (existingTx >= 10 && incomingTx < existingTx && existingLatest && incomingLatest) {
    const existingMs = Date.parse(existingLatest + "T00:00:00Z");
    const incomingMs = Date.parse(incomingLatest + "T00:00:00Z");
    if (Number.isFinite(existingMs) && Number.isFinite(incomingMs)) {
      const regressedDays = (existingMs - incomingMs) / 86400000;
      if (regressedDays > 7) {
        return {
          allowed: false,
          reason: `Proteção anti-sobrescrita: dados enviados parecem desatualizados (último lançamento regrediu de ${existingLatest} para ${incomingLatest}).`,
        };
      }
    }
  }

  return { allowed: true };
}

export interface ServerDataSummary {
  txCount: number;
  vehiclesCount: number;
  rentalsCount: number;
  cashEstimate: number;
  latestTxDate: string;
}

export function buildServerDataSummary(data: any): ServerDataSummary {
  return {
    txCount: Array.isArray(data?.transactions) ? data.transactions.length : 0,
    vehiclesCount: Array.isArray(data?.vehicles) ? data.vehicles.length : 0,
    rentalsCount: Array.isArray(data?.rentals) ? data.rentals.length : 0,
    cashEstimate: estimateCashFromPayload(data),
    latestTxDate: getLatestNonAutoTxDate(data),
  };
}

function isAuthorizedAdminEmail(actorEmail: string, existingData: any): boolean {
  const email = (actorEmail || "").trim().toLowerCase();
  if (!email) return false;
  if (email === "leojoex@hotmail.com" || email === "carenceveiculos@gmail.com") {
    return true;
  }
  const existingUsers = Array.isArray(existingData?.users) ? existingData.users : [];
  return existingUsers.some(
    (u: any) =>
      u &&
      typeof u.email === "string" &&
      u.email.trim().toLowerCase() === email &&
      u.role === "admin"
  );
}

export async function safeLoadFromMongo(): Promise<{
  found: boolean;
  data?: any;
  version: number;
  etag: string;
  updatedAt: string | null;
  lastCacheRestoreId: string;
  restorePending: boolean;
  restoreId: string;
  summary?: ServerDataSummary;
}> {
  const doc = await EletroflowModel.findOne({ key: "eletroflow_data" }).maxTimeMS(8000).lean();
  if (!doc || !doc.data) {
    return {
      found: false,
      version: 0,
      etag: computeDataEtag(0, null),
      updatedAt: null,
      lastCacheRestoreId: "",
      restorePending: false,
      restoreId: ONE_TIME_CACHE_RESTORE_ID,
    };
  }
  const version = typeof doc.version === "number" && doc.version > 0 ? doc.version : 1;
  const updatedAt = doc.updatedAt ? new Date(doc.updatedAt) : new Date(0);
  const etag = computeDataEtag(version, updatedAt);
  const lastCacheRestoreId =
    typeof doc.lastCacheRestoreId === "string" ? doc.lastCacheRestoreId : "";
  const restorePending =
    Boolean(ONE_TIME_CACHE_RESTORE_ID) && lastCacheRestoreId !== ONE_TIME_CACHE_RESTORE_ID;

  return {
    found: true,
    data: doc.data,
    version,
    etag,
    updatedAt: doc.updatedAt ? updatedAt.toISOString() : null,
    lastCacheRestoreId,
    restorePending,
    restoreId: ONE_TIME_CACHE_RESTORE_ID,
    summary: buildServerDataSummary(doc.data),
  };
}

export async function safeSaveToMongo(
  cleanPayload: any,
  options: {
    baseVersion?: number | null;
    forceReplace?: boolean;
    oneTimeCacheRestoreId?: string;
    reason?: string;
    actorEmail?: string;
  } = {}
): Promise<
  | { ok: true; version: number; etag: string; savedAt: string; restoredOneTime?: boolean }
  | { ok: false; status: number; code: string; error: string; currentVersion: number; currentEtag: string }
> {
  const existingDoc = await EletroflowModel.findOne({ key: "eletroflow_data" }).maxTimeMS(8000).lean();
  const forceReplace = options.forceReplace === true;
  const requestedRestoreId =
    typeof options.oneTimeCacheRestoreId === "string" ? options.oneTimeCacheRestoreId.trim() : "";
  const isOneTimeRestoreRequest =
    Boolean(ONE_TIME_CACHE_RESTORE_ID) && requestedRestoreId === ONE_TIME_CACHE_RESTORE_ID;

  if (existingDoc && existingDoc.data) {
    const existingVersion =
      typeof existingDoc.version === "number" && existingDoc.version > 0 ? existingDoc.version : 1;
    const existingEtag = computeDataEtag(existingVersion, existingDoc.updatedAt);
    const existingRestoreId =
      typeof existingDoc.lastCacheRestoreId === "string" ? existingDoc.lastCacheRestoreId : "";
    const restoreIsArmed =
      Boolean(ONE_TIME_CACHE_RESTORE_ID) && existingRestoreId !== ONE_TIME_CACHE_RESTORE_ID;

    if (isOneTimeRestoreRequest) {
      if (!restoreIsArmed) {
        return {
          ok: false,
          status: 409,
          code: "ALREADY_RESTORED",
          error: "A restauração única do cache já foi concluída. O aplicativo já está operando normalmente.",
          currentVersion: existingVersion,
          currentEtag: existingEtag,
        };
      }

      if (!isAuthorizedAdminEmail(options.actorEmail || "", existingDoc.data)) {
        return {
          ok: false,
          status: 403,
          code: "UNAUTHORIZED_RESTORE",
          error: "Apenas um administrador autenticado pode confirmar a restauração única do SGBD.",
          currentVersion: existingVersion,
          currentEtag: existingEtag,
        };
      }

      if (
        !Array.isArray(cleanPayload.vehicles) ||
        cleanPayload.vehicles.length === 0 ||
        !Array.isArray(cleanPayload.transactions) ||
        cleanPayload.transactions.length === 0
      ) {
        return {
          ok: false,
          status: 400,
          code: "EMPTY_RESTORE_CACHE",
          error: "Cache do navegador vazio ou incompleto. Restauração bloqueada para proteger o SGBD.",
          currentVersion: existingVersion,
          currentEtag: existingEtag,
        };
      }
    } else if (restoreIsArmed) {
      return {
        ok: false,
        status: 409,
        code: "RESTORE_PENDING",
        error: "Restauração única do cache está aguardando confirmação. Nenhuma outra gravação é permitida até a conclusão.",
        currentVersion: existingVersion,
        currentEtag: existingEtag,
      };
    }

    if (!forceReplace && !isOneTimeRestoreRequest) {
      if (options.baseVersion === null || options.baseVersion === undefined || !Number.isFinite(Number(options.baseVersion))) {
        return {
          ok: false,
          status: 409,
          code: "MISSING_BASE_VERSION",
          error: "Versão base ausente. Recarregue os dados do servidor antes de salvar.",
          currentVersion: existingVersion,
          currentEtag: existingEtag,
        };
      }

      if (Number(options.baseVersion) !== existingVersion) {
        return {
          ok: false,
          status: 409,
          code: "VERSION_CONFLICT",
          error: `Conflito de versão: cliente na v${options.baseVersion}, servidor na v${existingVersion}.`,
          currentVersion: existingVersion,
          currentEtag: existingEtag,
        };
      }
    }

    const guard = checkDataLossGuard(existingDoc.data, cleanPayload, forceReplace || isOneTimeRestoreRequest);
    if (!guard.allowed) {
      return {
        ok: false,
        status: 409,
        code: "DATA_LOSS_GUARD",
        error: guard.reason || "Operação bloqueada pela proteção anti-sobrescrita.",
        currentVersion: existingVersion,
        currentEtag: existingEtag,
      };
    }

    // Save automatic rolling snapshot of the previous state before overwriting
    try {
      await EletroflowSnapshotModel.create({
        sourceKey: "eletroflow_data",
        version: existingVersion,
        savedAt: new Date(),
        reason: isOneTimeRestoreRequest
          ? "before-one-time-cache-restore"
          : options.reason || (forceReplace ? "before-force-replace" : "before-update"),
        actorEmail: options.actorEmail || "",
        txCount: Array.isArray(existingDoc.data.transactions) ? existingDoc.data.transactions.length : 0,
        vehiclesCount: Array.isArray(existingDoc.data.vehicles) ? existingDoc.data.vehicles.length : 0,
        rentalsCount: Array.isArray(existingDoc.data.rentals) ? existingDoc.data.rentals.length : 0,
        cashEstimate: estimateCashFromPayload(existingDoc.data),
        data: existingDoc.data,
      });

      // Prune snapshots beyond MAX_SNAPSHOTS
      const oldSnapshots = await EletroflowSnapshotModel.find({ sourceKey: "eletroflow_data" })
        .sort({ savedAt: -1 })
        .skip(MAX_SNAPSHOTS)
        .select("_id")
        .maxTimeMS(5000)
        .lean();
      if (oldSnapshots.length > 0) {
        await EletroflowSnapshotModel.deleteMany({
          _id: { $in: oldSnapshots.map((s: any) => s._id) },
        }).maxTimeMS(5000);
      }
    } catch (snapErr) {
      console.warn("[Database] Non-fatal snapshot archive error:", snapErr);
    }

    const nextVersion = existingVersion + 1;
    const now = new Date();

    // Atomic compare-and-swap update so concurrent writes or double restores cannot race
    const filter: any = { key: "eletroflow_data" };
    const setPayload: any = { data: cleanPayload, version: nextVersion, updatedAt: now };

    if (isOneTimeRestoreRequest) {
      filter.lastCacheRestoreId = { $ne: ONE_TIME_CACHE_RESTORE_ID };
      setPayload.lastCacheRestoreId = ONE_TIME_CACHE_RESTORE_ID;
    } else if (!forceReplace) {
      filter.$or = [{ version: existingVersion }, ...(existingVersion === 1 ? [{ version: { $exists: false } }] : [])];
    }

    const updated = await EletroflowModel.findOneAndUpdate(
      filter,
      { $set: setPayload },
      { new: true }
    )
      .maxTimeMS(8000)
      .lean();

    if (!updated) {
      const latest = await safeLoadFromMongo();
      return {
        ok: false,
        status: 409,
        code: isOneTimeRestoreRequest ? "ALREADY_RESTORED" : "VERSION_CONFLICT",
        error: isOneTimeRestoreRequest
          ? "A restauração única já foi executada por outro dispositivo. Sincronizando dados válidos."
          : "Outra atualização ocorreu simultaneamente. Sincronizando dados mais recentes.",
        currentVersion: latest.version,
        currentEtag: latest.etag,
      };
    }

    const finalUpdatedAt = updated.updatedAt ? new Date(updated.updatedAt) : now;
    return {
      ok: true,
      version: nextVersion,
      etag: computeDataEtag(nextVersion, finalUpdatedAt),
      savedAt: finalUpdatedAt.toISOString(),
      restoredOneTime: isOneTimeRestoreRequest,
    };
  }

  // First-ever write to empty MongoDB
  const now = new Date();
  const created = await EletroflowModel.findOneAndUpdate(
    { key: "eletroflow_data" },
    {
      $set: {
        data: cleanPayload,
        version: 1,
        lastCacheRestoreId: ONE_TIME_CACHE_RESTORE_ID,
        updatedAt: now,
      },
    },
    { upsert: true, new: true }
  )
    .maxTimeMS(8000)
    .lean();

  const finalUpdatedAt = created?.updatedAt ? new Date(created.updatedAt) : now;
  return {
    ok: true,
    version: 1,
    etag: computeDataEtag(1, finalUpdatedAt),
    savedAt: finalUpdatedAt.toISOString(),
    restoredOneTime: isOneTimeRestoreRequest,
  };
}

export async function listMongoSnapshots(limit = 20) {
  const safeLimit = Math.max(1, Math.min(50, limit));
  return EletroflowSnapshotModel.find({ sourceKey: "eletroflow_data" })
    .sort({ savedAt: -1 })
    .limit(safeLimit)
    .select("_id version savedAt reason actorEmail txCount vehiclesCount rentalsCount cashEstimate")
    .maxTimeMS(5000)
    .lean();
}

export async function inspectMongoInventory() {
  const db = mongoose.connection.db;
  if (!db) return { collections: [], docs: [] };
  const cols = await db.listCollections().toArray();
  const collectionNames = cols.map((c: any) => c.name);
  const docs = await EletroflowModel.find({})
    .select("key version updatedAt")
    .maxTimeMS(5000)
    .lean();
  const counts: Record<string, number> = {};
  for (const name of collectionNames) {
    try {
      counts[name] = await db.collection(name).countDocuments();
    } catch {
      counts[name] = -1;
    }
  }
  return { collections: collectionNames, counts, docs };
}

