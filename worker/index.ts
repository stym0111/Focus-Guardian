import { DodoPayments } from 'dodopayments';
import { Router } from 'itty-router';

export interface Env {
  DODO_API_KEY_TEST: string;
  DODO_WEBHOOK_SECRET_TEST: string;
  DODO_API_KEY_LIVE: string;
  DODO_WEBHOOK_SECRET_LIVE: string;
  FIREBASE_PROJECT_ID: string;
  FIREBASE_API_KEY: string;
  DODO_MODE: 'DODO_TEST' | 'DODO_PRODUCTION';
  FIRESTORE_DATABASE_ID?: string;
  WORKER_FIRESTORE_SECRET?: string;
}

const router = Router();

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

// Handle CORS preflight
router.options('*', () => new Response(null, { headers: corsHeaders }));

router.post('/create-checkout', async (request: Request, env: Env) => {
  try {
    const { userId, email, name, tier, isProduction } = await request.json() as any;
    
    if (!email) {
      return new Response(JSON.stringify({ error: 'Missing email' }), { status: 400, headers: corsHeaders });
    }
    
    if (!userId) {
      return new Response(JSON.stringify({ error: 'Missing userId' }), { status: 400, headers: corsHeaders });
    }

    const isProdMode = isProduction === true || env.DODO_MODE === 'DODO_PRODUCTION';
    const apiKey = isProdMode ? env.DODO_API_KEY_LIVE : env.DODO_API_KEY_TEST;

    const client = new DodoPayments({
      bearerToken: apiKey,
      environment: isProdMode ? 'live_mode' : 'test_mode',
    });

    let productId = '';
    if (isProdMode) {
      productId = tier === 'lifetime' ? 'pdt_0NgR87J932lUQUzk3cihF' : (tier === 'yearly' ? 'pdt_0NgR8ZED08oPUhtUMAhWm' : 'pdt_0NgFXBnsnzQc6PhCOFgya');
    } else {
      productId = tier === 'lifetime' ? 'pdt_0NgSnEU9toAzScyHbveYt' : (tier === 'yearly' ? 'pdt_0NgS0zGejWgmVX4g0KgCh' : 'pdt_0NgSnSWMaERf9qlgm6RqM');
    }

    const session = await client.checkoutSessions.create({
      product_cart: [{ product_id: productId, quantity: 1 }],
      customer: { email, name: name || 'Focus User' },
      metadata: { userId, tier },
      return_url: `https://focus-shield.pages.dev/?userId=${encodeURIComponent(userId)}&tier=${encodeURIComponent(tier)}`
    });
    
    return new Response(JSON.stringify({ paymentLink: session.checkout_url }), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  } catch (err: any) {
    console.error('[create-checkout] Error caught:', err.message, err.stack);
    return new Response(JSON.stringify({ error: err.message }), { status: 500, headers: corsHeaders });
  }
});

router.post('/customer-portal', async (request: Request, env: Env) => {
  try {
    const { userId, email, customerId: inputCustomerId, isProduction } = await request.json() as any;
    if (!userId) return new Response(JSON.stringify({ error: 'Missing userId' }), { status: 400, headers: corsHeaders });

    let customerId = inputCustomerId || '';

    // 1. If not provided, try Firestore REST query to find any document under the subcollection
    if (!customerId) {
      try {
        const databaseId = env.FIRESTORE_DATABASE_ID || 'ai-studio-9af3830c-e18d-4bfd-97b9-773f1c82f0af';
        const docUrl = `https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/${databaseId}/documents/customers/${userId}/subscriptions?key=${env.FIREBASE_API_KEY}`;
        const fbRes = await fetch(docUrl);
        if (fbRes.ok) {
          const fbData = await fbRes.json() as any;
          if (fbData.documents && fbData.documents.length > 0) {
            for (const docObj of fbData.documents) {
              const cid = docObj.fields?.customerId?.stringValue;
              if (cid) {
                customerId = cid;
                break;
              }
            }
          }
        }
      } catch (fbErr: any) {
        console.error('[customer-portal] Firestore REST list fallback error:', fbErr.message);
      }
    }

    const isProdMode = isProduction === true || env.DODO_MODE === 'DODO_PRODUCTION';
    const apiKey = isProdMode ? env.DODO_API_KEY_LIVE : env.DODO_API_KEY_TEST;
    const client = new DodoPayments({
      bearerToken: apiKey,
      environment: isProdMode ? 'live_mode' : 'test_mode',
    });

    // 2. Fallback: Search DodoPayments customers by email
    if (!customerId && email) {
      try {
        const customersList = await client.customers.list() as any;
        const customers = customersList?.items || customersList?.data || (Array.isArray(customersList) ? customersList : []);
        const matchedCust = customers.find((c: any) => c.email?.toLowerCase() === email.toLowerCase());
        if (matchedCust) {
          customerId = matchedCust.customer_id || matchedCust.id;
        }
      } catch (listErr: any) {
        console.error('[customer-portal] Failed to list customers fallback:', listErr.message);
      }
    }

    // 3. Fallback: Search DodoPayments subscriptions for matching userId metadata
    if (!customerId) {
      try {
        const subList = await client.subscriptions.list() as any;
        const subscriptions = subList?.items || subList?.data || (Array.isArray(subList) ? subList : []);
        const matchedSub = subscriptions.find((s: any) => s.metadata?.userId === userId);
        if (matchedSub) {
          customerId = matchedSub.customer_id;
        }
      } catch (subListErr: any) {
        console.error('[customer-portal] Failed to list subscriptions fallback:', subListErr.message);
      }
    }

    if (!customerId) {
      return new Response(JSON.stringify({ error: 'Customer ID not found for this account' }), { status: 404, headers: corsHeaders });
    }

    // 4. Lazy write/heals: if we found a customerId and the primary document wasn't set, write/repair it!
    try {
      await updateFirestoreSubscription(env, userId, 'premium', 'active', customerId);
    } catch (saveErr: any) {
      console.error('[customer-portal] Failed to lazy save/repair customerId:', saveErr.message);
    }

    const session = await client.customers.customerPortal.create(customerId, {
       return_url: 'https://focus-shield.pages.dev'
    });

    return new Response(JSON.stringify({ portalLink: session.link }), { status: 200, headers: corsHeaders });
  } catch (err: any) {
    return new Response(JSON.stringify({ error: err.message }), { status: 500, headers: corsHeaders });
  }
});

router.post('/verify-payment', async (request: Request, env: Env) => {
  try {
    const { userId, checkoutId, subscriptionId, isProduction } = await request.json() as any;
    
    if (!userId) {
      return new Response(JSON.stringify({ error: 'Missing userId' }), { status: 400, headers: corsHeaders });
    }

    const isProdMode = isProduction === true || env.DODO_MODE === 'DODO_PRODUCTION';
    const apiKey = isProdMode ? env.DODO_API_KEY_LIVE : env.DODO_API_KEY_TEST;
    const client = new DodoPayments({
      bearerToken: apiKey,
      environment: isProdMode ? 'live_mode' : 'test_mode',
    });

    let verified = false;
    let tier = 'premium';
    let customerId = '';

    // Function to retrieve and verify session or subscription
    async function tryVerify(currentClient: DodoPayments) {
      if (checkoutId) {
        try {
          const session = await currentClient.checkoutSessions.retrieve(checkoutId) as any;
          if (session && (session.status === 'completed' || session.status === 'succeeded')) {
            const sessionUserId = session.metadata?.userId;
            if (sessionUserId === userId) {
              verified = true;
              tier = session.metadata?.tier || 'premium';
              customerId = session.customer_id || '';
              return true;
            }
          }
        } catch (sessionErr: any) {
          console.error('[verify-payment] Error retrieving checkout session in current mode:', sessionErr.message);
        }
      }
      
      if (subscriptionId) {
        try {
          const sub = await currentClient.subscriptions.retrieve(subscriptionId) as any;
          if (sub && (sub.status === 'active' || sub.status === 'trialing')) {
            const subUserId = sub.metadata?.userId;
            if (subUserId === userId) {
              verified = true;
              tier = sub.metadata?.tier || 'premium';
              customerId = sub.customer_id || '';
              return true;
            }
          }
        } catch (subErr: any) {
          console.error('[verify-payment] Error retrieving subscription in current mode:', subErr.message);
        }
      }
      return false;
    }

    // 1. Try with the primary configured client
    await tryVerify(client);

    // 2. If verification failed, try with fallback mode (Live vs Test) to prevent 404s due to environment mismatch
    if (!verified) {
      console.log('[verify-payment] Primary verification failed or returned 404, attempting fallback mode check...');
      const altProdMode = !isProdMode;
      const altApiKey = altProdMode ? env.DODO_API_KEY_LIVE : env.DODO_API_KEY_TEST;
      const altClient = new DodoPayments({
        bearerToken: altApiKey,
        environment: altProdMode ? 'live_mode' : 'test_mode',
      });
      await tryVerify(altClient);
    }

    if (verified) {
      await updateFirestoreSubscription(env, userId, tier, 'active', customerId);
      return new Response(JSON.stringify({ success: true, tier }), {
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' }
      });
    }

    return new Response(JSON.stringify({ success: false, reason: 'Payment not verified or pending' }), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' }
    });
  } catch (err: any) {
    console.error('[verify-payment] Error caught:', err.message, err.stack);
    return new Response(JSON.stringify({ error: err.message }), { status: 500, headers: corsHeaders });
  }
});

