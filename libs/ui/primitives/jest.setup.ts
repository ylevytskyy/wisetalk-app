// Real Reanimated, not its mock: animations run on the JS thread, driven by jest fake timers, so Sheet's
// open/close is exercised for real. `setUpTests` adds the toHaveAnimatedStyle matcher.
import { setUpTests } from 'react-native-reanimated';
// Gesture Handler has no native module under jest; its own setup swaps in the module mock so handlers still run.
import 'react-native-gesture-handler/jestSetup';

setUpTests();
