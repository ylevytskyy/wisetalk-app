import { registerThemes } from '@wisetalk/ui-theme';

// Must run before the first StyleSheet.create; index.ts imports this before the router entry.
registerThemes();
