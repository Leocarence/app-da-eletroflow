import http from "http";
import express from "express";
import path from "path";
import fs from "fs";
import { createServer as createViteServer } from "vite";
import dotenv from "dotenv";
import {
  handleDbStatusController,
  handleSnapshotsController,
  handleDailyBackupsController,
  handleLoadDataController,
  handleSaveDataController,
  handlePatchDataController,
  LocalRuntimeContext,
} from "./src/server/apiControllers";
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

  // Never preload stale db_backup.json into memoryCache when MongoDB Atlas is configured
  if (!process.env.MONGODB_URI && fs.existsSync(BACKUP_PATH)) {
    try {
      memoryCache = JSON.parse(fs.readFileSync(BACKUP_PATH, "utf-8"));
    } catch {}
  }

  const localCtx: LocalRuntimeContext = {
    backupPath: BACKUP_PATH,
    getMemoryCache: () => memoryCache,
    setMemoryCache: (data: any) => {
      memoryCache = data;
    },
    getLocalEtag: () => localFallbackEtag,
    bumpLocalEtag: () => {
      localFallbackEtag = '"local_' + Date.now() + '"';
      return localFallbackEtag;
    },
  };

  app.use(express.json({ limit: "50mb" }));

  // Unified data & admin API routes (100% shared with Vercel serverless handlers)
  app.all("/api/db-status", (req, res) => handleDbStatusController(req, res));
  app.all("/api/snapshots", (req, res) => handleSnapshotsController(req, res));
  app.all("/api/daily-backups", (req, res) => handleDailyBackupsController(req, res, localCtx));
  app.all("/api/load-data", (req, res) => handleLoadDataController(req, res, localCtx));
  app.all("/api/save-data", (req, res) => handleSaveDataController(req, res, localCtx));
  app.all("/api/patch-data", (req, res) => handlePatchDataController(req, res, localCtx));

  // Gestor IA (Skywalker) endpoints
  app.post("/api/gestor-ia/chat", (req, res) =>
    handleSkywalkerChatStream(req, res, () => memoryCache)
  );
  app.post("/api/gestor-ia/voice-turn", (req, res) =>
    handleSkywalkerVoiceTurn(req, res, () => memoryCache)
  );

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

    app.get("*", (_req, res) => {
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
