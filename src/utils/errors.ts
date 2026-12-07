export class AppError extends Error {
  public readonly code: string;
  public readonly statusCode: number;
  public readonly details?: Record<string, unknown>;

  constructor(
    message: string,
    code: string,
    statusCode = 500,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
    Error.captureStackTrace?.(this, new.target);
  }
}

export class ConfigurationError extends AppError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, 'CONFIGURATION_ERROR', 500, details);
  }
}

export class AuthenticationError extends AppError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, 'AUTHENTICATION_ERROR', 401, details);
  }
}

export class OAuthStateError extends AppError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, 'OAUTH_STATE_ERROR', 400, details);
  }
}

export class TokenExpiredError extends AppError {
  constructor(message = 'Instagram access token has expired. Please re-authenticate via OAuth.') {
    super(message, 'TOKEN_EXPIRED', 401);
  }
}

export class ValidationError extends AppError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, 'VALIDATION_ERROR', 400, details);
  }
}

export class SecurityError extends AppError {
  constructor(message: string, details?: Record<string, unknown>) {
    super(message, 'SECURITY_ERROR', 403, details);
  }
}

export class RateLimitError extends AppError {
  public readonly retryAfterSeconds?: number;

  constructor(message: string, retryAfterSeconds?: number, details?: Record<string, unknown>) {
    super(message, 'RATE_LIMIT_ERROR', 429, details);
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export class InstagramApiError extends AppError {
  public readonly metaCode?: number;
  public readonly metaSubcode?: number;
  public readonly metaType?: string;
  public readonly fbtraceId?: string;

  constructor(
    message: string,
    statusCode: number,
    meta?: {
      code?: number;
      subcode?: number;
      type?: string;
      fbtraceId?: string;
    },
  ) {
    super(message, 'INSTAGRAM_API_ERROR', statusCode, meta);
    this.metaCode = meta?.code;
    this.metaSubcode = meta?.subcode;
    this.metaType = meta?.type;
    this.fbtraceId = meta?.fbtraceId;
  }
}

export function formatErrorForMcp(error: unknown): {
  error: string;
  code: string;
  statusCode?: number;
  details?: Record<string, unknown>;
} {
  if (error instanceof AppError) {
    return {
      error: error.message,
      code: error.code,
      statusCode: error.statusCode,
      ...(error.details ? { details: error.details } : {}),
    };
  }
  if (error instanceof Error) {
    return {
      error: error.message,
      code: 'INTERNAL_ERROR',
    };
  }
  return {
    error: 'An unexpected error occurred',
    code: 'UNKNOWN_ERROR',
  };
}
