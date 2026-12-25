import { IncomingCallScreen } from '@wisetalk/ui-components';
import type { Meta, StoryObj } from '@storybook/react-native-web-vite';

const noop = () => {};

const meta = {
  title: 'Calls/Incoming Call Screen',
  component: IncomingCallScreen,
  args: { callerName: 'Ada Lovelace', onAccept: noop, onDecline: noop },
} satisfies Meta<typeof IncomingCallScreen>;

export default meta;

/** Real content: the incoming-call label, the caller's avatar and name, and the Decline and Accept buttons. */
export const Default: StoryObj<typeof meta> = {};
