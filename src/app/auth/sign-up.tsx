import { router } from 'expo-router';
import { AuthPreviewFlow } from '@/features/onboarding';

export default function SignUpRoute() {
  return <AuthPreviewFlow mode="sign-up"
    onEnrollment={email => router.replace({ pathname: '/auth/sign-in', params: { email } })}
    onExit={() => {
    if (router.canGoBack()) router.back();
    else router.replace('/');
  }} />;
}
