import { CallControls } from '@wisetalk/ui-components';
import type { Meta, StoryObj } from '@storybook/react-native-web-vite';

const noop = () => {};

const meta = {
  title: 'Calls/Call Controls',
  component: CallControls,
  args: { muted: false, cameraOff: false, onToggleMute: noop, onToggleCamera: noop, onEnd: noop },
} satisfies Meta<typeof CallControls>;

export default meta;

export const Default: StoryObj<typeof meta> = {};

/** Both toggles on: the selected pill surface with the labels unchanged, and accessibilityState.selected set. */
export const MutedAndCameraOff: StoryObj<typeof meta> = { args: { muted: true, cameraOff: true } };
