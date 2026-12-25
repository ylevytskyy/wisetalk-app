// Unistyles needs a native (Nitro) runtime; jest gets the package's own mocks.
import 'react-native-unistyles/mocks';

import { registerThemes } from './index';

// Real token themes, so tests assert real values rather than an empty registry.
registerThemes();
