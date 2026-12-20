import http from "http";
import crypto from "crypto";
import express from "express";
import path from "path";
import fs from "fs";
import { createServer as createViteServer } from "vite";
import dotenv from "dotenv";
import {
  connectToDatabase,
  getDbDiagnostics,
  safeLoadFromMongo,
  safeSaveToMongo,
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
} from "./src/db/mongodb";
import {
  attachSkywalkerLiveWebSocket,
  handleSkywalkerChatStream,
  handleSkywalkerVoiceTurn,
} from "./src/server/skywalkerEngine";

dotenv.config();

async function startServer() {
  const app = express();
  const PORT = 3000;
  const BACKUP_PATH = path.join(process.cwd(), "db_backup.json");
  let localFallbackEtag = '"local_' + Date.now() + '"';
  let memoryCache: any = null;

  // NEVER preload stale db_backup.json into memoryCache when MongoDB Atlas is configured
  if (!process.env.MONGODB_URI && fs.existsSync(BACKUP_PATH)) {
    try {
      memoryCache = JSON.parse(fs.readFileSync(BACKUP_PATH, "utf-8"));
    } catch (e) {}
  }

  // Universal CORS & headers
  app.use((req, res, next) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Origin, X-Requested-With, Content-Type, Accept, Authorization, ETag, If-None-Match, If-Match, x-data-version, x-base-version, x-user-email, Cache-Control"
    );
    res.setHeader("Access-Control-Expose-Headers", "ETag, X-Data-Version, X-Data-Source");
    if (req.method === "OPTIONS") {
      return res.status(200).end();
    }
    next();
  });

  // Parse JSON bodies with limit size to avoid overflows
  app.use(express.json({ limit: "50mb" }));

  // API endpoints
  app.get("/api/db-status", async (req, res) => {
    try {
      await connectToDatabase();
      const diagnostics = getDbDiagnostics();
      return res.json(diagnostics);
    } catch (e: any) {
      return res.json({
        connected: false,
        uriConfigured: !!process.env.MONGODB_URI,
        uriMasked: "Error",
        lastError: e?.message || String(e),
        readyState: 0,
      });
    }
  });

  app.get("/api/snapshots", async (req, res) => {
    try {
      if (!process.env.MONGODB_URI) {
        return res.json({ snapshots: [], inventory: { collections: [], counts: {}, docs: [] } });
      }
      const dbConnected = await connectToDatabase();
      if (!dbConnected) {
        return res.status(503).json({ error: "Banco de dados indisponível.", snapshots: [] });
      }
      const [snapshots, inventory] = await Promise.all([
        listMongoSnapshots(20),
        inspectMongoInventory(),
      ]);
      return res.json({ snapshots, inventory });
    } catch (e: any) {
      return res.status(500).json({ error: "Erro ao consultar histórico de snapshots.", snapshots: [] });
    }
  });

  const timingSafeCompare = (a: string, b: string): boolean => {
    const bufA = Buffer.from(a, "utf8");
    const bufB = Buffer.from(b, "utf8");
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
  };

  app.get("/api/daily-backups", async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      if (!process.env.MONGODB_URI) {
        return res.status(503).json({ ok: false, error: "MONGODB_URI não configurada no servidor." });
      }
      const dbConnected = await connectToDatabase();
      if (!dbConnected) {
        return res.status(503).json({ ok: false, error: "MongoDB temporariamente indisponível." });
      }

      const actorEmail =
        typeof req.headers["x-user-email"] === "string"
          ? req.headers["x-user-email"].trim().slice(0, 120)
          : "";

      const isCronTrigger =
        String(req.query?.cron || "") === "1" || Boolean(req.headers["x-vercel-cron"]);

      if (isCronTrigger) {
        const cronSecret = (process.env.CRON_SECRET || "").trim();
        const authHeader = String(req.headers["authorization"] || "").trim();
        const cronHeaderValid = cronSecret
          ? timingSafeCompare(authHeader, `Bearer ${cronSecret}`)
          : Boolean(req.headers["x-vercel-cron"]);
        const cronOk = cronHeaderValid || (actorEmail ? await verifyAdminInMongo(actorEmail) : false);
        if (!cronOk) {
          return res.status(401).json({ ok: false, error: "Não autorizado para disparar cron de backup." });
        }

        const result = await ensureDailyBackup({
          forceUpdateToday: true,
          source: "vercel-cron",
          actorEmail: actorEmail || "vercel-cron",
        });
        return res.status(result.ok ? 200 : 409).json({
          ...result,
          maxDays: MAX_DAILY_BACKUPS,
          todayKey: getBrasiliaDateKey(),
        });
      }

      const isAdmin = await verifyAdminInMongo(actorEmail);
      if (!isAdmin) {
        return res.status(403).json({ ok: false, error: "Acesso restrito a administradores autorizados." });
      }

      const downloadDate = typeof req.query?.download === "string" ? req.query.download.trim() : "";
      if (downloadDate) {
        if (!isValidDailyBackupDateKey(downloadDate)) {
          return res.status(400).json({ ok: false, error: "Formato de data inválido (esperado YYYY-MM-DD)." });
        }
        const backup = await getDailyBackupByDate(downloadDate);
        if (!backup || !backup.data) {
          return res.status(404).json({ ok: false, error: `Backup diário de ${downloadDate} não encontrado.` });
        }
        res.setHeader("Content-Type", "application/json; charset=utf-8");
        res.setHeader(
          "Content-Disposition",
          `attachment; filename="eletroflow_backup_${downloadDate}.json"`
        );
        return res.status(200).send(JSON.stringify(backup.data, null, 2));
      }

      await ensureDailyBackup({
        forceUpdateToday: false,
        source: "auto-daily",
        actorEmail,
      });
      const backups = await listDailyBackups();
      return res.json({
        ok: true,
        maxDays: MAX_DAILY_BACKUPS,
        todayKey: getBrasiliaDateKey(),
        backups,
      });
    } catch (e: any) {
      console.error("[DailyBackups] GET error:", e);
      return res.status(500).json({ ok: false, error: "Erro ao consultar backups diários." });
    }
  });

  app.post("/api/daily-backups", async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      if (!process.env.MONGODB_URI) {
        return res.status(503).json({ ok: false, error: "MONGODB_URI não configurada no servidor." });
      }
      const dbConnected = await connectToDatabase();
      if (!dbConnected) {
        return res.status(503).json({ ok: false, error: "MongoDB temporariamente indisponível." });
      }

      const actorEmail =
        typeof req.headers["x-user-email"] === "string"
          ? req.headers["x-user-email"].trim().slice(0, 120)
          : "";
      const isAdmin = await verifyAdminInMongo(actorEmail);
      if (!isAdmin) {
        return res.status(403).json({ ok: false, error: "Acesso restrito a administradores autorizados." });
      }

      const body = req.body && typeof req.body === "object" ? req.body : {};
      const action = typeof body.action === "string" ? body.action.trim() : "";

      if (action === "create_now") {
        const result = await ensureDailyBackup({
          forceUpdateToday: true,
          source: "manual",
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

      if (action === "restore") {
        const dateKey = typeof body.dateKey === "string" ? body.dateKey.trim() : "";
        const restored = await restoreFromDailyBackup(dateKey, actorEmail);
        if (!restored.ok) {
          const err = restored as Extract<typeof restored, { ok: false }>;
          return res.status(err.status).json({ ok: false, error: err.error });
        }
        const okRestored = restored as Extract<typeof restored, { ok: true }>;
        memoryCache = okRestored.restoredData;
        try {
          fs.writeFileSync(BACKUP_PATH, JSON.stringify(okRestored.restoredData, null, 2), "utf-8");
        } catch (fsErr) {
          console.warn("[DailyBackups] Local disk replica write error:", fsErr);
        }
        res.setHeader("ETag", okRestored.etag);
        res.setHeader("X-Data-Version", String(okRestored.version));
        return res.json({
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
      console.error("[DailyBackups] POST error:", e);
      return res.status(500).json({ ok: false, error: "Erro interno ao processar backup diário." });
    }
  });

  app.get("/api/load-data", async (req, res) => {
    res.setHeader("Cache-Control", "no-cache");
    const mongoConfigured = !!process.env.MONGODB_URI;
    const clientEtag = normalizeEtag(
      (req.headers["if-none-match"] as string) || (req.headers["x-data-version"] as string)
    );

    if (mongoConfigured) {
      try {
        const dbConnected = await connectToDatabase();
        if (!dbConnected) {
          // CRITICAL: Never silently serve stale db_backup.json when MongoDB is configured!
          res.setHeader("X-Data-Source", "db-unavailable");
          return res.status(503).json({
            error: "Banco de dados MongoDB temporariamente indisponível. Modo somente leitura ativado para proteger seus dados.",
            code: "DB_UNAVAILABLE",
            isFallback: true,
          });
        }

        const loaded = await safeLoadFromMongo();
        if (!loaded.found) {
          res.setHeader("ETag", loaded.etag);
          res.setHeader("X-Data-Version", "0");
          res.setHeader("X-Data-Source", "mongodb");
          return res.json({ status: "empty" });
        }

        if (loaded.restorePending) {
          res.setHeader("Cache-Control", "no-store");
          res.setHeader("X-Data-Source", "restore-pending");
          return res.json({
            status: "cache_restore_pending",
            restoreId: loaded.restoreId,
            serverSummary: loaded.summary,
          });
        }

        memoryCache = loaded.data;
        res.setHeader("ETag", loaded.etag);
        res.setHeader("X-Data-Version", String(loaded.version));
        res.setHeader("X-Data-Source", "mongodb");

        if (clientEtag && clientEtag === normalizeEtag(loaded.etag)) {
          return res.status(304).end();
        }

        return res.json(loaded.data);
      } catch (mongoErr) {
        console.error("[Database] MongoDB read failed (refusing stale fallback):", mongoErr);
        res.setHeader("X-Data-Source", "db-unavailable");
        return res.status(503).json({
          error: "Falha temporária na leitura do MongoDB. Nenhum arquivo antigo foi servido para evitar sobrescrita.",
          code: "DB_UNAVAILABLE",
          isFallback: true,
        });
      }
    }

    // Pure offline dev mode (no MONGODB_URI configured)
    res.setHeader("ETag", localFallbackEtag);
    res.setHeader("X-Data-Version", "1");
    res.setHeader("X-Data-Source", "local-fallback");

    if (clientEtag && clientEtag === normalizeEtag(localFallbackEtag)) {
      return res.status(304).end();
    }

    if (fs.existsSync(BACKUP_PATH)) {
      try {
        const data = fs.readFileSync(BACKUP_PATH, "utf-8");
        const parsed = JSON.parse(data);
        memoryCache = parsed;
        return res.json(parsed);
      } catch (readErr) {
        console.warn("[Database] Local file read error:", readErr);
      }
    }

    if (memoryCache) {
      return res.json(memoryCache);
    }

    return res.json({ status: "empty" });
  });

  app.post("/api/save-data", async (req, res) => {
    try {
      const rawBody = req.body;
      const meta = rawBody && typeof rawBody === "object" ? rawBody._meta : undefined;
      const validation = validatePayloadShape(rawBody);
      if (!validation.valid || !validation.cleanPayload) {
        return res.status(400).json({
          status: "error",
          code: "INVALID_PAYLOAD",
          error: validation.error || "Payload inválido.",
        });
      }

      const cleanPayload = validation.cleanPayload;
      const headerVersion = req.headers["x-base-version"];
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
        typeof meta?.oneTimeCacheRestoreId === "string" ? meta.oneTimeCacheRestoreId.slice(0, 80) : undefined;
      const reason = typeof meta?.reason === "string" ? meta.reason.slice(0, 80) : "client-save";
      const actorEmail =
        typeof req.headers["x-user-email"] === "string" ? req.headers["x-user-email"].slice(0, 120) : "";

      if (process.env.MONGODB_URI) {
        const dbConnected = await connectToDatabase();
        if (!dbConnected) {
          return res.status(503).json({
            status: "error",
            code: "DB_UNAVAILABLE",
            error: "MongoDB indisponível no momento. Alteração não gravada para evitar dessincronização.",
          });
        }

        const result = await safeSaveToMongo(cleanPayload, {
          baseVersion,
          forceReplace,
          oneTimeCacheRestoreId,
          reason,
          actorEmail,
        });

        if (!result.ok) {
          const conflict = result as Extract<typeof result, { ok: false }>;
          res.setHeader("ETag", conflict.currentEtag);
          res.setHeader("X-Data-Version", String(conflict.currentVersion));
          return res.status(conflict.status).json({
            status: "conflict",
            code: conflict.code,
            error: conflict.error,
            currentVersion: conflict.currentVersion,
            currentEtag: conflict.currentEtag,
          });
        }

        const saved = result as Extract<typeof result, { ok: true }>;
        memoryCache = cleanPayload;

        // Keep local replica aligned ONLY after MongoDB confirms the write
        try {
          fs.writeFileSync(BACKUP_PATH, JSON.stringify(cleanPayload, null, 2), "utf-8");
        } catch (fsErr) {
          console.warn("[Database] Local disk replica write error:", fsErr);
        }

        res.setHeader("ETag", saved.etag);
        res.setHeader("X-Data-Version", String(saved.version));
        res.setHeader("X-Data-Source", "mongodb");
        return res.json({
          status: "success",
          version: saved.version,
          etag: saved.etag,
          savedAt: saved.savedAt,
          persistedTo: "MongoDB + Snapshot Seguro",
        });
      }

      // Pure offline local mode (no MONGODB_URI)
      localFallbackEtag = '"local_' + Date.now() + '"';
      memoryCache = cleanPayload;
      try {
        fs.writeFileSync(BACKUP_PATH, JSON.stringify(cleanPayload, null, 2), "utf-8");
      } catch (fsErr) {
        console.warn("[Database] Local disk write error:", fsErr);
      }

      res.setHeader("ETag", localFallbackEtag);
      res.setHeader("X-Data-Version", "1");
      res.setHeader("X-Data-Source", "local-fallback");
      return res.json({
        status: "success",
        version: 1,
        etag: localFallbackEtag,
        savedAt: new Date().toISOString(),
        persistedTo: "Local Backup",
      });
    } catch (e: any) {
      console.error("[Database] Error saving database:", e);
      return res.status(500).json({
        status: "error",
        code: "SAVE_FAILED",
        error: "Erro interno ao salvar dados no servidor.",
      });
    }
  });

  // Gestor IA (Skywalker) endpoint — Streaming Interactions API + On-Demand Tools + Google Search
  app.post("/api/gestor-ia/chat", async (req, res) => {
    return handleSkywalkerChatStream(req, res, () => memoryCache);
  });

  // Gestor IA (Skywalker) Serverless-Compatible Hands-Free Voice Turn endpoint (used on Vercel / iPhone PWA)
  app.post("/api/gestor-ia/voice-turn", async (req, res) => {
    return handleSkywalkerVoiceTurn(req, res, () => memoryCache);
  });

  // Serve static assets or mount Vite in development mode
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
      },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");

    app.use(
      express.static(distPath, {
        etag: true,
        lastModified: true,
        setHeaders: (res, filePath) => {
          if (filePath.endsWith(".html")) {
            res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
            res.setHeader("Pragma", "no-cache");
            res.setHeader("Expires", "0");
          } else {
            res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
          }
        },
      })
    );

    app.get("*", (req, res) => {
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
      res.setHeader("Pragma", "no-cache");
      res.setHeader("Expires", "0");
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  const httpServer = http.createServer(app);
  await attachSkywalkerLiveWebSocket(httpServer, () => memoryCache);

  httpServer.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
