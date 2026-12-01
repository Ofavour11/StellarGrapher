import { apiError } from "./api-error";
import { compressResponse } from "./compression";
import { logger } from "./logger";

/**
 * Wrap a route handler so that anything it throws becomes a structured 500, and
 * large responses are compressed. `decorate` adds route-specific headers (CORS)
 * to the 500, which the handler never got the chance to do itself.
 */
export function apiRoute<Rest extends unknown[]>(
  handler: (req: Request, ...rest: Rest) => Promise<Response>,
  decorate?: (req: Request, res: ReturnType<typeof apiError>) => Response
) {
  return async (req: Request, ...rest: Rest): Promise<Response> => {
    let res: Response;
    try {
      res = await handler(req, ...rest);
    } catch (err) {
      logger.error(`[api] unhandled error for ${new URL(req.url).pathname}`, err);
      const failure = apiError(500, "INTERNAL_ERROR", "Internal server error");
      res = decorate ? decorate(req, failure) : failure;
    }
    return compressResponse(req, res);
  };
}

/** A handler for the methods a route doesn't support; `allow` lists the ones it does. */
export function methodNotAllowed(allow: string) {
  return async () =>
    apiError(405, "METHOD_NOT_ALLOWED", `Method not allowed. Use ${allow}.`, {
      headers: { Allow: allow },
    });
}
