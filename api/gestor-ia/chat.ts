import { handleSkywalkerChatStream } from "../../src/server/skywalkerEngine.js";
import { connectToDatabase, safeLoadFromMongo } from "../../src/db/mongodb.js";

export default async function handler(req: any, res: any) {
  res.setHeader("Access-Control-Allow-Credentials", "true");
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST,OPTIONS");
  res.setHeader(
    "Access-Control-Allow-Headers",
    "X-CSRF-Token, X-Requested-With, Accept, Accept-Version, Content-Length, Content-MD5, Content-Type, Date, X-Api-Version, Authorization, ETag, If-None-Match, x-data-version, Cache-Control"
  );

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed. Use POST." });
  }

  try {
    let body = req.body;
    if (typeof body === "string") {
      try {
        body = JSON.parse(body);
        req.body = body;
      } catch {}
    }

    let serverData: any = null;
    try {
      const hasClientData =
        body &&
        typeof body === "object" &&
        ((body.liveData && Array.isArray(body.liveData.vehicles)) ||
          (body.context && Array.isArray(body.context.vehicles)));
      if (!hasClientData && process.env.MONGODB_URI) {
        const connected = await connectToDatabase();
        if (connected) {
          const loaded = await safeLoadFromMongo();
          if (loaded.found) serverData = loaded.data;
        }
      }
    } catch {}

    return await handleSkywalkerChatStream(req, res, () => serverData);
  } catch (err: any) {
    console.error("[Vercel chat fatal error]:", err);
    if (!res.headersSent) {
      return res.status(500).json({
        reply: `Erro interno no Gestor IA: ${err?.message || String(err)}`,
        functionCalls: [],
        sources: [],
        errorNotice: true,
      });
    }
  }
}
