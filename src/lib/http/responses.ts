import { NextResponse } from 'next/server';
import { AuthError } from '@/lib/auth/session';
import { DomainError, ServiceUnavailableError } from '@/lib/errors';

export function jsonError(err: unknown) {
  if (err instanceof AuthError) {
    return NextResponse.json({ error: err.message }, { status: err.statusCode });
  }
  if (err instanceof DomainError) {
    return NextResponse.json(
      { error: err.message, ...(err.details ?? {}) },
      { status: err.statusCode }
    );
  }
  if (err instanceof ServiceUnavailableError) {
    return NextResponse.json({ error: err.message }, { status: err.statusCode });
  }
  console.error('[DineOS API Error]', err);
  return NextResponse.json(
    { error: 'An unexpected server error occurred. Please try again.' },
    { status: 500 }
  );
}

export function getClientIp(request: Request): string | null {
  const fwd = request.headers.get('x-forwarded-for');
  if (fwd) return fwd.split(',')[0]?.trim() || null;
  return request.headers.get('x-real-ip') || null;
}
