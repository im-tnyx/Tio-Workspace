import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, AppState, BackHandler, Keyboard, Platform } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { AuthPreviewPage } from '@/shared/ui/AuthPreviewPage';
import { copy } from '@/shared/i18n/en';
import { validNewPassword } from '@/shared/utils/passwordPolicy';
import {
  canContinueAuthPreview, nextAuthPreviewStep, previousAuthPreviewStep,
} from '../authPreviewSteps';
import type { AuthPreviewStep } from '../authPreviewSteps';
import { AuthCredentialsScreen } from './AuthCredentialsScreen';
import type { AuthFormMode } from './AuthCredentialsScreen';
import { useDevelopmentAuth } from '../application/DevelopmentAuthContext';

// Both routes share UI code, with different approved preview flows:
// Sign up: Email -> OTP demo -> Password.
// Sign in: Email -> Password. Forgot password: Confirm email -> OTP demo -> New password.
// Release keeps the preview. An injected development service enables local B2 only.
export function AuthPreviewFlow({ mode, onExit, initialEmail = '', onEnrollment }: {
  mode: AuthFormMode; onExit: () => void; initialEmail?: string;
  onEnrollment?: (email: string) => void;
}) {
  const auth = useDevelopmentAuth();
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const alive = useRef(true);
  const viewGeneration = useRef(0);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; auth?.clear(); };
  }, [auth]);
  const [step, setStep] = useState<AuthPreviewStep>('email');
  const [email, setEmail] = useState(initialEmail);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [recoveryEmail, setRecoveryEmail] = useState('');
  const [resetCode, setResetCode] = useState('');
  const [newPassword, setNewPassword] = useState('');
  useEffect(() => {
    if (!auth) return;
    const listener = AppState.addEventListener('change', state => {
      if (state === 'active') return;
      viewGeneration.current++;
      auth.clear();
      setPassword(''); setNewPassword(''); setCode(''); setResetCode('');
      setStep(current => current.startsWith('reset') || current === 'new-password'
        ? 'reset-email' : 'email');
    });
    return () => listener.remove();
  }, [auth]);

  const onBack = useCallback(() => {
    if (pending.current) return;
    auth?.clear();
    if (step === 'email') {
      Keyboard.dismiss();
      setCode('');
      setPassword('');
      setResetCode('');
      setNewPassword('');
      onExit();
      return;
    }
    if (step === 'password') setPassword('');
    if (step === 'otp') setCode('');
    if (step === 'reset-otp') setResetCode('');
    if (step === 'new-password') setNewPassword('');
    if (auth && (step === 'new-password' || step === 'password' && mode === 'sign-up')) {
      setStep(step === 'new-password' ? 'reset-email' : 'email');
      return;
    }
    // Keep the keyboard open between stages for automatic focus.
    setStep(previousAuthPreviewStep(step, mode));
  }, [auth, mode, onExit, step]);

  // Android's system Back should navigate the in-place auth steps rather
  // than popping the whole route. Listen only while this route is focused.
  useFocusEffect(useCallback(() => {
    if (Platform.OS !== 'android') return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      onBack();
      return true;
    });
    return () => subscription.remove();
  }, [onBack]));

  const onForgotPassword = () => {
    if (pending.current) return;
    auth?.clear();
    // Prefill the confirm-email stage, but let the user correct the address.
    setRecoveryEmail(email);
    setResetCode('');
    setNewPassword('');
    setPassword('');
    setStep('reset-email');
  };

  const onResend = async () => {
    if (!auth || pending.current || (step !== 'otp' && step !== 'reset-otp')) return;
    const generation = viewGeneration.current;
    const current = () => alive.current && generation === viewGeneration.current;
    const recovery = step === 'reset-otp';
    const address = (recovery ? recoveryEmail : email).trim().toLowerCase();
    pending.current = true;
    setBusy(true);
    if (recovery) setResetCode(''); else setCode('');
    try {
      // Same purpose-bound request path; generic acceptance is not delivery proof.
      await auth.request(address, recovery ? 'recovery' : 'signup');
      if (current()) Alert.alert(copy('authResendRequestTitle'), copy('authResendRequestNotice'));
    } catch {
      if (current()) Alert.alert('Request could not be completed', 'Check your details and try again.');
    } finally {
      pending.current = false;
      if (alive.current) setBusy(false);
    }
  };

  const onContinue = async () => {
    if (pending.current) return;
    const value = step === 'email' ? email
      : step === 'otp' ? code
      : step === 'reset-email' ? recoveryEmail
      : step === 'reset-otp' ? resetCode
      : step === 'new-password' ? newPassword : password;
    if (!canContinueAuthPreview(step, value)) return;
    if (auth && (step === 'new-password' || step === 'password' && mode === 'sign-up') &&
        !validNewPassword(value)) {
      Alert.alert('Check password', 'Use 8–64 Unicode characters and at most 72 UTF-8 bytes. Your input is kept exactly as entered.');
      return;
    }

    if (auth) {
      const generation = viewGeneration.current;
      const current = () => alive.current && generation === viewGeneration.current;
      pending.current = true;
      setBusy(true);
      const address = (step.startsWith('reset') || step === 'new-password'
        ? recoveryEmail : email).trim().toLowerCase();
      try {
        if (step === 'email' && mode === 'sign-up') await auth.request(address, 'signup');
        if (step === 'reset-email') await auth.request(address, 'recovery');
        if (step === 'otp') await auth.verify(address, code, 'signup');
        if (step === 'reset-otp') await auth.verify(address, resetCode, 'recovery');
        if (step === 'password') {
          if (mode === 'sign-up') {
            await auth.complete(address, password, 'signup');
            if (current()) {
              setPassword(''); setCode('');
              Alert.alert('Password enrolled', 'Sign in to continue.');
              onEnrollment?.(address);
            }
          } else {
            await auth.signIn(address, password);
            if (current()) {
              setPassword('');
              Alert.alert('Local sign-in verified',
                'Protected Home remains locked pending account and device readiness.',
                [{ text: 'OK' }, { text: 'Sign out', onPress: () => {
                  void auth.signOut().catch(() => Alert.alert('Unable to sign out', 'Please try again.'));
                } }]);
            }
          }
          return;
        }
        if (step === 'new-password') {
          await auth.complete(address, newPassword, 'recovery');
          if (current()) {
            setEmail(address); setResetCode(''); setNewPassword(''); setCode('');
            setPassword(''); setStep('password');
            Alert.alert('Password reset', 'Sign in using your new password.');
          }
          return;
        }
        if (current()) {
          // The verified grant replaces the code before the password step.
          if (step === 'otp') setCode('');
          if (step === 'reset-otp') setResetCode('');
          setStep(nextAuthPreviewStep(step, mode));
        }
      } catch {
        if (current()) {
          // Internal SQL/provider reasons and credentials never reach UI diagnostics.
          Alert.alert('Request could not be completed', 'Check your details and try again.');
          if (step === 'password' && mode === 'sign-up' || step === 'new-password') {
            setPassword(''); setNewPassword(''); setCode(''); setResetCode('');
            setStep(step === 'new-password' ? 'reset-email' : 'email');
          }
        }
      } finally {
        pending.current = false;
        if (alive.current) setBusy(false);
      }
      return;
    }

    if (step === 'password') {
      Keyboard.dismiss();
      setPassword('');
      Alert.alert(copy(mode === 'sign-up' ? 'signUp' : 'signIn'), copy('authComingLater'));
      return;
    }
    if (step === 'new-password') {
      // No password is changed; the new value is never transmitted or stored.
      Keyboard.dismiss();
      setNewPassword('');
      Alert.alert(copy('resetPassword'), copy('resetPasswordComingLater'));
      return;
    }
    setStep(nextAuthPreviewStep(step, mode));
  };

  // Parent controls update their labels/state without remounting. Only
  // AuthCredentialsScreen renders stage-specific heading and inputs.
  const currentValue = step === 'email' ? email
    : step === 'reset-email' ? recoveryEmail
    : step === 'otp' ? code
    : step === 'reset-otp' ? resetCode
    : step === 'new-password' ? newPassword : password;
  const footerLabel = step === 'new-password' ? copy('resetPassword')
    : step === 'password' ? copy(mode === 'sign-up' ? 'signUp' : 'signIn')
    : copy('continue');
  // Shared truthful preview warning prevents label height changes during focus.
  const footerNotice = copy('authPreviewSafetyNotice');
  const change = (setter: (value: string) => void) => (value: string) => {
    if (pending.current) return;
    auth?.clear();
    setter(value);
  };

  const canResend = !!auth && (step === 'otp' || step === 'reset-otp');

  return <AuthPreviewPage
    onBack={onBack}
    headerActionLabel={canResend ? copy('authResendCode')
      : mode === 'sign-in' && step === 'password' ? copy('forgotPassword') : undefined}
    onHeaderAction={canResend ? onResend
      : mode === 'sign-in' && step === 'password' ? onForgotPassword : undefined}
    headerActionDisabled={canResend && busy}
    footerLabel={footerLabel}
    footerNotice={auth ? copy('authLocalSafetyNotice') : footerNotice}
    compactFooterNotice={auth ? copy('authLocalCompactNotice') : undefined}
    footerDisabled={busy || !canContinueAuthPreview(step, currentValue)}
    footerKeepAppearance={mode === 'sign-in' && step === 'password'}
    onFooterPress={onContinue}>
    <AuthCredentialsScreen
      mode={mode} step={step} localDevelopment={!!auth}
      email={email} code={code} password={password}
      recoveryEmail={recoveryEmail} resetCode={resetCode} newPassword={newPassword}
      onChangeEmail={change(setEmail)} onChangeCode={change(setCode)} onChangePassword={setPassword}
      onChangeRecoveryEmail={change(setRecoveryEmail)}
      onChangeResetCode={change(setResetCode)}
      onChangeNewPassword={setNewPassword}
    />
  </AuthPreviewPage>;
}
