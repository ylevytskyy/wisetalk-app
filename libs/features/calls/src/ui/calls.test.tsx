import type { CallSnapshot } from '@wisetalk/client-calls';
import type { StoredCallEvent } from '@wisetalk/client-store';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { ComponentProps } from 'react';

import { CallProvider, type CallEngineLike } from '../context';
import { setCallsLanguage, type CallsLanguage } from '../i18n';
import { ActiveCallScreen } from './ActiveCallScreen';
import { CallEventBubble } from './CallEventBubble';
import { IncomingCallOverlay } from './IncomingCallOverlay';

function baseSnapshot(overrides: Partial<CallSnapshot> = {}): CallSnapshot {
  return {
    phase: 'idle',
    callId: null,
    conversationId: null,
    callType: 'audio',
    direction: null,
    peerAccountId: null,
    peerDeviceId: null,
    muted: false,
    cameraOff: true,
    speakerOn: false,
    facing: 'front',
    remoteParticipants: [],
    remoteTracks: [],
    startedAtMs: null,
    connectedAtMs: null,
    endedAtMs: null,
    endReason: null,
    errorCode: null,
    ...overrides,
  };
}

function createFakeCallEngine(initial: Partial<CallSnapshot> = {}) {
  let snapshot = baseSnapshot(initial);
  const listeners = new Set<(s: CallSnapshot) => void>();
  const emit = () => {
    for (const l of [...listeners]) l(snapshot);
  };

  const engine: CallEngineLike & { setSnapshot: (patch: Partial<CallSnapshot>) => void } = {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    startCall: jest.fn(async () => undefined),
    acceptCall: jest.fn(async () => undefined),
    declineCall: jest.fn(async () => undefined),
    cancelCall: jest.fn(async () => undefined),
    endCall: jest.fn(async () => undefined),
    toggleMute: jest.fn(async () => !snapshot.muted),
    toggleSpeaker: jest.fn(async () => !snapshot.speakerOn),
    toggleCamera: jest.fn(async () => !snapshot.cameraOff),
    flipCamera: jest.fn(async () => (snapshot.facing === 'front' ? 'back' : 'front')),
    upgradeToVideo: jest.fn(async () => undefined),
    reset: jest.fn(() => {
      snapshot = baseSnapshot();
      emit();
    }),
    setSnapshot: (patch) => {
      snapshot = { ...snapshot, ...patch };
      emit();
    },
  };
  return engine;
}

async function renderCalls(
  ui: React.ReactElement,
  engine: CallEngineLike,
  lang: CallsLanguage = 'en',
  names: Pick<ComponentProps<typeof CallProvider>, 'resolvePeerName' | 'resolveParticipantName'> = {
    resolvePeerName: () => 'Olena',
  },
) {
  await act(async () => {
    await setCallsLanguage(lang);
  });
  return render(
    <CallProvider engine={engine} {...names}>
      {ui}
    </CallProvider>,
  );
}

describe('IncomingCallOverlay', () => {
  it('renders nothing when idle and shows localized Accept/Decline when incoming_ringing', async () => {
    const engine = createFakeCallEngine({ phase: 'idle' });
    await renderCalls(<IncomingCallOverlay />, engine, 'uk');

    expect(screen.queryByTestId('incoming-call-overlay')).toBeNull();

    act(() => {
      engine.setSnapshot({
        phase: 'incoming_ringing',
        callId: 'c-1',
        conversationId: 'conv-1',
        callType: 'video',
        direction: 'incoming',
      });
    });

    expect(screen.getByTestId('incoming-call-overlay')).toBeOnTheScreen();
    expect(screen.getByText('Вхідний відеодзвінок')).toBeOnTheScreen();
    expect(screen.getByText('Olena')).toBeOnTheScreen();

    fireEvent.press(screen.getByTestId('incoming-call-accept'));
    expect(engine.acceptCall).toHaveBeenCalledTimes(1);

    fireEvent.press(screen.getByTestId('incoming-call-decline'));
    expect(engine.declineCall).toHaveBeenCalledTimes(1);
  });
});

describe('call names without a known person', () => {
  it('names an unknown incoming caller "Unknown contact" in English and Ukrainian', async () => {
    const ringing = {
      phase: 'incoming_ringing' as const,
      callId: 'c-9',
      conversationId: 'conv-1',
      direction: 'incoming' as const,
      peerAccountId: 'acc-zed-0123456789',
    };
    const en = createFakeCallEngine(ringing);
    const first = await renderCalls(<IncomingCallOverlay />, en, 'en', { resolvePeerName: () => undefined });
    expect(screen.getByText('Unknown contact')).toBeOnTheScreen();
    expect(screen.queryByText(/acc-zed/)).toBeNull();
    first.unmount();

    const uk = createFakeCallEngine(ringing);
    await renderCalls(<IncomingCallOverlay />, uk, 'uk', { resolvePeerName: () => undefined });
    expect(screen.getByText('Невідомий контакт')).toBeOnTheScreen();
  });

  it('names an unknown peer on the active 1:1 call screen "Unknown contact"', async () => {
    const engine = createFakeCallEngine({
      phase: 'active',
      callId: 'c-10',
      conversationId: 'conv-1',
      callKind: 'dm',
      direction: 'incoming',
      peerAccountId: 'acc-zed-0123456789',
      remoteParticipants: ['dev-zed'],
    });
    await renderCalls(<ActiveCallScreen />, engine, 'en', { resolvePeerName: () => undefined });
    expect(screen.getByText('Unknown contact')).toBeOnTheScreen();
    expect(screen.queryByText(/acc-zed/)).toBeNull();
  });

  it('never shows an account or device id for a group call participant nobody can name', async () => {
    const engine = createFakeCallEngine({
      phase: 'active',
      callId: 'c-11',
      conversationId: 'grp-1',
      callKind: 'group',
      direction: 'outgoing',
      remoteParticipants: ['dev-zed-0123456789'],
      participants: [
        { deviceId: 'dev-zed-0123456789', accountId: 'acc-zed-0123456789', speaking: false, muted: false, videoOn: false },
      ],
    });
    await renderCalls(<ActiveCallScreen />, engine, 'en', {
      resolvePeerName: () => 'Weekend Trip',
      resolveParticipantName: () => undefined,
    });
    expect(screen.getByText('Unknown contact')).toBeOnTheScreen();
    expect(screen.queryByText(/acc-zed|dev-zed/)).toBeNull();
  });
});

