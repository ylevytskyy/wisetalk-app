import { status } from '@grpc/grpc-js';

/** Edge-side mapping of a downstream gRPC status to the HTTP status it should answer with. */
export function grpcToHttpStatus(code: status): number {
  switch (code) {
    case status.UNAVAILABLE:
      return 503;
    case status.DEADLINE_EXCEEDED:
      return 504;
    case status.INVALID_ARGUMENT:
      return 400;
    case status.NOT_FOUND:
      return 404;
    case status.PERMISSION_DENIED:
      return 403;
    case status.UNAUTHENTICATED:
      return 401;
    case status.RESOURCE_EXHAUSTED:
      return 429;
    default:
      return 500;
  }
}
