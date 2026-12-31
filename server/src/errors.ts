/** An error whose message is safe and useful to show to the person using the app. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}
export const badRequest = (code: string, msg: string) => new ApiError(400, code, msg);
export const forbidden = (msg = "You don't have access to do that.") => new ApiError(403, "forbidden", msg);
export const notFound = (msg = "We couldn't find that.") => new ApiError(404, "not_found", msg);
export const conflict = (code: string, msg: string, extra?: Record<string, unknown>) => new ApiError(409, code, msg, extra);
export const planLimit = (msg: string) => new ApiError(402, "plan_limit", msg);
