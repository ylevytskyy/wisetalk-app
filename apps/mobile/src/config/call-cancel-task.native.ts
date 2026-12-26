import { endCancelledCall } from '@wisetalk/client-calls';
import * as SystemCalls from 'expo-callkit-telecom';
import * as Notifications from 'expo-notifications';
import * as TaskManager from 'expo-task-manager';
import { Platform } from 'react-native';

const CALL_CANCEL_TASK = 'WISETALK_CALL_CANCEL';

// Android starts the app without any screen for this, so index.ts imports the file first.
// An iPhone gets no cancel push: every call push there has to show a call.
if (Platform.OS === 'android') {
  TaskManager.defineTask(CALL_CANCEL_TASK, async ({ data }) => {
    await endCancelledCall(data, SystemCalls);
  });
  Notifications.registerTaskAsync(CALL_CANCEL_TASK).catch(() => undefined);
}
