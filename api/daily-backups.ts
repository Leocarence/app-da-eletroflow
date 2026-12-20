import { handleDailyBackupsController } from '../src/server/apiControllers.js';

export default async function handler(req: any, res: any) {
  return handleDailyBackupsController(req, res);
}
