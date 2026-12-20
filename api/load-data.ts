import { handleLoadDataController } from '../src/server/apiControllers.js';

export default async function handler(req: any, res: any) {
  return handleLoadDataController(req, res);
}
