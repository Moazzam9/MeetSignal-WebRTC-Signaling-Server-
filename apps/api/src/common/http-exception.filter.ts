import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import type { ApiErrorResponse } from '@meetsignal/shared';

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    const rawStatus =
      (exception as { status?: unknown; statusCode?: unknown } | null)?.status ??
      (exception as { statusCode?: unknown } | null)?.statusCode;
    const clientHttpStatus =
      typeof rawStatus === 'number' && rawStatus >= 400 && rawStatus < 500 ? rawStatus : null;

    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : (clientHttpStatus ?? HttpStatus.INTERNAL_SERVER_ERROR);

    let message = 'Internal server error';
    let errorName = 'InternalServerError';

    if (exception instanceof HttpException) {
      errorName = exception.name;
      const resBody = exception.getResponse();
      if (typeof resBody === 'string') {
        message = resBody;
      } else {
        const bodyRecord = resBody as Record<string, unknown>;
        if (Array.isArray(bodyRecord['message'])) {
          message = bodyRecord['message'].map(String).join(', ');
        } else if (typeof bodyRecord['message'] === 'string') {
          message = bodyRecord['message'];
        } else {
          message = exception.message;
        }
      }
    } else if (clientHttpStatus !== null && exception instanceof Error) {
      errorName = exception.name;
      message = exception.message;
    } else if (exception instanceof Error) {
      this.logger.error(
        { err: exception, path: request.url, method: request.method },
        'Unhandled server exception',
      );
    }

    const payload: ApiErrorResponse = {
      statusCode: status,
      error: errorName,
      message,
      timestamp: new Date().toISOString(),
      path: request.url,
    };

    const rawId: unknown = (request as { id?: unknown }).id;
    if (typeof rawId === 'string' || typeof rawId === 'number') {
      payload.requestId = String(rawId);
    }

    response.status(status).json(payload);
  }
}
