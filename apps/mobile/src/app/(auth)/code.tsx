import { CodeStep, useAuthState } from '@wisetalk/features-auth';
import { Redirect, useRouter } from 'expo-router';

export default function CodeScreen() {
  const router = useRouter();
  const { status, pendingPhone } = useAuthState();
  // Once registered the number is forgotten while this screen is still up; `signedIn` keeps it from bouncing back to /phone.
  if (status !== 'signedIn' && pendingPhone === undefined) return <Redirect href="/phone" />;
  return <CodeStep onRegistered={() => router.replace('/pin')} onBack={() => router.replace('/phone')} />;
}