router.post('/webhook', async (request: Request, env: Env) => {
  const signature = request.headers.get('webhook-signature');
  const payload = await request.text();
  
  if (!signature) {
    return new Response(JSON.stringify({ error: 'Missing signature' }), { status: 400, headers: corsHeaders });
  }

  let event: any = null;
  let isProdMode = false;
  let customerId = '';

  // Try Live mode webhook first
  try {
    const liveClient = new DodoPayments({
      bearerToken: env.DODO_API_KEY_LIVE,
      environment: 'live_mode',
    });
    
    const headersRecord: Record<string, string> = {};
    for (const [k, v] of request.headers.entries()) {
      headersRecord[k] = v;
    }

    event = liveClient.webhooks.unwrap(payload, {
      headers: headersRecord,
      key: env.DODO_WEBHOOK_SECRET_LIVE
    }) as any;
    isProdMode = true;
    console.log('[Webhook] Successfully verified with Live secret.');
  } catch (liveErr: any) {
    console.log('[Webhook] Live verification failed / skipped, trying Test secret...', liveErr.message);
    try {
      const testClient = new DodoPayments({
        bearerToken: env.DODO_API_KEY_TEST,
        environment: 'test_mode',
      });

      const headersRecord: Record<string, string> = {};
      for (const [k, v] of request.headers.entries()) {
        headersRecord[k] = v;
      }

      event = testClient.webhooks.unwrap(payload, {
        headers: headersRecord,
        key: env.DODO_WEBHOOK_SECRET_TEST
      }) as any;
      isProdMode = false;
      console.log('[Webhook] Successfully verified with Test secret.');
    } catch (testErr: any) {
      console.error('[Webhook] Verification failed for both Live and Test secrets:', testErr.message);
      return new Response(JSON.stringify({ error: 'Webhook verification failed' }), { status: 400, headers: corsHeaders });
    }
  }

  const apiKey = isProdMode ? env.DODO_API_KEY_LIVE : env.DODO_API_KEY_TEST;
  const client = new DodoPayments({
    bearerToken: apiKey,
    environment: isProdMode ? 'live_mode' : 'test_mode',
  });

  try {
    customerId = event.data?.customer_id || event.data?.customer?.id;

    if (
      event.type === 'payment.succeeded' || 
      event.type === 'subscription.renewed' ||
      event.type === 'subscription.created' ||
      event.type === 'subscription.updated'
    ) {
       const status = event.data?.status || event.data?.state;
       const userId = event.data?.metadata?.userId;
       const tier = event.data?.metadata?.tier;
       
       if (userId && tier) {
          if (status === 'canceled' || status === 'cancelled') {
             await updateFirestoreSubscription(env, userId, tier, 'canceled', customerId);
          } else {
             await updateFirestoreSubscription(env, userId, tier, 'active', customerId);
          }
       }
    } else if (event.type === 'subscription.canceled') {
       const userId = event.data.metadata?.userId;
       const tier = event.data.metadata?.tier;
       if (userId && tier) {
          await updateFirestoreSubscription(env, userId, tier, 'canceled', customerId);
       }
    }

    return new Response('OK', { status: 200, headers: corsHeaders });
  } catch (err: any) {
    return new Response(JSON.stringify({ error: err.message }), { status: 400, headers: corsHeaders });
  }
});

