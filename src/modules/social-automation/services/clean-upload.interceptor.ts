import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { promises as fs } from 'fs';
import { from, Observable, switchMap, throwError } from 'rxjs';
import { catchError } from 'rxjs/operators';

/** Deletes the uploaded file when the request is refused. List it before FileInterceptor, so it sees every error. */
@Injectable()
export class CleanUploadInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest<{ file?: { path?: string } }>();
    return next.handle().pipe(
      catchError((err: unknown) => {
        const path = req.file?.path;
        return from(path ? fs.rm(path, { force: true }).catch(() => undefined) : Promise.resolve()).pipe(
          switchMap(() => throwError(() => err)),
        );
      }),
    );
  }
}
