import { handleDbStatusController } from '../src/server/apiControllers.js';

export default async function handler(req: any, res: any) {
  return handleDbStatusController(req, res);
}
