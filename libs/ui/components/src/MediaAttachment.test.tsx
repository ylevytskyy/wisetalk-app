import { themes } from '@wisetalk/ui-tokens';
import { Text } from '@wisetalk/ui-primitives';
import { fireEvent, render, screen } from '@testing-library/react-native';

import { MediaAttachment } from './MediaAttachment';

describe('MediaAttachment', () => {
  it('renders all four media kinds with filename and metadata', () => {
    const { rerender } = render(
      <MediaAttachment
        kind="image"
        fileName="photo.jpg"
        metaText="1.2 MB"
        transferState="ready"
        labels={{ kindLabel: 'Image' }}
        testID="att"
      />,
    );
    expect(screen.getByTestId('att')).toBeTruthy();
    expect(screen.getByText('photo.jpg')).toBeTruthy();
    expect(screen.getByText('1.2 MB')).toBeTruthy();
    expect(screen.getByText('Image')).toBeTruthy();

    rerender(
      <MediaAttachment
        kind="voice"
        fileName="voice.webm"
        metaText="0:12"
        waveform={[0.2, 0.8, 0.5, 1.0]}
        transferState="ready"
        labels={{ kindLabel: 'Voice note' }}
        testID="att"
      />,
    );
    expect(screen.getByText('voice.webm')).toBeTruthy();
    expect(screen.getByText('0:12')).toBeTruthy();
    expect(screen.getAllByTestId('att-waveform-bar')).toHaveLength(4);

    rerender(
      <MediaAttachment
        kind="video"
        fileName="clip.mp4"
        metaText="8.4 MB"
        transferState="pending_download"
        labels={{ kindLabel: 'Video' }}
        testID="att"
      />,
    );
    expect(screen.getByText('clip.mp4')).toBeTruthy();
    expect(screen.getByText('8.4 MB')).toBeTruthy();

    rerender(
      <MediaAttachment
        kind="file"
        fileName="report.pdf"
        metaText="420 KB"
        transferState="ready"
        labels={{ kindLabel: 'File' }}
        testID="att"
      />,
    );
    expect(screen.getByText('report.pdf')).toBeTruthy();
    expect(screen.getByText('420 KB')).toBeTruthy();
  });

  it('renders previewSlot when provided', () => {
    render(
      <MediaAttachment
        kind="image"
        fileName="sunset.jpg"
        transferState="ready"
        previewSlot={<Text testID="custom-preview">Preview</Text>}
      />,
    );

    expect(screen.getByTestId('custom-preview')).toBeTruthy();
  });

  it('shows progress percentage and cancel button while uploading', () => {
    const onCancel = jest.fn();
    render(
      <MediaAttachment
        kind="video"
        fileName="movie.mp4"
        transferState="uploading"
        progress={0.45}
        onCancel={onCancel}
        labels={{ uploadingLabel: 'Uploading', cancelLabel: 'Cancel' }}
        testID="att"
      />,
    );

    expect(screen.getByTestId('att-progress')).toBeTruthy();
    expect(screen.getByText('Uploading 45%')).toBeTruthy();
    fireEvent.press(screen.getByTestId('media-cancel-btn'));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('shows downloading progress without cancel button', () => {
    render(
      <MediaAttachment
        kind="file"
        fileName="archive.zip"
        transferState="downloading"
        progress={0.7}
        labels={{ downloadingLabel: 'Downloading' }}
        testID="att"
      />,
    );

    expect(screen.getByText('Downloading 70%')).toBeTruthy();
    expect(screen.queryByTestId('media-cancel-btn')).toBeNull();
  });

  it('shows tap-to-download button for pending_download', () => {
    const onDownload = jest.fn();
    render(
      <MediaAttachment
        kind="video"
        fileName="demo.mp4"
        transferState="pending_download"
        onDownload={onDownload}
        labels={{ downloadLabel: 'Download' }}
      />,
    );

    fireEvent.press(screen.getByTestId('media-download-btn'));
    expect(onDownload).toHaveBeenCalledTimes(1);
  });

  it('shows failed state and retry button when failed', () => {
    const onRetry = jest.fn();
    render(
      <MediaAttachment
        kind="image"
        fileName="broken.jpg"
        transferState="failed"
        onRetry={onRetry}
        labels={{ failedLabel: 'Transfer failed', retryLabel: 'Retry' }}
      />,
    );

    expect(screen.getByText('Transfer failed')).toBeTruthy();
    fireEvent.press(screen.getByTestId('media-retry-btn'));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('shows open and save actions when ready', () => {
    const onOpen = jest.fn();
    const onSave = jest.fn();
    render(
      <MediaAttachment
        kind="file"
        fileName="doc.pdf"
        transferState="ready"
        onOpen={onOpen}
        onSave={onSave}
        labels={{ openLabel: 'Open', saveLabel: 'Save' }}
      />,
    );

    fireEvent.press(screen.getByTestId('media-open-btn'));
    fireEvent.press(screen.getByTestId('media-save-btn'));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it('uses surface token for incoming and accentPressed token for outgoing', () => {
    const { rerender } = render(
      <MediaAttachment kind="file" fileName="a.txt" transferState="ready" direction="incoming" testID="att" />,
    );
    expect(screen.getByTestId('att')).toHaveStyle({ backgroundColor: themes.light.colors.surface });

    rerender(
      <MediaAttachment kind="file" fileName="a.txt" transferState="ready" direction="outgoing" testID="att" />,
    );
    expect(screen.getByTestId('att')).toHaveStyle({ backgroundColor: themes.light.colors.accentPressed });
  });
});
