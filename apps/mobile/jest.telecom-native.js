// The native half of expo-callkit-telecom. Only this is faked: tests run the library's own JavaScript on top of it.
// jest-expo copies the functions of a native module once, so the module calls through to `telecomNative`, which tests may change.
const listeners = new Map();

const native = {
  sessions: [],
  token: null,
  /** What the native side does when something happens on the system call screen. */
  emit: (name, event) => {
    for (const listener of [...(listeners.get(name) ?? [])]) listener({ meta: { flushed: false, timestamp: '' }, ...event });
  },
  listenerCount: () => [...listeners.values()].reduce((sum, set) => sum + set.size, 0),
  addListener: (name, listener) => {
    if (!listeners.has(name)) listeners.set(name, new Set());
    listeners.get(name).add(listener);
    return { remove: () => listeners.get(name).delete(listener) };
  },
  getActiveCallSession: async () => native.sessions[0] ?? null,
  answerCall: async () => undefined,
  fulfillIncomingCallAnswered: async () => undefined,
  failIncomingCallConnected: async () => undefined,
  reportCallEnded: async () => undefined,
  setMuted: async () => undefined,
  registerVoIPPush: () => undefined,
  getVoIPPushToken: () => ({ token: native.token, type: 'APNS_VOIP' }),
};

globalThis.telecomNative = native;
globalThis.expo.modules.ExpoCallKitTelecom = Object.fromEntries(
  Object.keys(native)
    .filter((name) => typeof native[name] === 'function')
    .map((name) => [name, (...args) => native[name](...args)]),
);
