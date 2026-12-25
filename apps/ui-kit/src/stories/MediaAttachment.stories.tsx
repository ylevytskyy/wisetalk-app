import { MediaAttachment } from '@wisetalk/ui-components';
import { Stack } from '@wisetalk/ui-primitives';
import type { Meta, StoryObj } from '@storybook/react-native-web-vite';

const meta = {
  title: 'Chat/Media Attachment',
  component: MediaAttachment,
  args: {
    kind: 'image',
    fileName: 'sunset.jpg',
    metaText: '1.4 MB',
    transferState: 'ready',
    onOpen: () => {},
  },
} satisfies Meta<typeof MediaAttachment>;

export default meta;

export const Default: StoryObj<typeof meta> = {};

export const AllKinds: StoryObj<typeof meta> = {
  render: () => (
    <Stack gap="md" padding="lg">
      <MediaAttachment kind="image" fileName="kyiv-sunset.jpg" metaText="1.4 MB" transferState="ready" onOpen={() => {}} />
      <MediaAttachment
        kind="voice"
        fileName="voice-note.webm"
        metaText="0:18"
        waveform={[0.2, 0.5, 0.9, 0.7, 0.3, 0.8, 0.6, 0.4, 0.9, 0.5]}
        transferState="ready"
        onOpen={() => {}}
      />
      <MediaAttachment
        kind="video"
        fileName="demo-clip.mp4"
        metaText="12.6 MB · 0:42"
        transferState="pending_download"
        onDownload={() => {}}
      />
      <MediaAttachment
        kind="file"
        fileName="quarterly-report.pdf"
        metaText="640 KB"
        transferState="ready"
        onSave={() => {}}
      />
    </Stack>
  ),
};

export const TransferStates: StoryObj<typeof meta> = {
  render: () => (
    <Stack gap="md" padding="lg">
      <MediaAttachment
        kind="video"
        fileName="upload-demo.mp4"
        metaText="9.2 MB"
        transferState="uploading"
        progress={0.6}
        direction="outgoing"
        onCancel={() => {}}
      />
      <MediaAttachment
        kind="file"
        fileName="archive.zip"
        metaText="18.0 MB"
        transferState="downloading"
        progress={0.4}
      />
      <MediaAttachment
        kind="image"
        fileName="retry-photo.jpg"
        metaText="2.1 MB"
        transferState="failed"
        onRetry={() => {}}
      />
    </Stack>
  ),
};
