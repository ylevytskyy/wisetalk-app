import * as grpc from '@grpc/grpc-js';
import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import {
  MediaServiceClient,
  type AbortUploadRequest,
  type AbortUploadResponse,
  type AckTransferBlobRequest,
  type AckTransferBlobResponse,
  type CompleteUploadRequest,
  type CompleteUploadResponse,
  type GetDownloadUrlRequest,
  type GetDownloadUrlResponse,
  type GetTransferDownloadUrlRequest,
  type GetTransferDownloadUrlResponse,
  type GetUploadPartUrlsRequest,
  type GetUploadPartUrlsResponse,
  type GetUploadStatusRequest,
  type GetUploadStatusResponse,
  type InitTransferUploadRequest,
  type InitTransferUploadResponse,
  type InitUploadRequest,
  type InitUploadResponse,
} from '@wisetalk/contracts-proto';
import { callTraced } from '@wisetalk/server-grpc';
import { EDGE_CONFIG, type EdgeConfig } from '../echo.client';

/** The audience svc-media expects in internal tokens. */
const AUDIENCE = 'svc-media';

@Injectable()
export class MediaClient implements OnApplicationShutdown {
  private client: MediaServiceClient | undefined;

  constructor(@Inject(EDGE_CONFIG) private readonly config: EdgeConfig) {}

  /** Built on first use so edge starts without svc-media configured. */
  private get grpcClient(): MediaServiceClient {
    if (this.client === undefined) {
      if (this.config.mediaGrpcAddress === undefined) throw new Error('mediaGrpcAddress is not configured');
      this.client = new MediaServiceClient(this.config.mediaGrpcAddress, grpc.credentials.createInsecure());
    }
    return this.client;
  }

  private deadline(): Date {
    return new Date(Date.now() + (this.config.deadlineMs ?? 3000));
  }

  initUpload(req: InitUploadRequest): Promise<InitUploadResponse> {
    return callTraced(
      'wisetalk.media.v1.MediaService/InitUpload',
      (metadata, cb) => this.grpcClient.initUpload(req, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );
  }

  getUploadPartUrls(req: GetUploadPartUrlsRequest): Promise<GetUploadPartUrlsResponse> {
    return callTraced(
      'wisetalk.media.v1.MediaService/GetUploadPartUrls',
      (metadata, cb) => this.grpcClient.getUploadPartUrls(req, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );
  }

  getUploadStatus(req: GetUploadStatusRequest): Promise<GetUploadStatusResponse> {
    return callTraced(
      'wisetalk.media.v1.MediaService/GetUploadStatus',
      (metadata, cb) => this.grpcClient.getUploadStatus(req, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );
  }

  completeUpload(req: CompleteUploadRequest): Promise<CompleteUploadResponse> {
    return callTraced(
      'wisetalk.media.v1.MediaService/CompleteUpload',
      (metadata, cb) => this.grpcClient.completeUpload(req, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );
  }

  abortUpload(req: AbortUploadRequest): Promise<AbortUploadResponse> {
    return callTraced(
      'wisetalk.media.v1.MediaService/AbortUpload',
      (metadata, cb) => this.grpcClient.abortUpload(req, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );
  }

  getDownloadUrl(req: GetDownloadUrlRequest): Promise<GetDownloadUrlResponse> {
    return callTraced(
      'wisetalk.media.v1.MediaService/GetDownloadUrl',
      (metadata, cb) => this.grpcClient.getDownloadUrl(req, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );
  }

  initTransferUpload(req: InitTransferUploadRequest): Promise<InitTransferUploadResponse> {
    return callTraced(
      'wisetalk.media.v1.MediaService/InitTransferUpload',
      (metadata, cb) => this.grpcClient.initTransferUpload(req, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );
  }

  getTransferDownloadUrl(req: GetTransferDownloadUrlRequest): Promise<GetTransferDownloadUrlResponse> {
    return callTraced(
      'wisetalk.media.v1.MediaService/GetTransferDownloadUrl',
      (metadata, cb) => this.grpcClient.getTransferDownloadUrl(req, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );
  }

  ackTransferBlob(req: AckTransferBlobRequest): Promise<AckTransferBlobResponse> {
    return callTraced(
      'wisetalk.media.v1.MediaService/AckTransferBlob',
      (metadata, cb) => this.grpcClient.ackTransferBlob(req, metadata, { deadline: this.deadline() }, cb),
      { audience: AUDIENCE },
    );
  }

  onApplicationShutdown(): void {
    this.client?.close();
  }
}
