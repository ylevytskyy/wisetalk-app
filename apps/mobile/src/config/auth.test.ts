import type { AuthConfig } from '@wisetalk/features-auth';

const mockConfigure = jest.fn<void, [AuthConfig]>();
const mockMessages = { clearAll: jest.fn(async () => undefined) };
const mockMedia = { clearAll: jest.fn(async () => undefined) };

jest.mock('@wisetalk/features-auth', () => ({ configureAuth: (config: AuthConfig) => mockConfigure(config) }));
jest.mock('@wisetalk/client-store', () => ({ createMessageStore: async () => mockMessages }));
jest.mock('./chat', () => ({ createMobileMediaCache: async () => mockMedia }));

describe('auth config', () => {
  it('wipes messages and media, and fails when one of them could not be wiped', async () => {
    jest.requireActual('./auth');
    const { wipeHistory } = mockConfigure.mock.calls[0]![0];

    await wipeHistory();
    expect(mockMessages.clearAll).toHaveBeenCalledTimes(1);
    expect(mockMedia.clearAll).toHaveBeenCalledTimes(1);

    mockMedia.clearAll.mockRejectedValueOnce(new Error('disk'));
    await expect(wipeHistory()).rejects.toThrow('disk');
  });
});
