import crypto from 'crypto';
import fs from 'fs';
import {
  connectToDatabase,
  getDbDiagnostics,
  safeLoadFromMongo,
  safeSaveToMongo,
  safePatchMongo,
  validatePayloadShape,
  normalizeEtag,
  listMongoSnapshots,
  inspectMongoInventory,
  ensureDailyBackup,
  listDailyBackups,
  getDailyBackupByDate,
  restoreFromDailyBackup,
  verifyAdminInMongo,
  isValidDailyBackupDateKey,
  getBrasiliaDateKey,
  MAX_DAILY_BACKUPS,
} from '../db/mongodb.js';

export interface LocalRuntimeContext {
  backupPath?: string;
  getMemoryCache?: () => any;
  setMemoryCache?: (data: any) => void;
  getLocalEtag?: () => string;
  bumpLocalEtag?: () => string;
}

export function applyStandardApiCors(res: any, methods: string) {
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', methods);
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Origin, X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, Authorization, ETag, If-None-Match, If-Match, x-data-version, x-base-version, x-user-email, Cache-Control'
  );
  res.setHeader('Access-Control-Expose-Headers', 'ETag, X-Data-Version, X-Data-Source, Content-Disposition');
}

function timingSafeCompare(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function isAuthorizedCronRequest(req: any): boolean {
  const cronSecret = (process.env.CRON_SECRET || '').trim();
  const authHeader = String(req.headers?.['authorization'] || '').trim();
  if (cronSecret) {
    return timingSafeCompare(authHeader, `Bearer ${cronSecret}`);
  }
  const vercelCronHeader = req.headers?.['x-vercel-cron'];
  return vercelCronHeader === '1' || vercelCronHeader === 'true' || Boolean(vercelCronHeader);
}

function syncLocalDiskReplica(data: any, ctx?: LocalRuntimeContext) {
  if (!ctx) return;
  ctx.setMemoryCache?.(data);
  if (ctx.backupPath) {
    try {
      fs.writeFileSync(ctx.backupPath, JSON.stringify(data, null, 2), 'utf-8');
    } catch (fsErr) {
      console.warn('[Database] Local disk replica write error:', fsErr);
    }
  }
}

function extractActorEmail(req: any): string {
  return typeof req.headers?.['x-user-email'] === 'string'
    ? req.headers['x-user-email'].trim().slice(0, 120)
    : '';
}

function extractBaseVersion(req: any, meta: any): number | null {
  const headerVersion = req.headers?.['x-base-version'];
  const raw =
    meta?.baseVersion !== undefined && meta?.baseVersion !== null
      ? meta.baseVersion
      : headerVersion !== undefined
      ? Number(headerVersion)
      : null;
  return raw !== null && Number.isFinite(Number(raw)) ? Number(raw) : null;
}

export async function handleDbStatusController(req: any, res: any) {
  applyStandardApiCors(res, 'GET,OPTIONS');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed. Use GET.' });

  try {
    await connectToDatabase();
    return res.status(200).json(getDbDiagnostics());
  } catch (e: any) {
    return res.status(200).json({
      connected: false,
      uriConfigured: !!process.env.MONGODB_URI,
      uriMasked: 'Error',
      lastError: e?.message || String(e),
      readyState: 0,
    });
  }
}

export async function handleSnapshotsController(req: any, res: any) {
  applyStandardApiCors(res, 'GET,OPTIONS');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed. Use GET.' });

  try {
    if (!process.env.MONGODB_URI) {
      return res.status(200).json({ snapshots: [], inventory: { collections: [], counts: {}, docs: [] } });
    }
    const dbConnected = await connectToDatabase();
    if (!dbConnected) {
      return res.status(503).json({ error: 'Banco de dados indisponível.', snapshots: [] });
    }
    const [snapshots, inventory] = await Promise.all([
      listMongoSnapshots(20),
      inspectMongoInventory(),
    ]);
    return res.status(200).json({ snapshots, inventory });
  } catch {
    return res.status(500).json({ error: 'Erro ao consultar histórico de snapshots.', snapshots: [] });
  }
}

export async function handleDailyBackupsController(req: any, res: any, ctx?: LocalRuntimeContext) {
  applyStandardApiCors(res, 'GET,POST,OPTIONS');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed. Use GET or POST.' });
  }

  try {
    if (!process.env.MONGODB_URI) {
      return res.status(503).json({ ok: false, error: 'MONGODB_URI não configurada no servidor.' });
    }
    const dbConnected = await connectToDatabase();
    if (!dbConnected) {
      return res.status(503).json({ ok: false, error: 'MongoDB temporariamente indisponível.' });
    }

    const actorEmail = extractActorEmail(req);

    // 1) Scheduled Cron trigger
    const isCronTrigger =
      req.method === 'GET' &&
      (String(req.query?.cron || '') === '1' || Boolean(req.headers?.['x-vercel-cron']));

    if (isCronTrigger) {
      const cronOk =
        isAuthorizedCronRequest(req) || (actorEmail ? await verifyAdminInMongo(actorEmail) : false);
      if (!cronOk) {
        return res.status(401).json({ ok: false, error: 'Não autorizado para disparar cron de backup.' });
      }
      const result = await ensureDailyBackup({
        forceUpdateToday: true,
        source: 'vercel-cron',
        actorEmail: actorEmail || 'vercel-cron',
      });
      return res.status(result.ok ? 200 : 409).json({
        ...result,
        maxDays: MAX_DAILY_BACKUPS,
        todayKey: getBrasiliaDateKey(),
      });
    }

    const isAdmin = await verifyAdminInMongo(actorEmail);
    if (!isAdmin) {
      return res.status(403).json({ ok: false, error: 'Acesso restrito a administradores autorizados.' });
    }

    // 2) GET download or list
    if (req.method === 'GET') {
      const downloadDate = typeof req.query?.download === 'string' ? req.query.download.trim() : '';
      if (downloadDate) {
        if (!isValidDailyBackupDateKey(downloadDate)) {
          return res.status(400).json({ ok: false, error: 'Formato de data inválido (esperado YYYY-MM-DD).' });
        }
        const backup = await getDailyBackupByDate(downloadDate);
        if (!backup || !backup.data) {
          return res.status(404).json({ ok: false, error: `Backup diário de ${downloadDate} não encontrado.` });
        }
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="eletroflow_backup_${downloadDate}.json"`
        );
        return res.status(200).send(JSON.stringify(backup.data, null, 2));
      }

      await ensureDailyBackup({
        forceUpdateToday: false,
        source: 'auto-daily',
        actorEmail,
      });
      const backups = await listDailyBackups();
      return res.status(200).json({
        ok: true,
        maxDays: MAX_DAILY_BACKUPS,
        todayKey: getBrasiliaDateKey(),
        backups,
      });
    }

    // 3) POST actions: create_now | restore
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const action = typeof body.action === 'string' ? body.action.trim() : '';

    if (action === 'create_now') {
      const result = await ensureDailyBackup({
        forceUpdateToday: true,
        source: 'manual',
        actorEmail,
      });
      const backups = await listDailyBackups();
      return res.status(result.ok ? 200 : 409).json({
        ok: result.ok,
        result,
        error: result.error,
        maxDays: MAX_DAILY_BACKUPS,
        todayKey: getBrasiliaDateKey(),
        backups,
      });
    }

    if (action === 'restore') {
      const dateKey = typeof body.dateKey === 'string' ? body.dateKey.trim() : '';
      const restored = await restoreFromDailyBackup(dateKey, actorEmail);
      if (!restored.ok) {
        const err = restored as Extract<typeof restored, { ok: false }>;
        return res.status(err.status).json({ ok: false, error: err.error });
      }
      const okRestored = restored as Extract<typeof restored, { ok: true }>;
      syncLocalDiskReplica(okRestored.restoredData, ctx);
      res.setHeader('ETag', okRestored.etag);
      res.setHeader('X-Data-Version', String(okRestored.version));
      return res.status(200).json({
        ok: true,
        dateKey: okRestored.dateKey,
        version: okRestored.version,
        etag: okRestored.etag,
        savedAt: okRestored.savedAt,
        summary: okRestored.summary,
      });
    }

    return res.status(400).json({ ok: false, error: 'Ação inválida. Use "create_now" ou "restore".' });
  } catch (e: any) {
    console.error('[DailyBackups] Controller error:', e);
    return res.status(500).json({ ok: false, error: 'Erro interno ao processar backups diários.' });
  }
}

export async function handleLoadDataController(req: any, res: any, ctx?: LocalRuntimeContext) {
  applyStandardApiCors(res, 'GET,OPTIONS');
  res.setHeader('Cache-Control', 'no-cache');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed. Use GET.' });

  const clientEtag = normalizeEtag(
    (req.headers?.['if-none-match'] as string) || (req.headers?.['x-data-version'] as string)
  );

  if (process.env.MONGODB_URI) {
    try {
      const dbConnected = await connectToDatabase();
      if (!dbConnected) {
        res.setHeader('X-Data-Source', 'db-unavailable');
        return res.status(503).json({
          error: 'MongoDB temporariamente indisponível. Modo somente leitura ativado para proteger seus dados.',
          code: 'DB_UNAVAILABLE',
          isFallback: true,
        });
      }

      const loaded = await safeLoadFromMongo();
      if (!loaded.found) {
        res.setHeader('ETag', loaded.etag);
        res.setHeader('X-Data-Version', '0');
        res.setHeader('X-Data-Source', 'mongodb');
        return res.status(200).json({ status: 'empty' });
      }

      ctx?.setMemoryCache?.(loaded.data);
      res.setHeader('ETag', loaded.etag);
      res.setHeader('X-Data-Version', String(loaded.version));
      res.setHeader('X-Data-Source', 'mongodb');

      if (clientEtag && clientEtag === normalizeEtag(loaded.etag)) {
        return res.status(304).end();
      }

      return res.status(200).json(loaded.data);
    } catch (mongoErr) {
      console.error('[Database] MongoDB read failed:', mongoErr);
      res.setHeader('X-Data-Source', 'db-unavailable');
      return res.status(503).json({
        error: 'Falha temporária na leitura do MongoDB. Nenhum arquivo antigo foi servido para evitar sobrescrita.',
        code: 'DB_UNAVAILABLE',
        isFallback: true,
      });
    }
  }

  // Offline local dev fallback (only when MONGODB_URI is not configured)
  if (!ctx) {
    res.setHeader('X-Data-Source', 'db-unconfigured');
    return res.status(503).json({
      error: 'MONGODB_URI não configurada no ambiente de produção.',
      code: 'DB_UNCONFIGURED',
      isFallback: true,
    });
  }

  const localEtag = ctx.getLocalEtag ? ctx.getLocalEtag() : '"local_1"';
  res.setHeader('ETag', localEtag);
  res.setHeader('X-Data-Version', '1');
  res.setHeader('X-Data-Source', 'local-fallback');

  if (clientEtag && clientEtag === normalizeEtag(localEtag)) {
    return res.status(304).end();
  }

  if (ctx.backupPath && fs.existsSync(ctx.backupPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(ctx.backupPath, 'utf-8'));
      ctx.setMemoryCache?.(parsed);
      return res.status(200).json(parsed);
    } catch {}
  }

  const cached = ctx.getMemoryCache?.();
  if (cached) return res.status(200).json(cached);

  return res.status(200).json({ status: 'empty' });
}

export async function handleSaveDataController(req: any, res: any, ctx?: LocalRuntimeContext) {
  applyStandardApiCors(res, 'POST,OPTIONS');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed. Use POST.' });

  try {
    const rawBody = req.body;
    const meta = rawBody && typeof rawBody === 'object' ? rawBody._meta : undefined;
    const validation = validatePayloadShape(rawBody);
    if (!validation.valid || !validation.cleanPayload) {
      return res.status(400).json({
        status: 'error',
        code: 'INVALID_PAYLOAD',
        error: validation.error || 'Payload inválido.',
      });
    }

    const cleanPayload = validation.cleanPayload;
    const baseVersion = extractBaseVersion(req, meta);
    const forceReplace = meta?.forceReplace === true;
    const reason = typeof meta?.reason === 'string' ? meta.reason.slice(0, 80) : 'client-save';
    const actorEmail = extractActorEmail(req);

    if (process.env.MONGODB_URI) {
      const dbConnected = await connectToDatabase();
      if (!dbConnected) {
        return res.status(503).json({
          status: 'error',
          code: 'DB_UNAVAILABLE',
          error: 'MongoDB indisponível no momento. Alteração não gravada.',
        });
      }

      const result = await safeSaveToMongo(cleanPayload, {
        baseVersion,
        forceReplace,
        reason,
        actorEmail,
      });

      if (!result.ok) {
        const conflict = result as Extract<typeof result, { ok: false }>;
        res.setHeader('ETag', conflict.currentEtag);
        res.setHeader('X-Data-Version', String(conflict.currentVersion));
        return res.status(conflict.status).json({
          status: 'conflict',
          code: conflict.code,
          error: conflict.error,
          currentVersion: conflict.currentVersion,
          currentEtag: conflict.currentEtag,
        });
      }

      const saved = result as Extract<typeof result, { ok: true }>;
      syncLocalDiskReplica(cleanPayload, ctx);

      res.setHeader('ETag', saved.etag);
      res.setHeader('X-Data-Version', String(saved.version));
      res.setHeader('X-Data-Source', 'mongodb');
      return res.status(200).json({
        status: 'success',
        version: saved.version,
        etag: saved.etag,
        savedAt: saved.savedAt,
        persistedTo: 'MongoDB Atlas',
      });
    }

    if (!ctx) {
      return res.status(503).json({
        status: 'error',
        code: 'DB_UNCONFIGURED',
        error: 'MONGODB_URI não configurada no servidor.',
      });
    }

    const nextEtag = ctx.bumpLocalEtag ? ctx.bumpLocalEtag() : '"local_' + Date.now() + '"';
    syncLocalDiskReplica(cleanPayload, ctx);
    res.setHeader('ETag', nextEtag);
    res.setHeader('X-Data-Version', '1');
    res.setHeader('X-Data-Source', 'local-fallback');
    return res.status(200).json({
      status: 'success',
      version: 1,
      etag: nextEtag,
      savedAt: new Date().toISOString(),
      persistedTo: 'Local Backup',
    });
  } catch (error: any) {
    console.error('[Database] Save controller error:', error);
    return res.status(500).json({
      status: 'error',
      code: 'SAVE_FAILED',
      error: 'Erro interno ao salvar dados no servidor.',
    });
  }
}

export async function handlePatchDataController(req: any, res: any, ctx?: LocalRuntimeContext) {
  applyStandardApiCors(res, 'PATCH,OPTIONS');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'PATCH') return res.status(405).json({ error: 'Method not allowed. Use PATCH.' });

  try {
    const rawBody = req.body && typeof req.body === 'object' ? req.body : {};
    const patch = rawBody.patch;
    const meta = rawBody._meta;
    const baseVersion = extractBaseVersion(req, meta);
    const reason = typeof meta?.reason === 'string' ? meta.reason.slice(0, 80) : 'domain-patch';
    const actorEmail = extractActorEmail(req);

    if (process.env.MONGODB_URI) {
      const dbConnected = await connectToDatabase();
      if (!dbConnected) {
        return res.status(503).json({
          status: 'error',
          code: 'DB_UNAVAILABLE',
          error: 'MongoDB indisponível no momento. Alteração parcial não gravada.',
        });
      }

      const result = await safePatchMongo(patch, { baseVersion, reason, actorEmail });
      if (!result.ok) {
        const conflict = result as Extract<typeof result, { ok: false }>;
        res.setHeader('ETag', conflict.currentEtag);
        res.setHeader('X-Data-Version', String(conflict.currentVersion));
        return res.status(conflict.status).json({
          status: 'conflict',
          code: conflict.code,
          error: conflict.error,
          currentVersion: conflict.currentVersion,
          currentEtag: conflict.currentEtag,
        });
      }

      const saved = result as Extract<typeof result, { ok: true }>;
      syncLocalDiskReplica(saved.mergedData, ctx);

      res.setHeader('ETag', saved.etag);
      res.setHeader('X-Data-Version', String(saved.version));
      res.setHeader('X-Data-Source', 'mongodb');
      return res.status(200).json({
        status: 'success',
        version: saved.version,
        etag: saved.etag,
        savedAt: saved.savedAt,
        persistedTo: 'MongoDB Atlas (Patch Parcial)',
      });
    }

    if (!ctx) {
      return res.status(503).json({
        status: 'error',
        code: 'DB_UNCONFIGURED',
        error: 'MONGODB_URI não configurada no servidor.',
      });
    }

    const current = ctx.getMemoryCache?.() || {};
    const merged = { ...current, ...(patch && typeof patch === 'object' ? patch : {}) };
    const nextEtag = ctx.bumpLocalEtag ? ctx.bumpLocalEtag() : '"local_' + Date.now() + '"';
    syncLocalDiskReplica(merged, ctx);

    res.setHeader('ETag', nextEtag);
    res.setHeader('X-Data-Version', '1');
    res.setHeader('X-Data-Source', 'local-fallback');
    return res.status(200).json({
      status: 'success',
      version: 1,
      etag: nextEtag,
      savedAt: new Date().toISOString(),
      persistedTo: 'Local Backup (Patch)',
    });
  } catch (error: any) {
    console.error('[Database] Patch controller error:', error);
    return res.status(500).json({
      status: 'error',
      code: 'PATCH_FAILED',
      error: 'Erro interno ao gravar atualização parcial.',
    });
  }
}
