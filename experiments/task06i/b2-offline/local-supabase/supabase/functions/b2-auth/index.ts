// Dedicated local-only provider proof. This function deliberately refuses hosted deployment.
import { OfflineAuthGateway } from '../_shared/offline-auth.mjs';
import { LocalSupabaseAuthAdmin } from '../_shared/supabase-admin.mjs';
import { LocalSupabaseRpcStore } from '../_shared/supabase-rpc-store.mjs';
import { createEdgeHttpHandler, createNativeBrokerHttpHandler } from '../_shared/edge-http.mjs';
import { createLocalNativeAuthBroker } from '../_shared/native-auth-broker.mjs';
import { createNativeCredentialWorkflows } from '../_shared/native-credential-workflows.mjs';
import { createNativeProfile } from '../_shared/native-profile.mjs';
import { createLocalResourceStore, createNativeResource } from '../_shared/native-resource.mjs';
import { createNativeStorage } from '../_shared/native-storage.mjs';
import { createLocalDeliveryHook } from '../_shared/native-delivery.mjs';

const url = Deno.env.get('SUPABASE_URL');
const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
const pepper = Deno.env.get('B2_OTP_PEPPER');
const testCode = Deno.env.get('B2_LOCAL_TEST_OTP');
if (Deno.env.get('B2_LOCAL_PROVIDER_MODE') !== '1' || Deno.env.get('DENO_DEPLOYMENT_ID') ||
    url !== 'http://kong:8000' || !/^[A-Za-z0-9_-]{32,}$/.test(pepper ?? '') ||
    !/^[0-9]{6}$/.test(testCode ?? '')) throw new Error('B2_LOCAL_ONLY_CONFIGURATION_REQUIRED');

const dependencies = { url, serviceKey: key, allowDockerInternal: true };
const store = new LocalSupabaseRpcStore(dependencies);
if (Deno.env.get('B2_LOCAL_NATIVE_BROKER_MODE') === '1') {
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const broker = createLocalNativeAuthBroker({
    url, anonKey, issuer: Deno.env.get('B2_LOCAL_AUTH_ISSUER'),
    admissions: store, allowDockerInternal: true,
  });
  const workflows = createNativeCredentialWorkflows({
    providerOrigin: 'http://auth:9999', anonKey, broker, store,
    sealKey: Deno.env.get('B2_LOCAL_NATIVE_SEAL_KEY'),
  });
  const profile = createNativeProfile({ broker, store });
  const resourceMode = Deno.env.get('B2_LOCAL_RESOURCE_MODE') ?? '0';
  if (resourceMode !== '0' && resourceMode !== '1') throw new Error('B2_RESOURCE_MODE_INVALID');
  let resource;
  if (resourceMode === '1') {
    const resourceKey = Deno.env.get('B2_RESOURCE_BROKER_KEY');
    if (!resourceKey || resourceKey === key || resourceKey === anonKey) throw new Error('B2_RESOURCE_KEY_REQUIRED');
    const resourceStore = createLocalResourceStore({ url, anonKey, resourceKey, allowDockerInternal: true });
    resource = createNativeResource({ broker, store: resourceStore });
  }
  const storageMode = Deno.env.get('B2_LOCAL_STORAGE_MODE') ?? '0';
  if (!['0', '1'].includes(storageMode) || (storageMode === '1' && !resource))
    throw new Error('B2_STORAGE_MODE_INVALID');
  const storage = storageMode === '1' ? createNativeStorage({ broker, anonKey,
    brokerKey: Deno.env.get('B2_STORAGE_BROKER_KEY'), ioKey: Deno.env.get('B2_STORAGE_IO_KEY'),
  }) : undefined;
  const deliveryMode = Deno.env.get('B2_LOCAL_DELIVERY_MODE') ?? '0';
  if (!['0', '1'].includes(deliveryMode) || (deliveryMode === '1' && storage))
    throw new Error('B2_DELIVERY_MODE_INVALID');
  const delivery = deliveryMode === '1' ? createLocalDeliveryHook({
    secret: Deno.env.get('B2_LOCAL_SEND_EMAIL_SECRET'),
    ledgerKey: Deno.env.get('B2_LOCAL_DELIVERY_LEDGER_KEY'),
    brokerKey: Deno.env.get('B2_DELIVERY_BROKER_KEY'), anonKey,
  }) : undefined;
  Deno.serve(createNativeBrokerHttpHandler(broker, workflows, profile, resource, storage, delivery));
} else {
  const admin = new LocalSupabaseAuthAdmin(dependencies);
  // Synthetic email transport: no external request and no OTP logging.
  const mail = { async send() {} };
  const gateway = new OfflineAuthGateway({ store, admin, mail, pepper, code: () => testCode });
  Deno.serve(createEdgeHttpHandler(gateway));
}
