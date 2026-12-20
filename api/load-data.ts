import {
  connectToDatabase,
  safeLoadFromMongo,
  normalizeEtag,
} from '../src/db/mongodb.js';

export default async function handler(req: any, res: any) {
  res.setHeader('Access-Control-Allow-Credentials', 'true');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, ETag, If-None-Match, If-Match, x-data-version, x-base-version, x-user-email'
  );
  res.setHeader('Access-Control-Expose-Headers', 'ETag, X-Data-Version, X-Data-Source');
  res.setHeader('Cache-Control', 'no-cache');

  if (req.method === 'OPTIONS') {
    res.status(200).end();
    return;
  }

  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed. Use GET.' });
  }

  try {
    if (!process.env.MONGODB_URI) {
      res.setHeader('X-Data-Source', 'db-unconfigured');
      return res.status(503).json({
        error: 'MONGODB_URI não configurada no ambiente de produção.',
        code: 'DB_UNCONFIGURED',
        isFallback: true,
      });
    }

    const dbConnected = await connectToDatabase();
    if (!dbConnected) {
      // CRITICAL: Never serve stale bundled db_backup.json on cold-start or transient MongoDB failures!
      res.setHeader('X-Data-Source', 'db-unavailable');
      return res.status(503).json({
        error: 'MongoDB temporariamente indisponível. Recarregue em instantes.',
        code: 'DB_UNAVAILABLE',
        isFallback: true,
      });
    }

    const loaded = await safeLoadFromMongo();
    if (!loaded.found) {
      res.setHeader('ETag', loaded.etag);
      res.setHeader('X-Data-Version', String(loaded.version));
      res.setHeader('X-Data-Source', 'mongodb');
      return res.status(200).json({ status: 'empty' });
    }

    if (loaded.restorePending) {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Data-Source', 'restore-pending');
      return res.status(200).json({
        status: 'cache_restore_pending',
        restoreId: loaded.restoreId,
        serverSummary: loaded.summary,
      });
    }

    res.setHeader('ETag', loaded.etag);
    res.setHeader('X-Data-Version', String(loaded.version));
    res.setHeader('X-Data-Source', 'mongodb');

    const clientEtag = normalizeEtag(
      req.headers?.['if-none-match'] || req.headers?.['x-data-version']
    );
    if (clientEtag && clientEtag === normalizeEtag(loaded.etag)) {
      return res.status(304).end();
    }

    return res.status(200).json(loaded.data);
  } catch (error: any) {
    console.error('Vercel load-data api error:', error);
    res.setHeader('X-Data-Source', 'db-unavailable');
    return res.status(503).json({
      error: 'Erro temporário ao ler dados do MongoDB.',
      code: 'DB_UNAVAILABLE',
      isFallback: true,
    });
  }
}
