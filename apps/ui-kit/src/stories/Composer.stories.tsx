import { Composer } from '@wisetalk/ui-components';
import type { Meta, StoryObj } from '@storybook/react-native-web-vite';

const meta = {
  title: 'Chat/Composer',
  component: Composer,
  args: { value: '', placeholder: 'Write a message', onChangeText: () => {}, onSend: () => {} },
} satisfies Meta<typeof Composer>;

export default meta;

/** Empty field: Send is off. */
export const Default: StoryObj<typeof meta> = {};

/** With text: Send is live in the accent token. */
export const WithText: StoryObj<typeof meta> = { args: { value: 'On my way, back in ten minutes' } };

export const Disabled: StoryObj<typeof meta> = { args: { value: 'Draft kept while offline', disabled: true } };

/** Long text: the field fills the row and Send keeps its width. */
export const LongText: StoryObj<typeof meta> = {
  args: { value: 'On my way, back in ten minutes, please save me a seat by the window if you can and order the soup' },
};