router.all('*', () => new Response('Not Found', { status: 404, headers: corsHeaders }));

// Helper to update Firestore using REST PATCH
async function updateFirestoreSubscription(env: Env, userId: string, tier: string, status: string, customerId?: string) {
  const databaseId = env.FIRESTORE_DATABASE_ID || 'ai-studio-9af3830c-e18d-4bfd-97b9-773f1c82f0af';
  const secretToken = env.WORKER_FIRESTORE_SECRET;
  
  // 1. Write the verification document first
  const verificationUrl = `https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/${databaseId}/documents/customers/${userId}/subscriptions/primary_verification?key=${env.FIREBASE_API_KEY}`;
  const verificationPayload = {
    fields: {
      workerSecret: { stringValue: secretToken },
      updatedAt: { timestampValue: new Date().toISOString() }
    }
  };

  console.log(`[updateFirestoreSubscription] Writing verification for user ${userId}...`);
  const vRes = await fetch(verificationUrl, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(verificationPayload)
  });

  if (!vRes.ok) {
    const errText = await vRes.text();
    console.error(`[updateFirestoreSubscription] Failed to write verification doc: ${vRes.status} - ${errText}`);
    throw new Error(`Firestore verification write failed: ${vRes.status} - ${errText}`);
  }

  // 2. Write the primary subscription document second
  const primaryUrl = `https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/${databaseId}/documents/customers/${userId}/subscriptions/primary?key=${env.FIREBASE_API_KEY}`;
  
  const primaryFields: any = {
    status: { stringValue: status },
    tier: { stringValue: tier },
    updatedAt: { timestampValue: new Date().toISOString() },
    entitlements: {
       arrayValue: {
          values: [
            { stringValue: 'premium_rules' },
            { stringValue: 'custom_sounds' },
            { stringValue: 'unlimited_friends' }
          ]
       }
    }
  };

  if (customerId) {
    primaryFields.customerId = { stringValue: customerId };
  }

  const primaryPayload = {
    fields: primaryFields
  };

  console.log(`[updateFirestoreSubscription] Writing primary subscription for user ${userId}...`);
  const pRes = await fetch(primaryUrl, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(primaryPayload)
  });

  if (!pRes.ok) {
    const errText = await pRes.text();
    console.error(`[updateFirestoreSubscription] Failed to write primary subscription doc: ${pRes.status} - ${errText}`);
    throw new Error(`Firestore primary write failed: ${pRes.status} - ${errText}`);
  }

  // 3. Write the parent customer document so it physically exists in Firestore
  const customerUrl = `https://firestore.googleapis.com/v1/projects/${env.FIREBASE_PROJECT_ID}/databases/${databaseId}/documents/customers/${userId}?key=${env.FIREBASE_API_KEY}`;
  const customerFields: any = {
    workerSecret: { stringValue: secretToken },
    updatedAt: { timestampValue: new Date().toISOString() }
  };
  if (customerId) {
    customerFields.customerId = { stringValue: customerId };
  }
  const customerPayload = {
    fields: customerFields
  };

  console.log(`[updateFirestoreSubscription] Writing parent customer doc for user ${userId}...`);
  const cRes = await fetch(customerUrl, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(customerPayload)
  });

  if (!cRes.ok) {
    const errText = await cRes.text();
    console.error(`[updateFirestoreSubscription] Failed to write parent customer doc: ${cRes.status} - ${errText}`);
  }

  console.log(`[updateFirestoreSubscription] Successfully updated subscription for user ${userId} to status ${status} tier ${tier}`);
}

export default {
  async fetch(request: Request, env: Env, ctx: any): Promise<Response> {
    try {
      // itty-router v5 uses fetch() to process routes
      const response = await router.fetch(request, env, ctx);
      return response || new Response('Not Found', { status: 404, headers: corsHeaders });
    } catch (e: any) {
      console.error(`[Worker Error] Uncaught error: ${e.message}`, e.stack);
      return new Response(JSON.stringify({ error: 'Internal Server Error' }), { status: 500, headers: corsHeaders });
    }
  }
};
