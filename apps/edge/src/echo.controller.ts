import { status } from '@grpc/grpc-js';
import { BadRequestException, Body, Controller, HttpException, Inject, Post } from '@nestjs/common';
import { grpcToHttpStatus } from '@wisetalk/server-grpc';
import { EchoClient } from './echo.client';

const MAX_TEXT = 1000;

@Controller('v1/echo')
export class EchoController {
  constructor(@Inject(EchoClient) private readonly echo: EchoClient) {}

  @Post()
  async create(@Body() body: unknown): Promise<{ id: string }> {
    const text = (body as { text?: unknown } | null)?.text;
    if (typeof text !== 'string' || text.length === 0 || text.length > MAX_TEXT || text.includes('\u0000')) {
      throw new BadRequestException(`text must be a string of 1-${MAX_TEXT} characters without NUL`);
    }
    try {
      const { id } = await this.echo.createEcho(text);
      return { id };
    } catch (err) {
      const code = (err as { code?: status }).code ?? status.UNKNOWN;
      // Downstream messages are not forwarded: they may carry internals.
      throw new HttpException(`upstream error (gRPC ${status[code] ?? code})`, grpcToHttpStatus(code));
    }
  }
}
