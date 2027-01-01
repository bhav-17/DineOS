export class DomainError extends Error {
  readonly statusCode: number;
  readonly details?: Record<string, unknown>;
  constructor(message: string, statusCode = 400, details?: Record<string, unknown>) {
    super(message);
    this.name = 'DomainError';
    this.statusCode = statusCode;
    this.details = details;
  }
}

export class ServiceUnavailableError extends Error {
  readonly statusCode = 503;
  constructor(message = 'Supabase database connection is not configured') {
    super(message);
    this.name = 'ServiceUnavailableError';
  }
}

export function parseRpcDomainError(message?: string | null): DomainError | null {
  if (!message) return null;
  const match = /^RESTRO_ERR:(\d{3}):([\s\S]+)$/.exec(message.trim());
  if (!match) return null;
  const statusCode = Number(match[1]);
  const cleanMessage = match[2].trim();
  if (!cleanMessage || Number.isNaN(statusCode)) return null;
  return new DomainError(cleanMessage, statusCode);
}
