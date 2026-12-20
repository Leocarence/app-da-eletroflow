import crypto from 'crypto';
import {
  connectToDatabase,
  ensureDailyBackup,
  getBrasiliaDateKey,
  getDailyBackupByDate,
  isValidDailyBackupDateKey,
  listDailyBackups,
  MAX_DAILY_BACKUPS,
  restoreFromDailyBackup,
  verifyAdminInMongo,
} from '../src/db/mongodb.js';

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
  // When CRON_SECRET is not configured, accept Vercel's native Cron header
  const vercelCronHeader = req.headers?.['x-vercel-cron'];
  return vercelCronHeader === '1' || vercelCronHeader === 'true' || Boolean(vercelCronHeader);
}

export default async function handler(req: any, res: any) {
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, Authorization, x-user-email, Cache-Control'
  );
  res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, ETag, X-Data-Version');
  res.setHeader('Cache-Control', 'no-store');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed. Use GET or POST.' });
  }

  try {
    if (!process.env.MONGODB_URI) {
      return res.status(503).json({
        ok: false,
        error: 'MONGODB_URI não configurada no servidor.',
      });
    }

    const dbConnected = await connectToDatabase();
    if (!dbConnected) {
      return res.status(503).json({
        ok: false,
        error: 'MongoDB temporariamente indisponível.',
      });
    }

    const actorEmail =
      typeof req.headers?.['x-user-email'] === 'string'
        ? req.headers['x-user-email'].trim().slice(0, 120)
        : '';

    // 1) Scheduled Vercel Cron trigger: GET /api/daily-backups?cron=1
    const isCronTrigger =
      req.method === 'GET' &&
      (String(req.query?.cron || '') === '1' || Boolean(req.headers?.['x-vercel-cron']));

    if (isCronTrigger) {
      const cronOk = isAuthorizedCronRequest(req) || (actorEmail ? await verifyAdminInMongo(actorEmail) : false);
      if (!cronOk) {
        return res.status(401).json({
          ok: false,
          error: 'Não autorizado para disparar o cron de backup diário.',
        });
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

    // All non-cron operations require verified admin privileges
    const isAdmin = await verifyAdminInMongo(actorEmail);
    if (!isAdmin) {
      return res.status(403).json({
        ok: false,
        error: 'Acesso restrito a administradores autorizados.',
      });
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

      // Ensure today's backup slot exists when opening the panel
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
        return res.status(err.status).json({
          ok: false,
          error: err.error,
        });
      }
      const okRestored = restored as Extract<typeof restored, { ok: true }>;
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

    return res.status(400).json({
      ok: false,
      error: 'Ação inválida. Use "create_now" ou "restore".',
    });
  } catch (error: any) {
    console.error('[DailyBackups API] Error:', error);
    return res.status(500).json({
      ok: false,
      error: 'Erro interno ao processar backups diários.',
    });
  }
}
