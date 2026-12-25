import { PinSetupStep, useAuthState } from '@wisetalk/features-auth';
import { Redirect, useRouter } from 'expo-router';

export default function PinScreen() {
  const router = useRouter();
  const { status, pinSet } = useAuthState();
  if (status === 'loading') return null;
  if (status === 'signedOut') return <Redirect href="/phone" />;
  // A number that already had a PIN (entered at the code step) has nothing to set here.
  if (pinSet) return <Redirect href="/home" />;
  return <PinSetupStep onDone={() => router.replace('/home')} />;
}
