import type { NextFunction, Request, Response } from 'express';

/**
 * Answers a body the parser refused with its real status (API-01). Without this, the static-file
 * library's error handler turns every early error on an /api path into "404 Cannot POST", so a
 * too-large restore never showed "too large". Register right after json()/urlencoded().
 */
export function bodyParseErrorHandler(err: unknown, _req: Request, res: Response, next: NextFunction): void {
  const type = (err as { type?: string } | null)?.type;
  if (type === 'entity.too.large') {
    res.status(413).json({
      statusCode: 413,
      error: 'Payload Too Large',
      message: 'The request body is larger than this server accepts (BODY_SIZE_LIMIT).',
    });
    return;
  }
  if (type === 'entity.parse.failed' || type === 'encoding.unsupported' || type === 'charset.unsupported') {
    res.status(400).json({ statusCode: 400, error: 'Bad Request', message: 'The request body is not valid JSON.' });
    return;
  }
  next(err);
}
