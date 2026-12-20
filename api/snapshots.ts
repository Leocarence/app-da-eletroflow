import { handleSnapshotsController } from '../src/server/apiControllers.js';

export default async function handler(req: any, res: any) {
  return handleSnapshotsController(req, res);
}
