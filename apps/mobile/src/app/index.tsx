import { Redirect } from 'expo-router';

/** The app opens on the sign-in flow; a signed-in person is moved on from /phone to /home. The theme demo lives at /theme. */
export default function Index() {
  return <Redirect href="/phone" />;
}
