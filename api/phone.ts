import type { IncomingMessage, ServerResponse } from "node:http";
import { phoneHttp } from "../server/phoneHttp.js";
export default function handler(req: IncomingMessage, res: ServerResponse) {
  return phoneHttp(req, res);
}