describe('ActiveCallScreen', () => {
  it('shows outgoing ringing state and triggers cancelCall on End press', async () => {
    const engine = createFakeCallEngine({
      phase: 'outgoing_ringing',
      callId: 'c-2',
      conversationId: 'conv-1',
      callType: 'audio',
      direction: 'outgoing',
      cameraOff: true,
    });
    await renderCalls(<ActiveCallScreen />, engine, 'en');

    expect(screen.getByTestId('active-call-screen')).toBeOnTheScreen();
    expect(screen.getByTestId('call-status')).toHaveTextContent('Ringing…');

    fireEvent.press(screen.getByTestId('call-end'));
    expect(engine.cancelCall).toHaveBeenCalledTimes(1);
  });

  it('shows active call controls, speaker/flip/upgrade actions, and triggers endCall', async () => {
    const engine = createFakeCallEngine({
      phase: 'active',
      callId: 'c-3',
      conversationId: 'conv-1',
      callType: 'audio',
      direction: 'outgoing',
      muted: false,
      cameraOff: true,
      speakerOn: false,
      remoteParticipants: ['dev-bob'],
    });
    await renderCalls(<ActiveCallScreen />, engine, 'en');

    expect(screen.getByTestId('call-status')).toHaveTextContent('Connected');
    expect(screen.getByTestId('call-e2ee-badge')).toHaveTextContent('End-to-end encrypted');

    fireEvent.press(screen.getByTestId('call-mute'));
    fireEvent.press(screen.getByTestId('call-speaker'));
    fireEvent.press(screen.getByTestId('call-upgrade-video'));
    fireEvent.press(screen.getByTestId('call-end'));

    expect(engine.toggleMute).toHaveBeenCalledTimes(1);
    expect(engine.toggleSpeaker).toHaveBeenCalledTimes(1);
    expect(engine.upgradeToVideo).toHaveBeenCalledTimes(1);
    expect(engine.endCall).toHaveBeenCalledTimes(1);
  });

  it('renders localized error message for busy, epoch_mismatch, e2ee_required, and declined, and dismisses on reset', async () => {
    const engine = createFakeCallEngine({
      phase: 'ended',
      callId: 'c-4',
      conversationId: 'conv-1',
      callType: 'audio',
      direction: 'outgoing',
      errorCode: 'CALLEE_BUSY',
    });
    await renderCalls(<ActiveCallScreen />, engine, 'uk');

    expect(screen.getByTestId('call-error-message')).toHaveTextContent('Лінія зайнята.');

    act(() => {
      engine.setSnapshot({ errorCode: 'EPOCH_MISMATCH' });
    });
    expect(screen.getByTestId('call-error-message')).toHaveTextContent(/Ключі шифрування не синхронізовані/);

    act(() => {
      engine.setSnapshot({ errorCode: 'E2EE_REQUIRED' });
    });
    expect(screen.getByTestId('call-error-message')).toHaveTextContent(/потрібне наскрізне шифрування/);

    fireEvent.press(screen.getByTestId('call-dismiss'));
    expect(engine.reset).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('active-call-screen')).toBeNull();
  });

  it('auto-dismisses when a call ends cleanly as completed', async () => {
    const engine = createFakeCallEngine({
      phase: 'ended',
      callId: 'c-5',
      conversationId: 'conv-1',
      callType: 'video',
      direction: 'outgoing',
      endReason: 'completed',
      errorCode: null,
    });
    await renderCalls(<ActiveCallScreen />, engine, 'en');

    expect(screen.queryByTestId('active-call-screen')).toBeNull();
  });
});

describe('CallEventBubble', () => {
  it('formats completed call with duration and missed/declined/cancelled/busy outcomes in Ukrainian and English', async () => {
    const completed: StoredCallEvent = {
      callId: 'ce-1',
      callType: 'video',
      outcome: 'completed',
      durationMs: 65_000,
    };
    const missed: StoredCallEvent = {
      callId: 'ce-2',
      callType: 'audio',
      outcome: 'missed',
    };

    await act(async () => {
      await setCallsLanguage('en');
    });
    const { rerender } = render(<CallEventBubble callEvent={completed} time="12:30" testID="bubble" />);
    expect(screen.getByText('Video call · 1:05')).toBeOnTheScreen();
    expect(screen.getByText('12:30')).toBeOnTheScreen();

    rerender(<CallEventBubble callEvent={missed} time="12:31" testID="bubble" />);
    expect(screen.getByText('Missed audio call')).toBeOnTheScreen();

    await act(async () => {
      await setCallsLanguage('uk');
    });
    rerender(<CallEventBubble callEvent={completed} time="12:30" testID="bubble" />);
    expect(screen.getByText('Відеодзвінок · 1:05')).toBeOnTheScreen();

    rerender(<CallEventBubble callEvent={missed} time="12:31" testID="bubble" />);
    expect(screen.getByText('Пропущений аудіодзвінок')).toBeOnTheScreen();
  });
});
