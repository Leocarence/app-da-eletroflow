import {
  connectToDatabase,
  safeSaveToMongo,
  validatePayloadShape,
} from '../src/db/mongodb.js';

export default async function handler(req: any, res: any) {
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST,OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, ETag, If-None-Match, If-Match, x-data-version, x-base-version, x-user-email'
  );
  res.setHeader('Access-Control-Expose-Headers', 'ETag, X-Data-Version, X-Data-Source');

  if (req.method === 'OPTIONS') {
    res.status(200).end();
    return;
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed. Use POST.' });
  }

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

    if (!process.env.MONGODB_URI) {
      return res.status(503).json({
        status: 'error',
        code: 'DB_UNCONFIGURED',
        error: 'MONGODB_URI não configurada no servidor.',
      });
    }

    const dbConnected = await connectToDatabase();
    if (!dbConnected) {
      return res.status(503).json({
        status: 'error',
        code: 'DB_UNAVAILABLE',
        error: 'MongoDB indisponível no momento. Alteração não gravada.',
      });
    }

    const headerVersion = req.headers?.['x-base-version'];
    const baseVersionRaw =
      meta?.baseVersion !== undefined && meta?.baseVersion !== null
        ? meta.baseVersion
        : headerVersion !== undefined
        ? Number(headerVersion)
        : null;
    const baseVersion =
      baseVersionRaw !== null && Number.isFinite(Number(baseVersionRaw))
        ? Number(baseVersionRaw)
        : null;
    const forceReplace = meta?.forceReplace === true;
    const oneTimeCacheRestoreId =
      typeof meta?.oneTimeCacheRestoreId === 'string' ? meta.oneTimeCacheRestoreId.slice(0, 80) : undefined;
    const reason = typeof meta?.reason === 'string' ? meta.reason.slice(0, 80) : 'client-save';
    const actorEmail =
      typeof req.headers?.['x-user-email'] === 'string'
        ? req.headers['x-user-email'].slice(0, 120)
        : '';

    const result = await safeSaveToMongo(validation.cleanPayload, {
      baseVersion,
      forceReplace,
      oneTimeCacheRestoreId,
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
    res.setHeader('ETag', saved.etag);
    res.setHeader('X-Data-Version', String(saved.version));
    res.setHeader('X-Data-Source', 'mongodb');

    return res.status(200).json({
      status: 'success',
      version: saved.version,
      etag: saved.etag,
      savedAt: saved.savedAt,
      persistedTo: 'MongoDB Atlas + Snapshot Seguro',
    });
  } catch (error: any) {
    console.error('Vercel save-data api error:', error);
    return res.status(500).json({
      status: 'error',
      code: 'SAVE_FAILED',
      error: 'Erro interno ao salvar dados no MongoDB.',
    });
  }
}
