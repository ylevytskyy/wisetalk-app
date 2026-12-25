import { useKeyTopUp } from '@wisetalk/features-auth';
import { Stack } from 'expo-router';
import { KeyboardAvoidingView, StyleSheet as NativeStyleSheet, Platform, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { StyleSheet } from 'react-native-unistyles';
import '../config/auth';

export default function RootLayout() {
  // Once per start, signed in: refills the Device's KeyPackage pool to 100 when fewer than 25 remain.
  useKeyTopUp();
  // Every screen hides the native header, so the root keeps content clear of the status bar,
  // notch and home indicator; the themed View fills the inset areas. The KeyboardAvoidingView sits
  // inside the safe area: it pads by how far the keyboard overlaps its own frame, so the bottom
  // inset is not added on top of the keyboard height.
  return (
    <View style={styles.root}>
      <SafeAreaView testID="safe-area-root" style={layout.fill} edges={['top', 'bottom', 'left', 'right']}>
        <KeyboardAvoidingView
          testID="keyboard-avoider"
          style={layout.fill}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <Stack screenOptions={{ headerShown: false }} />
        </KeyboardAvoidingView>
      </SafeAreaView>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: { flex: 1, backgroundColor: theme.colors.background },
}));

// A plain React Native style: Unistyles only reaches components its Babel plugin rewrites, and on web
// it misses this third-party SafeAreaView, which then collapsed to zero height and every screen with it.
const layout = NativeStyleSheet.create({ fill: { flex: 1 } });
