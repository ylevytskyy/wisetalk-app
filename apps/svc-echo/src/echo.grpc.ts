import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { EchoServiceService } from '@wisetalk/contracts-proto';
import { GrpcServerHost, unary } from '@wisetalk/server-grpc';
import { EchoHandler } from './echo.handler';

/** Registers the EchoService contract on the gRPC server. */
@Injectable()
export class EchoGrpc implements OnModuleInit {
  constructor(
    @Inject(GrpcServerHost) private readonly host: GrpcServerHost,
    @Inject(EchoHandler) private readonly handler: EchoHandler,
  ) {}

  onModuleInit(): void {
    this.host.addService(EchoServiceService, {
      createEcho: unary((req: Parameters<EchoHandler['createEcho']>[0]) => this.handler.createEcho(req)),
    });
  }
}
