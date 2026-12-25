import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Pressable, useWindowDimensions, View } from 'react-native';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { scheduleOnRN } from 'react-native-worklets';

export interface SheetProps {
  visible: boolean;
  /** Called when the backdrop or handle is pressed, or the handle is dragged down far enough. */
  onClose: () => void;
  /** Names the dialog for screen readers. */
  accessibilityLabel: string;
  children?: ReactNode;
}

// Plain object, not a Unistyles style: on web GestureHandlerRootView drops Unistyles-processed styles.
const gestureRoot = { flex: 1, justifyContent: 'flex-end' } as const;

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

/**
 * Bottom sheet that fills its parent: mount it at the screen root. The panel slides in from below the window
 * and the backdrop fades in over `motion.duration.normal`; both reverse before the content unmounts.
 */
export function Sheet({ visible, onClose, accessibilityLabel, children }: SheetProps) {
  const { theme } = useUnistyles();
  const { height: windowHeight } = useWindowDimensions();
  const [mounted, setMounted] = useState(visible);
  const progress = useSharedValue(0);
  const dragY = useSharedValue(0);

  const timing = { duration: theme.motion.duration.normal, easing: Easing.bezier(...theme.motion.easing.decelerate) };
  // Dragging the handle further than this releases into onClose.
  const dismissDistance = theme.spacing.xxxl * 2;

  useEffect(() => {
    if (visible) {
      setMounted(true);
      dragY.value = 0;
      progress.value = withTiming(1, timing);
    } else if (mounted) {
      progress.value = withTiming(0, timing, (finished) => {
        if (finished) scheduleOnRN(setMounted, false);
      });
    }
    // Only a visibility change restarts the animation; `timing` is rebuilt from the theme on every render.
  }, [visible]);

  // A dismissing drag leaves the panel displaced and asks the parent to close. If the parent keeps the sheet
  // open, the panel must not stay displaced, so once the parent has had its say (next commit) spring it back.
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const [dismissRequests, setDismissRequests] = useState(0);
  const requestDismiss = useCallback(() => {
    onClose();
    setDismissRequests((count) => count + 1);
  }, [onClose]);
  useEffect(() => {
    if (dismissRequests > 0 && visibleRef.current) dragY.value = withTiming(0, timing);
    // Runs once per dismiss request; `timing` and `dragY` are stable enough for that.
  }, [dismissRequests]);

  const pan = Gesture.Pan()
    .withTestId('sheet-handle-pan')
    .onUpdate((event) => {
      dragY.value = Math.max(0, event.translationY);
    })
    .onEnd((event, success) => {
      // `success` is false when the gesture was cancelled (for example by the system): never a dismissal.
      if (success && event.translationY > dismissDistance) scheduleOnRN(requestDismiss);
      else dragY.value = withTiming(0, timing);
    });

  const panelStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: (1 - progress.value) * windowHeight + dragY.value }],
  }));
  const backdropStyle = useAnimatedStyle(() => ({ opacity: progress.value }));

  if (!mounted) return null;
  return (
    <View role="dialog" accessibilityLabel={accessibilityLabel} accessibilityViewIsModal style={styles.root}>
      <GestureHandlerRootView style={gestureRoot}>
        <AnimatedPressable
          testID="sheet-backdrop"
          accessibilityRole="button"
          accessibilityLabel="Dismiss"
          onPress={onClose}
          style={[styles.backdrop, backdropStyle]}
        />
        <Animated.View testID="sheet-panel" style={panelStyle}>
          {/* Unistyles styles are dropped on Animated.View on web, so the surface is a plain View inside it. */}
          <View testID="sheet-surface" style={styles.panel}>
            <GestureDetector gesture={pan}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Close sheet"
                accessibilityHint="Drag down or press to close"
                onPress={onClose}
                style={styles.handleArea}
              >
                <View style={styles.handle} />
              </Pressable>
            </GestureDetector>
            {children}
          </View>
        </Animated.View>
      </GestureHandlerRootView>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  // Spelled out: Unistyles' StyleSheet.absoluteFillObject is not defined on web.
  root: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
  backdrop: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: theme.colors.scrim },
  panel: {
    backgroundColor: theme.colors.surfaceRaised,
    borderTopLeftRadius: theme.radius.lg,
    borderTopRightRadius: theme.radius.lg,
    paddingHorizontal: theme.spacing.lg,
    paddingBottom: theme.spacing.xl,
  },
  handleArea: { alignItems: 'center', paddingVertical: theme.spacing.md },
  handle: {
    width: theme.spacing.xxxl,
    height: theme.spacing.xs,
    borderRadius: theme.radius.pill,
    backgroundColor: theme.colors.border,
  },
}));
