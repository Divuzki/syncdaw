import type { Logger } from "pino";
import type { Config } from "./config";
import type { Db } from "./db";
import type { Mailer } from "./mail";
import type { Realtime } from "./realtime";
import type { Storage } from "./storage";
import type { StudioProvider } from "./providers/types";
import type { Billing } from "./billing";

/** Everything a request handler needs. Tests swap parts of it. */
export interface Ctx {
  config: Config;
  db: Db;
  log: Logger;
  mail: Mailer;
  storage: Storage;
  studios: StudioProvider | null;
  billing: Billing | null;
  realtime: Realtime;
}
