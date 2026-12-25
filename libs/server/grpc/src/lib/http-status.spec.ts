import * as grpc from '@grpc/grpc-js';
import { describe, expect, it } from 'vitest';
import { grpcToHttpStatus } from './http-status';

describe('grpcToHttpStatus', () => {
  it.each([
    [grpc.status.UNAVAILABLE, 503],
    [grpc.status.DEADLINE_EXCEEDED, 504],
    [grpc.status.INVALID_ARGUMENT, 400],
    [grpc.status.NOT_FOUND, 404],
    [grpc.status.PERMISSION_DENIED, 403],
    [grpc.status.UNAUTHENTICATED, 401],
    [grpc.status.RESOURCE_EXHAUSTED, 429],
    [grpc.status.INTERNAL, 500],
    [grpc.status.UNKNOWN, 500],
  ])('maps gRPC status %i to HTTP %i', (code, http) => {
    expect(grpcToHttpStatus(code)).toBe(http);
  });
});
