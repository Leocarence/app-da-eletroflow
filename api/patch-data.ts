import { handlePatchDataController } from '../src/server/apiControllers.js';

export default async function handler(req: any, res: any) {
  return handlePatchDataController(req, res);
}
