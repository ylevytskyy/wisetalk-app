import { storybookStorage } from '../src/storybook/storage';
import { view } from './storybook.requires';

const StorybookUIRoot = view.getStorybookUI({ storage: storybookStorage });

export default StorybookUIRoot;
