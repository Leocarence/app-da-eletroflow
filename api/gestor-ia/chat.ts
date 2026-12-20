import { handleSkywalkerChatStream } from "../../src/server/skywalkerEngine";
import { connectToDatabase, safeLoadFromMongo } from "../../src/db/mongodb";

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

  let serverData: any = null;
  try {
    const hasClientData =
      req.body &&
      typeof req.body === "object" &&
      ((req.body.liveData && Array.isArray(req.body.liveData.vehicles)) ||
        (req.body.context && Array.isArray(req.body.context.vehicles)));
    if (!hasClientData && process.env.MONGODB_URI) {
      const connected = await connectToDatabase();
      if (connected) {
        const loaded = await safeLoadFromMongo();
        if (loaded.found) serverData = loaded.data;
      }
    }
  } catch {}

  return handleSkywalkerChatStream(req, res, () => serverData);
}
